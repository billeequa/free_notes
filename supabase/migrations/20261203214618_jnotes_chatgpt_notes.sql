-- Per-connection opt-in, device pairing, short grants, and an encrypted relay.
create table jnotes_private.chatgpt_note_share (
  owner_uid uuid primary key,
  grant_id uuid not null,
  cursor bigint not null,
  snapshot jsonb not null
);
create table jnotes_private.chatgpt_note_pair (
  id uuid primary key,
  grant_id uuid not null,
  challenge text not null,
  expires_at timestamptz not null,
  confirmed boolean not null default false
);
create table jnotes_private.chatgpt_note_approval (
  id uuid primary key,
  grant_id uuid not null,
  note_id uuid not null,
  requested_revision bigint not null,
  title jsonb not null,
  mode text not null check (mode in ('read','append')),
  state text not null default 'pending' check (state in ('pending','approved','denied','revoked')),
  duration text check (duration in ('once','hour')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  expires_at timestamptz not null,
  last_read_revision bigint
);
create table jnotes_private.chatgpt_note_job (
  id uuid primary key,
  grant_id uuid not null,
  approval_id uuid references jnotes_private.chatgpt_note_approval,
  note_id uuid not null,
  kind text not null check (kind in ('create','read','append')),
  revision bigint not null,
  state text not null default 'queued' check (state in ('queued','ready','read','applied','changed','expired','revoked')),
  payload jsonb,
  requested_at timestamptz not null default now(),
  finished_at timestamptz,
  expires_at timestamptz not null
);
create index chatgpt_note_jobs_pending on jnotes_private.chatgpt_note_job (grant_id, requested_at) where state = 'queued';
create index chatgpt_note_jobs_approval on jnotes_private.chatgpt_note_job (approval_id);
alter table jnotes_private.chatgpt_note_share enable row level security;
alter table jnotes_private.chatgpt_note_pair enable row level security;
alter table jnotes_private.chatgpt_note_approval enable row level security;
alter table jnotes_private.chatgpt_note_job enable row level security;
revoke all on jnotes_private.chatgpt_note_share, jnotes_private.chatgpt_note_pair,
  jnotes_private.chatgpt_note_approval, jnotes_private.chatgpt_note_job from public, anon, authenticated, service_role;

-- Retain access history but erase relay payloads on use, expiry, or revocation.
create function jnotes_private.chatgpt_sweep_note_relay() returns void
language sql security definer set search_path = '' as $$
  update jnotes_private.chatgpt_note_job j set payload=null, finished_at=now(),
    state=case when j.expires_at<=now() then 'expired' else 'revoked' end
  where j.state in ('queued','ready') and (j.expires_at<=now() or not exists (
    select 1 from jnotes_private.chatgpt_note_share s
    join jnotes_private.chatgpt_todo g using (owner_uid, grant_id)
    join jnotes_private.owner_account a using (owner_uid)
    where s.grant_id=j.grant_id and g.epoch=a.epoch and g.expires_at>now()
  ) or exists (
    select 1 from jnotes_private.chatgpt_note_approval p where p.id=j.approval_id
      and (p.state<>'approved' or p.expires_at<=now())
  ));
  delete from jnotes_private.chatgpt_note_pair p where p.expires_at<=now() or not exists (
    select 1 from jnotes_private.chatgpt_note_share s
    join jnotes_private.chatgpt_todo g using (owner_uid, grant_id)
    where s.grant_id=p.grant_id and g.expires_at>now()
  );
  delete from jnotes_private.chatgpt_note_share s where not exists (
    select 1 from jnotes_private.chatgpt_todo g join jnotes_private.owner_account a using (owner_uid)
    where g.owner_uid=s.owner_uid and g.grant_id=s.grant_id and g.epoch=a.epoch and g.expires_at>now()
  );
$$;
revoke all on function jnotes_private.chatgpt_sweep_note_relay() from public, anon, authenticated, service_role;

-- Supabase offers pg_cron. Local test databases also enforce all expiry checks
-- and sweep on use, including when the extension is unavailable.
do $$
begin
  if exists (select 1 from pg_available_extensions where name='pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('jnotes-expire-note-relay', '* * * * *', 'select jnotes_private.chatgpt_sweep_note_relay()');
  end if;
end;
$$;

create function public.chatgpt_note_sync_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare uid uuid := jnotes_private.require_owner();
begin
  return coalesce((
    select jsonb_build_object('grant',g.grant_id, 'enabled',s.grant_id is not null, 'cursor',s.cursor,'highWater',a.high_water,
      'pending',s.grant_id is not null and exists (
        select 1 from jnotes_private.chatgpt_note_job j where j.grant_id=g.grant_id and j.state='queued' and j.expires_at>now()))
    from jnotes_private.chatgpt_todo g join jnotes_private.owner_account a using (owner_uid)
    left join jnotes_private.chatgpt_note_share s using (owner_uid,grant_id)
    where g.owner_uid=uid and g.epoch=a.epoch and g.expires_at>now() and g.access_hash is not null
  ),'{"enabled":false,"pending":false}'::jsonb);
end;
$$;

-- The Edge Function validates input and selects the authentication branch.
-- The shared owner row serializes operations with OAuth revocation and sync.
create function public.chatgpt_note_operation(action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  s jnotes_private.chatgpt_note_share;
  q jnotes_private.chatgpt_note_approval;
  j jnotes_private.chatgpt_note_job;
  pair jnotes_private.chatgpt_note_pair;
  r public.records;
  uid uuid;
  ref uuid := (p->>'id')::uuid;
  method text := p->>'kind';
  auth_kind text := split_part(action,'_',1);
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found then return null; end if;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid
    and epoch=a.epoch and expires_at>now() and access_hash is not null;
  if not found then return null; end if;
  uid := a.owner_uid;
  select * into s from jnotes_private.chatgpt_note_share where owner_uid=uid and grant_id=g.grant_id;

  if auth_kind='owner' then
    if (p->>'owner')::uuid is distinct from uid then return null; end if;
  elsif auth_kind='mcp' then
    if g.access_expires_at<=now() or g.access_hash is distinct from p->>'accessHash' then return null; end if;
  elsif auth_kind='card' then
    select * into pair from jnotes_private.chatgpt_note_pair where id=(p->>'pair')::uuid
      and grant_id=g.grant_id and confirmed and expires_at>now() and challenge=p->>'challenge';
    if not found then return null; end if;
  else return null;
  end if;

  if action='owner_disable' then
    update jnotes_private.chatgpt_note_approval set state='revoked'
      where grant_id=g.grant_id and state in ('pending','approved');
    delete from jnotes_private.chatgpt_note_share where owner_uid=uid;
    perform jnotes_private.chatgpt_sweep_note_relay();
    return '{"status":"disabled"}'::jsonb;
  end if;
  if action in ('owner_enable','owner_publish') then
    if (p->>'grant')::uuid is distinct from g.grant_id or (p->>'epoch')::uuid is distinct from a.epoch
      or (p->>'cursor')::bigint is distinct from a.high_water or (action='owner_publish' and s.grant_id is null)
      then return '{"status":"changed"}'::jsonb; end if;
    insert into jnotes_private.chatgpt_note_share values(uid,g.grant_id,a.high_water,p->'snapshot')
      on conflict (owner_uid) do update set grant_id=excluded.grant_id,cursor=excluded.cursor,snapshot=excluded.snapshot;
    return '{"status":"published"}'::jsonb;
  end if;
  if action='owner_history' then
    return jsonb_build_object('approvals',coalesce((
      select jsonb_agg(to_jsonb(x) order by x."requestedAt" desc) from (
        select id, note_id as "noteId", title, mode, duration, requested_at as "requestedAt",
          expires_at as "expiresAt", decided_at as "decidedAt",
          case when expires_at<=now() and state in ('pending','approved') then 'expired' else state end as state
        from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id order by requested_at desc limit 40
      ) x
    ),'[]'::jsonb),'actions',coalesce((
      select jsonb_agg(to_jsonb(x) order by x."requestedAt" desc) from (
        select id, note_id as "noteId", approval_id as "approvalId", kind, state, requested_at as "requestedAt", finished_at as "finishedAt"
        from jnotes_private.chatgpt_note_job where grant_id=g.grant_id order by requested_at desc limit 40
      ) x
    ),'[]'::jsonb));
  end if;
  if s.grant_id is null then return '{"status":"disabled"}'::jsonb; end if;
  perform jnotes_private.chatgpt_sweep_note_relay();

  if action='mcp_titles' then
    if s.cursor<>a.high_water then return '{"status":"sync_needed"}'::jsonb; end if;
    return jsonb_build_object('status','ok','grant',g.grant_id,'epoch',g.epoch,'cursor',s.cursor,'snapshot',s.snapshot);
  end if;
  if action='mcp_pair' then
    if (select count(*) from jnotes_private.chatgpt_note_pair where grant_id=g.grant_id)>=20
      then return '{"status":"busy"}'::jsonb; end if;
    insert into jnotes_private.chatgpt_note_pair(id,grant_id,challenge,expires_at)
      values (ref,g.grant_id,p->>'challenge',now()+interval '10 minutes');
    return '{"status":"pending"}'::jsonb;
  end if;
  if action in ('owner_pair_info','owner_pair_confirm') then
    select * into pair from jnotes_private.chatgpt_note_pair where id=ref
      and grant_id=g.grant_id and expires_at>now() and not confirmed;
    if not found then return '{"status":"expired"}'::jsonb; end if;
    if action='owner_pair_confirm' then
      -- Match a code shown independently inside the originating chat card.
      if left(pair.challenge,8) is distinct from p->>'code' then return '{"status":"wrong_code"}'::jsonb; end if;
      update jnotes_private.chatgpt_note_pair set confirmed=true, expires_at=g.expires_at where id=ref;
      return '{"status":"paired"}'::jsonb;
    end if;
    return '{"status":"pending"}'::jsonb;
  end if;
  if action='card_pair_status' then return '{"status":"paired"}'::jsonb; end if;
  if action='owner_pending' then
    if (p->>'grant')::uuid is distinct from g.grant_id then return null; end if;
    select * into j from jnotes_private.chatgpt_note_job where grant_id=g.grant_id and state='queued'
      order by requested_at, id limit 1;
    if not found then return '{"job":null}'::jsonb; end if;
    return jsonb_build_object('job',jsonb_build_object('id',j.id,'kind',j.kind,'noteId',j.note_id,'revision',j.revision,
      'payload',j.payload,'requestedAt',j.requested_at,'epoch',g.epoch,'grant',g.grant_id));
  end if;

  if action='mcp_request' then
    if s.cursor<>a.high_water or (p->>'cursor')::bigint is distinct from s.cursor then return '{"status":"sync_needed"}'::jsonb; end if;
    select * into r from public.records where owner_uid=uid and id=(p->>'noteId')::uuid and not deleted;
    if not found or r.revision is distinct from (p->>'revision')::bigint then return '{"status":"changed"}'::jsonb; end if;
    if (select count(*) from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id
        and state='pending' and expires_at>now())>=20 then return '{"status":"busy"}'::jsonb; end if;
    insert into jnotes_private.chatgpt_note_approval(id,grant_id,note_id,requested_revision,title,mode,expires_at)
      values(ref,g.grant_id,r.id,r.revision,p->'title',method,now()+interval '15 minutes');
    return '{"status":"pending"}'::jsonb;
  end if;

  if action in ('mcp_enqueue','mcp_result','owner_read_ready') then
    select * into j from jnotes_private.chatgpt_note_job where id=ref and grant_id=g.grant_id;
    if found then
      if action='owner_read_ready' and j.state='queued' and j.kind='read' then
        select * into q from jnotes_private.chatgpt_note_approval where id=j.approval_id;
        if (p->>'epoch')::uuid is distinct from a.epoch or (p->>'cursor')::bigint is distinct from a.high_water then
          return '{"status":"retry"}'::jsonb;
        end if;
        if not coalesce((p->>'valid')::boolean,false) or (p->>'revision')::bigint is distinct from j.revision or not exists (
          select 1 from public.records where owner_uid=uid and id=j.note_id
            and not deleted and revision=(p->>'revision')::bigint
        ) then
          update jnotes_private.chatgpt_note_job set state='changed',payload=null,finished_at=now() where id=j.id returning * into j;
        else
          update jnotes_private.chatgpt_note_job set state='ready', revision=(p->>'revision')::bigint,
            payload=p->'payload', expires_at=least(q.expires_at,now()+interval '2 minutes')
            where id=j.id returning * into j;
        end if;
      elsif action='mcp_result' and j.state='ready' then
        if not exists (select 1 from public.records where owner_uid=uid and id=j.note_id and not deleted and revision=j.revision) then
          update jnotes_private.chatgpt_note_job set state='changed', payload=null, finished_at=now() where id=j.id returning * into j;
        else
          update jnotes_private.chatgpt_note_job set state='read',payload=null,finished_at=now() where id=j.id;
          update jnotes_private.chatgpt_note_approval set last_read_revision=j.revision where id=j.approval_id;
          return jsonb_build_object('status','read','id',j.id,'noteId',j.note_id,'revision',j.revision,'payload',j.payload);
        end if;
      end if;
      return jsonb_build_object('status',case when j.state='read' then 'already_read' else j.state end,
        'id',j.id,'noteId',j.note_id);
    end if;
    if action<>'mcp_enqueue' then return '{"status":"missing"}'::jsonb; end if;
    if (select count(*) from jnotes_private.chatgpt_note_job where grant_id=g.grant_id and state in ('queued','ready'))>=60
      then return '{"status":"busy"}'::jsonb; end if;
    if method='create' then
      insert into jnotes_private.chatgpt_note_job(id,grant_id,note_id,kind,revision,payload,expires_at)
        values(ref,g.grant_id,(p->>'noteId')::uuid,method,0,p->'payload',least(g.expires_at,now()+interval '1 day')) returning * into j;
    else
      select * into q from jnotes_private.chatgpt_note_approval where id=(p->>'approvalId')::uuid and grant_id=g.grant_id;
      if not found or q.state<>'approved' or q.expires_at<=now() or (method='append' and q.mode<>'append') then
        return '{"status":"approval_needed"}'::jsonb;
      end if;
      if exists (select 1 from jnotes_private.chatgpt_note_job where approval_id=q.id and kind=method
        and (state in ('queued','ready') or (q.duration='once' and state in ('applied','read')))) then
        return '{"status":"already_requested"}'::jsonb;
      end if;
      select * into r from public.records where owner_uid=uid and id=q.note_id and not deleted;
      if not found or (method='append' and (q.last_read_revision is distinct from r.revision or
          r.revision is distinct from (p->>'revision')::bigint))
        or (q.duration='once' and r.revision<>q.requested_revision) then return '{"status":"changed"}'::jsonb; end if;
      insert into jnotes_private.chatgpt_note_job(id,grant_id,approval_id,note_id,kind,revision,payload,expires_at)
        values(ref,g.grant_id,q.id,r.id,method,r.revision,p->'payload',q.expires_at) returning * into j;
    end if;
    return jsonb_build_object('status','queued','id',j.id,'noteId',j.note_id);
  end if;

  select * into q from jnotes_private.chatgpt_note_approval where id=ref and grant_id=g.grant_id;
  if not found then return '{"status":"missing"}'::jsonb; end if;
  if action in ('owner_revoke','card_revoke') and q.state in ('pending','approved') then
    update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=now() where id=ref;
    perform jnotes_private.chatgpt_sweep_note_relay();
    return '{"status":"revoked"}'::jsonb;
  end if;
  if action in ('owner_decide','card_decide') and q.state='pending' and q.expires_at>now() then
    if p->>'decision'='deny' then
      update jnotes_private.chatgpt_note_approval set state='denied',decided_at=now() where id=ref;
      return '{"status":"denied"}'::jsonb;
    end if;
    if not exists (select 1 from public.records where owner_uid=uid and id=q.note_id and not deleted and revision=q.requested_revision) then
      return '{"status":"changed"}'::jsonb;
    end if;
    update jnotes_private.chatgpt_note_approval set state='approved',decided_at=now(),duration=p->>'decision',
      expires_at=least(g.expires_at,now()+case p->>'decision' when 'hour' then interval '1 hour' else interval '5 minutes' end)
      where id=ref returning * into q;
  end if;
  if action in ('owner_decide','card_decide','owner_request','card_request','mcp_approval') then
    return jsonb_build_object('id',q.id,'noteId',q.note_id,'mode',q.mode,'duration',q.duration,'title',q.title,
      'status',case when q.expires_at<=now() and q.state in ('pending','approved') then 'expired' else q.state end,
      'expiresAt',q.expires_at);
  end if;
  return null;
end;
$$;

-- A trusted unlocked client creates the encrypted revision. The grant,
-- revision and write commit are checked in the same transaction.
create function public.chatgpt_apply_note_write(p_job uuid,p_epoch uuid,p_cursor bigint,p_device uuid,p_envelope jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  j jnotes_private.chatgpt_note_job;
  committed jsonb;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid for update;
  select * into j from jnotes_private.chatgpt_note_job where id=p_job and kind in ('create','append')
    and grant_id in (
      select g.grant_id from jnotes_private.chatgpt_todo g join jnotes_private.chatgpt_note_share s using (owner_uid,grant_id)
      where g.owner_uid=uid and g.epoch=a.epoch and g.expires_at>now() and g.access_hash is not null
    );
  if not found or p_epoch is distinct from a.epoch then return '{"status":"revoked"}'::jsonb; end if;
  perform jnotes_private.chatgpt_sweep_note_relay();
  select * into j from jnotes_private.chatgpt_note_job where id=p_job;
  if j.state<>'queued' then return jsonb_build_object('status',j.state); end if;
  if p_cursor is distinct from a.high_water then return '{"status":"retry"}'::jsonb; end if;
  if p_envelope is null or (j.kind='append' and not exists (
    select 1 from public.records where owner_uid=uid and id=j.note_id and not deleted and revision=j.revision
  )) then
    committed := '{"status":"changed"}'::jsonb;
  else
    committed := public.commit_operation(p_epoch,p_cursor,gen_random_uuid(),p_device,j.note_id,j.revision,p_envelope,false);
  end if;
  update jnotes_private.chatgpt_note_job set state=case when committed->>'status'='OK' then 'applied' else 'changed' end,
    payload=null,finished_at=now() where id=p_job returning * into j;
  return jsonb_build_object('status',j.state);
end;
$$;
revoke all on function public.chatgpt_note_operation(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_note_operation(text,jsonb) to service_role;
revoke all on function public.chatgpt_note_sync_status() from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_note_sync_status() to authenticated;
revoke all on function public.chatgpt_apply_note_write(uuid,uuid,bigint,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_apply_note_write(uuid,uuid,bigint,uuid,jsonb) to authenticated;
