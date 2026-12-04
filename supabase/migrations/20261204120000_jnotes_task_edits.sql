alter table jnotes_private.chatgpt_todo add column can_edit boolean not null default false;
alter table jnotes_private.chatgpt_task_action
  drop constraint chatgpt_task_action_kind_check,
  add check (kind in ('create','update','complete')),
  drop constraint chatgpt_task_action_grant_id_kind_target_basis_key;
create unique index chatgpt_task_action_create_complete_key
  on jnotes_private.chatgpt_task_action(grant_id,kind,target,basis) where kind <> 'update';

create or replace function public.chatgpt_todo_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid = uid;
  select * into g from jnotes_private.chatgpt_todo
    where owner_uid = uid and epoch = a.epoch and cursor <= a.high_water and expires_at > now();
  return jsonb_build_object('owner', uid, 'grant', g.grant_id, 'linked', g.access_hash is not null,
    'cursor', g.cursor, 'highWater', a.high_water, 'canWrite', coalesce(g.can_write,false), 'canEdit', coalesce(g.can_edit,false),
    'projectionVersion', coalesce(g.projection_version,1), 'hasPending', exists (
      select 1 from jnotes_private.chatgpt_task_action q where q.grant_id=g.grant_id and q.result is null));
end;
$$;
revoke all on function public.chatgpt_todo_status() from public, anon, authenticated, service_role;
grant execute on function public.chatgpt_todo_status() to authenticated;

-- All token changes, revocations, and projection updates serialize against
-- the same row as Personal sync writes. Only the Edge Function may call this.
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
        'canWrite',t.can_write,'canEdit',t.can_edit,'stale',t.cursor<>o.high_water,'projectionVersion',t.projection_version)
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
    delete from jnotes_private.chatgpt_task_action where owner_uid = a.owner_uid;
    delete from jnotes_private.chatgpt_todo where owner_uid = a.owner_uid;
    return 'true'::jsonb;
  end if;

  if p_action in ('approve', 'replace') and
     ((p->>'epoch')::uuid is distinct from a.epoch or (p->>'cursor')::bigint is distinct from a.high_water) then
    return null;
  end if;

  if p_action = 'approve' then
    delete from jnotes_private.chatgpt_task_action where owner_uid = a.owner_uid;
    insert into jnotes_private.chatgpt_todo
      (owner_uid, grant_id, expires_at, epoch, cursor, snapshot, code_hash, code_challenge, code_expires_at, can_write, can_edit, projection_version)
    values (a.owner_uid, (p->>'grant')::uuid, now() + interval '90 days', a.epoch, a.high_water,
      p->'snapshot', p->>'codeHash', p->>'challenge', now() + interval '5 minutes', coalesce((p->>'canWrite')::boolean,false), coalesce((p->>'canEdit')::boolean,false), projection)
    on conflict (owner_uid) do update set grant_id = excluded.grant_id, epoch = excluded.epoch,
      cursor = excluded.cursor, snapshot = excluded.snapshot, published_at = now(), expires_at = excluded.expires_at,
      code_hash = excluded.code_hash, code_challenge = excluded.code_challenge, code_expires_at = excluded.code_expires_at,
      access_hash = null, access_expires_at = null, refresh_hash = null,
      can_edit = excluded.can_edit, can_write = excluded.can_write, projection_version = excluded.projection_version;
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
      where grant_id=g.grant_id and result is null
      order by requested_at,id limit 1;
    if not found then return null; end if;
    return jsonb_build_object('id',q.id,'kind',q.kind,'target',q.target,'payload',q.payload,
      'requestedAt',q.requested_at,'grant',g.grant_id,'epoch',g.epoch);
  end if;
  if p_action in ('enqueue','action_status') and g.can_write and g.access_expires_at > now()
    and g.access_hash = p->>'accessHash' then
    if p_action='action_status' then
      select * into q from jnotes_private.chatgpt_task_action where grant_id=g.grant_id and id=(p->>'id')::uuid;
      if not found then return null; end if;
    else
      if (p->>'grant')::uuid is distinct from g.grant_id or (p->>'epoch')::uuid is distinct from g.epoch then return null; end if;
      select * into q from jnotes_private.chatgpt_task_action where grant_id=g.grant_id
        and kind<>'update' and kind=p->>'kind' and target=(p->>'target')::uuid and basis=(p->>'basis')::bigint;
      if not found then
        if p->>'kind'='update' and not g.can_edit then return null; end if;
        if p->>'kind' in ('update','complete') and (g.cursor<>a.high_water or (p->>'cursor')::bigint is distinct from g.cursor) then return null; end if;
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
revoke all on function public.chatgpt_todo_operation(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.chatgpt_todo_operation(text,jsonb) to service_role;

-- An unlocked owner client produces the encrypted vault envelopes. The
-- queue, revocation, and ordinary sync all serialize on the Personal owner row.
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
    or (task_action.kind='update' and not p_skipped and jsonb_array_length(p_changes)<>1)
    or (p_skipped and jsonb_array_length(p_changes)<>0) then raise exception 'INVALID_TASK_ACTION'; end if;
  if task_action.kind in ('complete','update') and jsonb_array_length(p_changes)>0 and not exists (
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
      or (task_action.kind='create' and (change->>'revision')::bigint is distinct from 0) then
      raise exception 'INVALID_TASK_ACTION';
    end if;
    committed := public.commit_operation(p_epoch,p_cursor,gen_random_uuid(),p_device,
      (change->>'id')::uuid,(change->>'revision')::bigint,change->'envelope',false);
    -- Raise to roll back the entire recurring completion if the second write fails.
    if committed->>'status' is distinct from 'OK' then raise exception 'TASK_ACTION_CONFLICT'; end if;
  end loop;
  update jnotes_private.chatgpt_task_action
    set result=case when p_skipped then 'skipped' else 'applied' end, payload='{}'::jsonb
    where id=p_action returning * into task_action;
  return jsonb_build_object('status',task_action.result);
end;
$$;
revoke all on function public.chatgpt_apply_task_action(uuid,uuid,uuid,bigint,uuid,jsonb,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.chatgpt_apply_task_action(uuid,uuid,uuid,bigint,uuid,jsonb,boolean) to authenticated;
