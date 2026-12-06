set local lock_timeout = '10s';
-- Persistent account linking and chat-scoped, user-approved writes.
alter table jnotes_private.chatgpt_note_approval add column chat_key text;
alter table jnotes_private.chatgpt_note_approval
  drop constraint chatgpt_note_approval_mode_check,
  add constraint chatgpt_note_approval_mode_check check (mode in ('read','append','edit')),
  drop constraint chatgpt_note_approval_duration_check,
  add constraint chatgpt_note_approval_duration_check check (duration in ('once','hour','chat'));
alter table jnotes_private.chatgpt_note_job
  drop constraint chatgpt_note_job_kind_check,
  add constraint chatgpt_note_job_kind_check check (kind in ('create','read','append','edit'));
create index chatgpt_note_approval_chat on jnotes_private.chatgpt_note_approval(grant_id,chat_key,note_id,requested_at desc)
  where chat_key is not null;
alter table jnotes_private.chatgpt_task_action
  drop constraint chatgpt_task_action_kind_check,
  add constraint chatgpt_task_action_kind_check check (kind in ('create','complete','trash'));

create table jnotes_private.chatgpt_trash_request (
  id uuid primary key,
  grant_id uuid not null,
  chat_key text not null,
  targets jsonb not null,
  preview jsonb,
  state text not null default 'pending' check (state in ('pending','approved','denied','changed','expired')),
  expires_at timestamptz not null default now()+interval '1 day'
);
create index chatgpt_trash_request_grant on jnotes_private.chatgpt_trash_request(grant_id,state);
alter table jnotes_private.chatgpt_trash_request enable row level security;
revoke all on jnotes_private.chatgpt_trash_request from public,anon,authenticated,service_role;

-- The user explicitly authorized indefinite linking. Existing approvals for an
-- older connector did not identify a chat and must never become edit grants.
update jnotes_private.chatgpt_todo set expires_at='infinity' where expires_at>now() and access_hash is not null;
update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=now()
  where chat_key is null and state in ('pending','approved');
select jnotes_private.chatgpt_sweep_note_relay();

create or replace function public.chatgpt_note_operation(action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  s jnotes_private.chatgpt_note_share;
  q jnotes_private.chatgpt_note_approval;
  j jnotes_private.chatgpt_note_job;
  r public.records;
  uid uuid;
  ref uuid := (p->>'id')::uuid;
  method text := p->>'kind';
  auth_kind text := split_part(action,'_',1);
  chat text := p->>'chat';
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
  if action='owner_pending' then
    if (p->>'grant')::uuid is distinct from g.grant_id then return null; end if;
    select * into j from jnotes_private.chatgpt_note_job where grant_id=g.grant_id and state='queued'
      and (kind<>'edit' or coalesce((p->>'edit')::boolean,false))
      order by requested_at, id limit 1;
    if not found then return '{"job":null}'::jsonb; end if;
    return jsonb_build_object('job',jsonb_build_object('id',j.id,'kind',j.kind,'noteId',j.note_id,'revision',j.revision,
      'payload',j.payload,'requestedAt',j.requested_at,'epoch',g.epoch,'grant',g.grant_id));
  end if;

  if action in ('mcp_lookup','mcp_request') then
    if chat is null then return '{"status":"chat_required"}'::jsonb; end if;
    select * into q from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id
      and chat_key=chat and note_id=(p->>'noteId')::uuid and state in ('approved','pending') and expires_at>now()
      order by decided_at desc nulls last,requested_at desc limit 1;
    if found then
      return jsonb_build_object('id',q.id,'noteId',q.note_id,'mode',q.mode,'title',q.title,'status',q.state);
    end if;
    if action='mcp_lookup' then return '{"status":"missing"}'::jsonb; end if;
    if s.cursor<>a.high_water or (p->>'cursor')::bigint is distinct from s.cursor then return '{"status":"sync_needed"}'::jsonb; end if;
    select * into r from public.records where owner_uid=uid and id=(p->>'noteId')::uuid and not deleted;
    if not found or r.revision is distinct from (p->>'revision')::bigint then return '{"status":"changed"}'::jsonb; end if;
    if (select count(*) from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id
        and state='pending' and expires_at>now())>=20 then return '{"status":"busy"}'::jsonb; end if;
    insert into jnotes_private.chatgpt_note_approval(id,grant_id,note_id,requested_revision,title,mode,expires_at,chat_key)
      values(ref,g.grant_id,r.id,r.revision,p->'title','edit',now()+interval '1 day',chat) returning * into q;
    return jsonb_build_object('id',q.id,'noteId',q.note_id,'mode',q.mode,'title',q.title,'status',q.state);
  end if;

  if action in ('mcp_enqueue','mcp_result','owner_read_ready') then
    select * into j from jnotes_private.chatgpt_note_job where id=ref and grant_id=g.grant_id;
    if found then
      if action<>'owner_read_ready' and j.approval_id is not null and not exists (
        select 1 from jnotes_private.chatgpt_note_approval p
        where p.id=j.approval_id and p.chat_key=chat
      ) then return '{"status":"missing"}'::jsonb; end if;
      if action='mcp_enqueue' and (j.kind is distinct from method or j.approval_id is distinct from (p->>'approvalId')::uuid)
        then return '{"status":"changed"}'::jsonb; end if;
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
      select * into q from jnotes_private.chatgpt_note_approval where id=(p->>'approvalId')::uuid
        and grant_id=g.grant_id and chat_key=chat and mode='edit';
      if not found or q.state<>'approved' or q.expires_at<=now() then
        return '{"status":"approval_needed"}'::jsonb;
      end if;
      if exists (select 1 from jnotes_private.chatgpt_note_job where approval_id=q.id and state in ('queued','ready')) then
        return '{"status":"already_requested"}'::jsonb;
      end if;
      select * into r from public.records where owner_uid=uid and id=q.note_id and not deleted;
      if not found or (method in ('append','edit') and (q.last_read_revision is distinct from r.revision or
          r.revision is distinct from (p->>'revision')::bigint)) then return '{"status":"changed"}'::jsonb; end if;
      insert into jnotes_private.chatgpt_note_job(id,grant_id,approval_id,note_id,kind,revision,payload,expires_at)
        values(ref,g.grant_id,q.id,r.id,method,r.revision,p->'payload',least(q.expires_at,now()+interval '1 day')) returning * into j;
    end if;
    return jsonb_build_object('status','queued','id',j.id,'noteId',j.note_id);
  end if;

  select * into q from jnotes_private.chatgpt_note_approval where id=ref and grant_id=g.grant_id
    and (auth_kind='owner' or chat_key=chat);
  if not found then return '{"status":"missing"}'::jsonb; end if;
  if action in ('owner_revoke','mcp_revoke') and q.state in ('pending','approved') then
    update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=now() where id=ref;
    perform jnotes_private.chatgpt_sweep_note_relay();
    return '{"status":"revoked"}'::jsonb;
  end if;
  if action='owner_end_chat' and q.chat_key is not null then
    update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=now()
      where grant_id=g.grant_id and chat_key=q.chat_key and state in ('pending','approved');
    update jnotes_private.chatgpt_trash_request set state='denied',preview=null
      where grant_id=g.grant_id and chat_key=q.chat_key and state='pending';
    perform jnotes_private.chatgpt_sweep_note_relay();
    return '{"status":"revoked"}'::jsonb;
  end if;
  if action in ('owner_decide','mcp_decide') and q.chat_key is not null and q.state='pending' and q.expires_at>now() then
    if p->>'decision'='deny' then
      update jnotes_private.chatgpt_note_approval set state='denied',decided_at=now() where id=ref;
      return '{"status":"denied"}'::jsonb;
    elsif p->>'decision' is distinct from 'allow' then return null; end if;
    if not exists (select 1 from public.records where owner_uid=uid and id=q.note_id and not deleted and revision=q.requested_revision) then
      update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=now() where id=ref;
      return '{"status":"changed"}'::jsonb;
    end if;
    update jnotes_private.chatgpt_note_approval set state='approved',decided_at=now(),duration='chat',
      expires_at=g.expires_at where id=ref returning * into q;
  end if;
  if action in ('owner_decide','mcp_decide','owner_request','mcp_approval') then
    return jsonb_build_object('id',q.id,'noteId',q.note_id,'mode',q.mode,'duration',q.duration,'title',q.title,
      'status',case when q.expires_at<=now() and q.state in ('pending','approved') then 'expired' else q.state end,
      'expiresAt',q.expires_at);
  end if;
  return null;
end;
$$;

create or replace function public.chatgpt_apply_note_write(p_job uuid,p_epoch uuid,p_cursor bigint,p_device uuid,p_envelope jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  j jnotes_private.chatgpt_note_job;
  committed jsonb;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid for update;
  select * into j from jnotes_private.chatgpt_note_job where id=p_job and kind in ('create','append','edit')
    and grant_id in (
      select g.grant_id from jnotes_private.chatgpt_todo g join jnotes_private.chatgpt_note_share s using (owner_uid,grant_id)
      where g.owner_uid=uid and g.epoch=a.epoch and g.expires_at>now() and g.access_hash is not null
    );
  if not found or p_epoch is distinct from a.epoch then return '{"status":"revoked"}'::jsonb; end if;
  perform jnotes_private.chatgpt_sweep_note_relay();
  select * into j from jnotes_private.chatgpt_note_job where id=p_job;
  if j.state<>'queued' then return jsonb_build_object('status',j.state); end if;
  if p_cursor is distinct from a.high_water then return '{"status":"retry"}'::jsonb; end if;
  if p_envelope is null or (j.kind in ('append','edit') and not exists (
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
create or replace function public.chatgpt_todo_operation(p_action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  q jnotes_private.chatgpt_task_action;
  projection integer := coalesce((p->>'projectionVersion')::integer,1);
begin
  if p_action = 'read' then
    return (
      select jsonb_build_object('grant',t.grant_id,'epoch',t.epoch,'cursor',t.cursor,
        'canWrite',t.can_write,'stale',t.cursor<>o.high_water,'projectionVersion',t.projection_version)
        || case when t.cursor=o.high_water then jsonb_build_object('snapshot',t.snapshot,'publishedAt',t.published_at)
          else '{}'::jsonb end
      from jnotes_private.chatgpt_todo t
      join jnotes_private.owner_account o using (owner_uid)
      where t.epoch = o.epoch and t.cursor <= o.high_water and t.expires_at > now()
        and t.access_expires_at > now() and t.access_hash = p->>'accessHash'
    );
  end if;
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found then return null; end if;
  if p_action in ('approve', 'replace', 'revoke', 'pending') and
     (p->>'owner')::uuid is distinct from a.owner_uid then return null; end if;
  if p_action = 'revoke' then
    delete from jnotes_private.chatgpt_trash_request where grant_id in (
      select grant_id from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid
    );
    delete from jnotes_private.chatgpt_task_action where owner_uid = a.owner_uid;
    delete from jnotes_private.chatgpt_todo where owner_uid = a.owner_uid;
    return 'true'::jsonb;
  end if;

  if p_action in ('approve', 'replace') and
     ((p->>'epoch')::uuid is distinct from a.epoch or (p->>'cursor')::bigint is distinct from a.high_water) then
    return null;
  end if;

  if p_action = 'approve' then
    delete from jnotes_private.chatgpt_trash_request where grant_id in (
      select grant_id from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid
    );
    delete from jnotes_private.chatgpt_task_action where owner_uid = a.owner_uid;
    insert into jnotes_private.chatgpt_todo
      (owner_uid, grant_id, expires_at, epoch, cursor, snapshot, code_hash, code_challenge, code_expires_at, can_write, projection_version)
    values (a.owner_uid, (p->>'grant')::uuid, 'infinity'::timestamptz, a.epoch, a.high_water,
      p->'snapshot', p->>'codeHash', p->>'challenge', now() + interval '5 minutes', coalesce((p->>'canWrite')::boolean,false), projection)
    on conflict (owner_uid) do update set grant_id = excluded.grant_id, epoch = excluded.epoch,
      cursor = excluded.cursor, snapshot = excluded.snapshot, published_at = now(), expires_at = excluded.expires_at,
      code_hash = excluded.code_hash, code_challenge = excluded.code_challenge, code_expires_at = excluded.code_expires_at,
      access_hash = null, access_expires_at = null, refresh_hash = null,
      can_write = excluded.can_write, projection_version = excluded.projection_version;
    if p ? 'noteSnapshot' then
      insert into jnotes_private.chatgpt_note_share values(a.owner_uid,(p->>'grant')::uuid,a.high_water,p->'noteSnapshot')
        on conflict (owner_uid) do update set grant_id=excluded.grant_id,cursor=excluded.cursor,snapshot=excluded.snapshot;
    end if;
    perform jnotes_private.chatgpt_sweep_note_relay();
    return 'true'::jsonb;
  end if;

  select * into g from jnotes_private.chatgpt_todo where owner_uid = a.owner_uid
    and epoch = a.epoch and cursor <= a.high_water and expires_at > now();
  if not found then return null; end if;

  if p_action = 'replace' and g.grant_id = (p->>'grant')::uuid and g.access_hash is not null then
    if projection < g.projection_version then return null; end if;
    if g.cursor < a.high_water or projection > g.projection_version then
      update jnotes_private.chatgpt_todo set cursor = a.high_water, snapshot = p->'snapshot', published_at = now(), projection_version=projection
        where owner_uid = a.owner_uid;
    end if;
    return 'true'::jsonb;
  end if;

  if (p_action = 'exchange' and g.code_expires_at > now() and g.code_hash = p->>'codeHash'
      and g.code_challenge = p->>'challenge')
     or (p_action = 'refresh' and g.refresh_hash = p->>'refreshHash') then
    update jnotes_private.chatgpt_todo set code_hash = null, code_challenge = null, code_expires_at = null,
      access_hash = p->>'accessHash', access_expires_at = least(now() + interval '1 hour', g.expires_at),
      refresh_hash = p->>'newRefreshHash' where owner_uid = a.owner_uid;
    return jsonb_build_object('expiresIn',
      floor(extract(epoch from least(now() + interval '1 hour', g.expires_at)-now()))::integer, 'canWrite',g.can_write);
  end if;


  if p_action = 'pending' and g.can_write and g.access_hash is not null and g.grant_id=(p->>'grant')::uuid then
    select * into q from jnotes_private.chatgpt_task_action
      where grant_id=g.grant_id and result is null and (kind<>'trash' or coalesce((p->>'trash')::boolean,false))
      order by requested_at,id limit 1;
    if not found then return null; end if;
    return jsonb_build_object('id',q.id,'kind',q.kind,'target',q.target,'payload',q.payload,
      'requestedAt',q.requested_at,'grant',g.grant_id,'epoch',g.epoch);
  end if;
  if p_action in ('enqueue','action_status') and g.can_write and g.access_expires_at > now()
    and g.access_hash = p->>'accessHash' then
    if p_action='action_status' then
      select * into q from jnotes_private.chatgpt_task_action where grant_id=g.grant_id and id=(p->>'id')::uuid;
      if not found or q.kind='trash' then return null; end if;
    else
      if p->>'kind' not in ('create','complete') then return null; end if;
      if (p->>'grant')::uuid is distinct from g.grant_id or (p->>'epoch')::uuid is distinct from g.epoch then return null; end if;
      select * into q from jnotes_private.chatgpt_task_action where grant_id=g.grant_id
        and kind=p->>'kind' and target=(p->>'target')::uuid and basis=(p->>'basis')::bigint;
      if not found then
        if p->>'kind'='complete' and (g.cursor<>a.high_water or (p->>'cursor')::bigint is distinct from g.cursor) then return null; end if;
        if (select count(*) from jnotes_private.chatgpt_task_action where grant_id=g.grant_id and result is null)>=200 then
          return '{"status":"queue_full"}'::jsonb;
        end if;
        insert into jnotes_private.chatgpt_task_action(id,owner_uid,grant_id,kind,target,basis,payload)
        values((p->>'id')::uuid,a.owner_uid,g.grant_id,p->>'kind',(p->>'target')::uuid,(p->>'basis')::bigint,p->'payload') returning * into q;
      end if;
    end if;
    return jsonb_build_object('actionId',q.id,'status',coalesce(q.result,'queued'));
  end if;
  return null;
end;
$$;
create or replace function public.chatgpt_apply_task_action(
  p_grant uuid, p_action uuid, p_epoch uuid, p_cursor bigint, p_device uuid, p_changes jsonb, p_skipped boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := jnotes_private.require_owner();
  owner_state jnotes_private.owner_account;
  task_action jnotes_private.chatgpt_task_action;
  change jsonb;
  n integer := 0;
  committed jsonb;
begin
  select * into strict owner_state from jnotes_private.owner_account where owner_uid=uid for update;
  if not exists (
    select 1 from jnotes_private.chatgpt_todo
    where owner_uid=uid and grant_id=p_grant and can_write and access_hash is not null
      and epoch=p_epoch and expires_at>now()
  ) or owner_state.epoch is distinct from p_epoch then
    return '{"status":"revoked"}'::jsonb;
  end if;
  select * into task_action from jnotes_private.chatgpt_task_action
    where id=p_action and owner_uid=uid and grant_id=p_grant;
  if not found then
    return '{"status":"expired"}'::jsonb;
  end if;
  if task_action.result is not null then return jsonb_build_object('status',task_action.result); end if;
  if p_cursor is distinct from owner_state.high_water then return '{"status":"retry"}'::jsonb; end if;

  if jsonb_typeof(p_changes) is distinct from 'array'
    or jsonb_array_length(p_changes)> (case when task_action.kind='complete' then 2 else 1 end)
    or (p_skipped and jsonb_array_length(p_changes)<>0) then raise exception 'INVALID_TASK_ACTION'; end if;
  if (task_action.kind='trash' or (task_action.kind='complete' and jsonb_array_length(p_changes)>0)) and not exists (
    select 1 from public.records
    where owner_uid=uid and id=task_action.target and revision=task_action.basis and not deleted
  ) then
    update jnotes_private.chatgpt_task_action set result='skipped',payload='{}'::jsonb where id=p_action;
    return '{"status":"skipped"}'::jsonb;
  end if;
  for change in select value from jsonb_array_elements(p_changes) loop
    n:=n+1;
    if (n=1 and (change->>'id')::uuid is distinct from task_action.target)
      or (n=2 and ((change->>'id')::uuid is not distinct from task_action.target or (change->>'revision')::bigint is distinct from 0))
      or (task_action.kind='create' and (change->>'revision')::bigint is distinct from 0)
      or (task_action.kind='trash' and (change->>'revision')::bigint is distinct from task_action.basis) then
      raise exception 'INVALID_TASK_ACTION';
    end if;
    committed := public.commit_operation(p_epoch,p_cursor,gen_random_uuid(),p_device,
      (change->>'id')::uuid,(change->>'revision')::bigint,change->'envelope',task_action.kind='trash');
    -- Raise to roll back the entire recurring completion if the second write fails.
    if committed->>'status' is distinct from 'OK' then raise exception 'TASK_ACTION_CONFLICT'; end if;
  end loop;
  update jnotes_private.chatgpt_task_action
    set result=case when p_skipped or (task_action.kind='trash' and n=0) then 'skipped' else 'applied' end, payload='{}'::jsonb
    where id=p_action returning * into task_action;
  return jsonb_build_object('status',task_action.result);
end;
$$;

-- The Edge Function supplies the authenticated ChatGPT session and verifies
-- that decisions came from the approved action's card.
create function public.chatgpt_trash_operation(action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  r jnotes_private.chatgpt_trash_request;
  ref uuid := (p->>'id')::uuid;
  chat text := p->>'chat';
  requested jsonb := p->'targets';
  targets_result jsonb;
begin
  if chat is null then return '{"status":"chat_required"}'::jsonb; end if;
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found then return null; end if;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid and epoch=a.epoch and expires_at>now()
    and can_write and access_expires_at>now() and access_hash=p->>'accessHash';
  if not found then return null; end if;

  delete from jnotes_private.chatgpt_trash_request where grant_id=g.grant_id
    and (state<>'approved' and expires_at<=now() or expires_at<now()-interval '30 days');

  select * into r from jnotes_private.chatgpt_trash_request where id=ref and grant_id=g.grant_id and chat_key=chat;
  if action='request' then
    if found then
      if r.targets is distinct from requested then return '{"status":"changed"}'::jsonb; end if;
    else
      if jsonb_typeof(requested) is distinct from 'array' or jsonb_array_length(requested) not between 1 and 20 then
        return null;
      end if;
      if g.cursor<>a.high_water or (p->>'cursor')::bigint is distinct from g.cursor or exists (
        select 1 from jsonb_array_elements(requested) t(value) where not exists (
          select 1 from public.records where owner_uid=a.owner_uid and id=(t.value->>'id')::uuid
            and revision=(t.value->>'revision')::bigint and not deleted
        )
      ) then return '{"status":"changed"}'::jsonb; end if;
      if (select count(*) from jnotes_private.chatgpt_trash_request where grant_id=g.grant_id and state='pending')>=20
        then return '{"status":"busy"}'::jsonb; end if;
      insert into jnotes_private.chatgpt_trash_request(id,grant_id,chat_key,targets,preview)
        values(ref,g.grant_id,chat,requested,p->'preview') on conflict do nothing returning * into r;
      if not found then return '{"status":"missing"}'::jsonb; end if;
    end if;
  elsif not found then return '{"status":"missing"}'::jsonb;
  elsif action='decide' and r.state='pending' then
    if p->>'decision'='deny' then
      update jnotes_private.chatgpt_trash_request set state='denied',preview=null where id=ref returning * into r;
    elsif p->>'decision'='allow' then
      if (select count(*) from jnotes_private.chatgpt_task_action where grant_id=g.grant_id and result is null)
        + jsonb_array_length(r.targets)>200 then return '{"status":"busy"}'::jsonb; end if;
      insert into jnotes_private.chatgpt_task_action(id,owner_uid,grant_id,kind,target,basis,payload,result)
        select gen_random_uuid(),a.owner_uid,g.grant_id,'trash',(t.value->>'id')::uuid,(t.value->>'revision')::bigint,'{}',
          case when exists (
            select 1 from public.records where owner_uid=a.owner_uid and id=(t.value->>'id')::uuid
              and revision=(t.value->>'revision')::bigint and not deleted
          ) then null else 'skipped' end
        from jsonb_array_elements(r.targets) t(value)
        on conflict (grant_id,kind,target,basis) do nothing;
      update jnotes_private.chatgpt_trash_request set state='approved',preview=null where id=ref returning * into r;
    else return null;
    end if;
  end if;

  if r.state='approved' then
    select jsonb_agg(jsonb_build_object('taskId',q.target,'status',coalesce(q.result,'queued')) order by t.ord)
      into targets_result from jsonb_array_elements(r.targets) with ordinality t(value,ord)
      join jnotes_private.chatgpt_task_action q on q.grant_id=g.grant_id and q.kind='trash'
        and q.target=(t.value->>'id')::uuid and q.basis=(t.value->>'revision')::bigint;
  end if;
  return jsonb_build_object('status',r.state,'id',r.id,'preview',r.preview,'items',targets_result);
end;
$$;
revoke all on function public.chatgpt_trash_operation(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_trash_operation(text,jsonb) to service_role;
