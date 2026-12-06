set local lock_timeout = '10s';

create table jnotes_private.chatgpt_write_key (
  owner_uid uuid primary key references auth.users(id),
  epoch uuid not null,
  key_id uuid not null,
  public_key text not null
);
alter table jnotes_private.chatgpt_write_key enable row level security;
revoke all on jnotes_private.chatgpt_write_key from public,anon,authenticated,service_role;

create function public.chatgpt_enable_direct_saves(p_epoch uuid,p_key_id uuid,p_public_key text)
returns void language plpgsql security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid for update;
  if p_epoch is distinct from a.epoch or not exists (
    select 1 from public.vaults where owner_uid=uid and key_id=p_key_id
  ) or not exists (
    select 1 from jnotes_private.chatgpt_todo where owner_uid=uid and epoch=p_epoch
      and access_hash is not null and expires_at>now()
  ) or p_public_key is null or p_public_key !~ '^[A-Za-z0-9+/]{43}=$'
    or octet_length(decode(p_public_key,'base64'))<>32 then
    raise exception 'INVALID_WRITE_KEY';
  end if;
  insert into jnotes_private.chatgpt_write_key values(uid,p_epoch,p_key_id,p_public_key)
    on conflict (owner_uid) do update set epoch=excluded.epoch,key_id=excluded.key_id,public_key=excluded.public_key
      where chatgpt_write_key.epoch<>excluded.epoch or chatgpt_write_key.key_id<>excluded.key_id;
  if not exists (select 1 from jnotes_private.chatgpt_write_key where owner_uid=uid and public_key=p_public_key) then
    raise exception 'WRITE_KEY_MISMATCH';
  end if;
end $$;
revoke all on function public.chatgpt_enable_direct_saves(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_enable_direct_saves(uuid,uuid,text) to authenticated;

create or replace function public.chatgpt_todo_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=uid and epoch=a.epoch
    and cursor<=a.high_water and expires_at>now();
  return jsonb_build_object('owner',uid,'grant',g.grant_id,'linked',g.access_hash is not null,
    'cursor',g.cursor,'highWater',a.high_water,'canWrite',coalesce(g.can_write,false),
    'projectionVersion',coalesce(g.projection_version,1),'hasPending',exists (
      select 1 from jnotes_private.chatgpt_task_action q where q.grant_id=g.grant_id and q.result is null),
    'directSaves',exists (select 1 from jnotes_private.chatgpt_write_key k join public.vaults v using (owner_uid)
      where k.owner_uid=uid and k.epoch=a.epoch and k.key_id=v.key_id));
end $$;

create function jnotes_private.chatgpt_next_task(p_id uuid) returns uuid
language sql immutable set search_path='' as $$
  select (substr(h,1,12)||'8'||substr(h,14,3)||substr('89ab',(get_byte(b,8)>>4 & 3)+1,1)||substr(h,18,15))::uuid
  from (select b,encode(b,'hex') h from (select sha256(convert_to('jnotes.repeat.'||p_id::text,'UTF8')) b) hashed) encoded;
$$;
revoke all on function jnotes_private.chatgpt_next_task(uuid) from public,anon,authenticated,service_role;

create function jnotes_private.check_direct_record(e jsonb,k uuid) returns void
language plpgsql immutable set search_path='' as $$
begin
  if jsonb_typeof(e) is distinct from 'object' or e->>'key_id' is distinct from k::text or octet_length(e::text)>2800000
    or e->>'protocol_version' is distinct from '2' or e->>'algorithm' is distinct from 'X25519-HKDF-SHA256-A256GCM'
    or coalesce(octet_length(decode(e->>'ephemeral_key','base64')),0)<>32
    or coalesce(octet_length(decode(e->>'nonce','base64')),0)<>12
    or coalesce(octet_length(decode(e->>'ciphertext_with_tag','base64')),0)<16 then
    raise exception 'INVALID_DIRECT_ENVELOPE';
  end if;
end $$;
revoke all on function jnotes_private.check_direct_record(jsonb,uuid) from public,anon,authenticated,service_role;

-- The Edge Function encrypts outside the transaction. Both phases check the
-- live OAuth grant and the original job. The commit also checks the snapshot
-- cursor, source revision, and operation shape before writing normal history.
create function public.chatgpt_direct_save(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  k jnotes_private.chatgpt_write_key;
  n jnotes_private.chatgpt_note_job;
  t jnotes_private.chatgpt_task_action;
  s jnotes_private.chatgpt_note_share;
  b jnotes_private.chatgpt_trash_request;
  original public.records;
  category text := p->>'category';
  job_id uuid := (p->>'id')::uuid;
  target uuid;
  kind text;
  basis bigint;
  requested_at timestamptz;
  job_payload jsonb;
  next_task uuid;
  source jsonb;
  change jsonb;
  record_id uuid;
  revision bigint;
  deleted boolean;
  entry_count bigint;
  position integer := 0;
  seq bigint;
  bytes bigint := 0;
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found then return '{"status":"revoked"}'::jsonb; end if;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid and epoch=a.epoch
    and expires_at>now() and access_expires_at>now() and access_hash=p->>'accessHash';
  if not found then return '{"status":"revoked"}'::jsonb; end if;
  if p_action='completed' and category='task' and g.can_write then
    select q.* into t from jnotes_private.chatgpt_task_action q join public.records r
      on r.owner_uid=q.owner_uid and r.id=q.target and r.revision=q.basis+1 and not r.deleted
      where q.grant_id=g.grant_id and q.kind='complete' and q.target=(p->>'target')::uuid and q.result='applied';
    return case when t.id is not null then jsonb_build_object('status','applied','actionId',t.id) end;
  end if;
  select w.* into k from jnotes_private.chatgpt_write_key w join public.vaults v using (owner_uid)
    where w.owner_uid=a.owner_uid and w.epoch=a.epoch and w.key_id=v.key_id;
  if not found then return '{"status":"disabled"}'::jsonb; end if;
  select * into s from jnotes_private.chatgpt_note_share where owner_uid=a.owner_uid and grant_id=g.grant_id;

  if category='note' then
    if s.grant_id is null then return '{"status":"revoked"}'::jsonb; end if;
    select q.* into n from jnotes_private.chatgpt_note_job q where q.id=job_id and q.grant_id=g.grant_id and q.kind='create';
    if not found then return '{"status":"missing"}'::jsonb; end if;
    if n.state<>'queued' then return jsonb_build_object('status',n.state,'id',n.id,'noteId',n.note_id); end if;
    if n.expires_at<=now() then return '{"status":"expired"}'::jsonb; end if;
    target:=n.note_id; basis:=0; kind:='note'; requested_at:=n.requested_at; job_payload:=n.payload;
  elsif g.can_write and category in ('task','trash') then
    if category='trash' then
      select * into b from jnotes_private.chatgpt_trash_request where id=(p->>'batchId')::uuid and grant_id=g.grant_id
        and chat_key=p->>'chat' and state='approved';
      if not found then return '{"status":"missing"}'::jsonb; end if;
      select q.* into t from jsonb_array_elements(b.targets) item(value)
        join jnotes_private.chatgpt_task_action q on q.grant_id=g.grant_id and q.kind='trash'
          and q.target=(item.value->>'id')::uuid and q.basis=(item.value->>'revision')::bigint
        where q.result is null and (job_id is null or q.id=job_id) order by q.requested_at,q.id limit 1;
      if not found then return '{"status":"done"}'::jsonb; end if;
    else
      select q.* into t from jnotes_private.chatgpt_task_action q where q.id=job_id and q.grant_id=g.grant_id and q.kind in ('create','complete');
      if not found then return '{"status":"missing"}'::jsonb; end if;
      if t.result is not null then return jsonb_build_object('status',t.result,'actionId',t.id); end if;
    end if;
    job_id:=t.id; target:=t.target; basis:=t.basis; kind:=t.kind; requested_at:=t.requested_at; job_payload:=t.payload;
  else
    return '{"status":"revoked"}'::jsonb;
  end if;

  select * into original from public.records where owner_uid=a.owner_uid and id=target;
  if coalesce(original.revision,0)<>basis or coalesce(original.deleted,false) then
    if category='note' then
      update jnotes_private.chatgpt_note_job set state='changed',payload=null,finished_at=now() where id=job_id;
      return '{"status":"changed"}'::jsonb;
    end if;
    update jnotes_private.chatgpt_task_action set result='skipped',payload='{}' where id=job_id;
    return jsonb_build_object('status','skipped','actionId',job_id);
  end if;
  if original.id is not null then
    source:=coalesce(case when original.envelope->>'protocol_version'='2' then original.envelope->'source' end,
      jsonb_build_object('id',original.id,'revision',original.revision,
      'deleted',original.deleted,'envelope',original.envelope));
  end if;
  if kind='complete' then
    next_task:=jnotes_private.chatgpt_next_task(target);
    if exists (select 1 from public.records where owner_uid=a.owner_uid and id=next_task) then next_task:=null; end if;
  end if;

  if p_action='prepare' then
    return jsonb_build_object('status','ready','id',job_id,'kind',kind,'target',target,'basis',basis,'requestedAt',requested_at,
      'payload',job_payload,'nextTask',next_task,'source',source,'publicKey',k.public_key,'keyId',k.key_id,
      'owner',a.owner_uid,'deployment',(select deployment_id from public.public_bootstrap where singleton),
      'epoch',a.epoch,'grant',g.grant_id,'cursor',a.high_water,
      'taskSnapshot',case when g.cursor=a.high_water then g.snapshot end,
      'taskBasis',case when kind in ('complete','trash') then g.snapshot end,'taskCursor',g.cursor,
      'noteSnapshot',case when s.cursor=a.high_water then s.snapshot end);
  end if;
  if p_action is distinct from 'commit' or (p->>'cursor')::bigint is distinct from a.high_water
    or (p->>'epoch')::uuid is distinct from a.epoch or (p->>'grant')::uuid is distinct from g.grant_id
    or p->>'publicKey' is distinct from k.public_key or (p ? 'taskSnapshot') is distinct from (g.cursor=a.high_water)
    or (p ? 'noteSnapshot') is distinct from coalesce(s.cursor=a.high_water,false) then return '{"status":"retry"}'::jsonb; end if;

  if jsonb_typeof(p->'changes') is distinct from 'array' then raise exception 'INVALID_DIRECT_CHANGE'; end if;
  entry_count:=jsonb_array_length(p->'changes');
  if entry_count not between 1 and (case when next_task is not null then 2 else 1 end) then
    raise exception 'INVALID_DIRECT_CHANGE';
  end if;
  if (select count(*) from public.records where owner_uid=a.owner_uid)+entry_count-(case when basis>0 then 1 else 0 end)>a.max_records then
    return '{"status":"quota"}'::jsonb;
  end if;
  for change in select value from jsonb_array_elements(p->'changes') loop
    perform jnotes_private.check_direct_record(change,k.key_id);
    if (change->'source') is distinct from source then raise exception 'INVALID_DIRECT_SOURCE'; end if;
    bytes:=bytes+octet_length(change::text);
  end loop;
  if a.history_bytes+bytes>a.max_history_bytes then return '{"status":"quota"}'::jsonb; end if;
  seq:=a.high_water;
  for change in select value from jsonb_array_elements(p->'changes') loop
    position:=position+1;
    record_id:=case when position=1 then target else next_task end;
    revision:=case when position=1 then basis+1 else 1 end;
    deleted:=kind='trash';
    seq:=seq+1;
    insert into public.records values(a.owner_uid,record_id,revision,seq,change,deleted)
      on conflict (owner_uid,id) do update set revision=excluded.revision,seq=excluded.seq,envelope=excluded.envelope,deleted=excluded.deleted;
    insert into public.record_history(owner_uid,id,revision,seq,envelope,deleted,op_id,device_id)
      values(a.owner_uid,record_id,revision,seq,change,deleted,gen_random_uuid(),'00000000-0000-4000-8000-000000000001');
  end loop;
  update jnotes_private.owner_account set high_water=seq,history_bytes=history_bytes+bytes where owner_uid=a.owner_uid;
  if p ? 'taskSnapshot' then
    update jnotes_private.chatgpt_todo set cursor=seq,snapshot=p->'taskSnapshot',published_at=now() where grant_id=g.grant_id;
  end if;
  if p ? 'noteSnapshot' then
    update jnotes_private.chatgpt_note_share set cursor=seq,snapshot=p->'noteSnapshot' where grant_id=g.grant_id;
  end if;
  if category='note' then
    update jnotes_private.chatgpt_note_job set state='applied',payload=null,finished_at=now() where id=job_id;
    return jsonb_build_object('status','applied','id',job_id,'noteId',target);
  end if;
  update jnotes_private.chatgpt_task_action set result='applied',payload='{}' where id=job_id;
  return jsonb_build_object('status','applied','actionId',job_id);
end $$;
revoke all on function public.chatgpt_direct_save(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chatgpt_direct_save(text,jsonb) to service_role;
