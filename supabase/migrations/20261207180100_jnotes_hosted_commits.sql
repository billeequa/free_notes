set local lock_timeout = '10s';

create table jnotes_private.note_title_entry (
  owner_uid uuid not null references auth.users(id),
  grant_id uuid not null,
  epoch uuid not null,
  note_id uuid not null,
  revision bigint not null check (revision > 0),
  title jsonb not null,
  primary key (owner_uid,note_id),
  check (jsonb_typeof(title)='object' and octet_length(title::text)<=4500)
);
create index note_title_entry_grant on jnotes_private.note_title_entry(owner_uid,grant_id,epoch,note_id);
alter table jnotes_private.note_title_entry enable row level security;
revoke all on jnotes_private.note_title_entry from public,anon,authenticated,service_role,jnotes_hosted_editor;

create function jnotes_private.hosted_title_write(p_owner uuid,p_grant uuid,p_epoch uuid,p_note uuid,p_revision bigint,p_title jsonb)
returns void language plpgsql set search_path='' as $$
begin
  insert into jnotes_private.note_title_entry values(p_owner,p_grant,p_epoch,p_note,p_revision,p_title)
    on conflict (owner_uid,note_id) do update set grant_id=excluded.grant_id,epoch=excluded.epoch,
      revision=excluded.revision,title=excluded.title;
end $$;

-- Release-managed capability and client trust pins are provisioned independently.
alter table jnotes_private.hosted_note_config add column spki text;
alter table jnotes_private.hosted_note_config add constraint hosted_note_config_spki
  check (not enabled or (spki is not null and octet_length(spki) between 500 and 650 and
    fingerprint=encode(sha256(decode(spki,'base64')),'base64')));

create function public.hosted_note_set_default(p_epoch uuid,p_version bigint,p_value boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  k uuid;
  s jnotes_private.hosted_note_settings;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid for update;
  select key_id into k from public.vaults where owner_uid=uid;
  select * into s from jnotes_private.hosted_note_settings where owner_uid=uid and epoch=a.epoch and key_id=k;
  if p_epoch is distinct from a.epoch or p_version is distinct from coalesce(s.version,0) then
    return '{"status":"changed"}'::jsonb;
  end if;
  if p_value is null or k is null or (p_value and (not exists (select 1 from jnotes_private.hosted_note_config where enabled)
      or not exists (select 1 from jnotes_private.chatgpt_todo g join jnotes_private.chatgpt_note_share n
        on n.owner_uid=g.owner_uid and n.grant_id=g.grant_id
        where g.owner_uid=uid and g.epoch=a.epoch and g.expires_at>clock_timestamp() and g.access_hash is not null)
      or not exists (select 1 from jnotes_private.chatgpt_write_key where owner_uid=uid and epoch=a.epoch and key_id=k))) then
    return '{"status":"disabled"}'::jsonb;
  end if;
  insert into jnotes_private.hosted_note_settings values(uid,a.epoch,k,p_value,p_version+1)
    on conflict (owner_uid) do update set epoch=excluded.epoch,key_id=excluded.key_id,
      future_notes=excluded.future_notes,version=excluded.version;
  return jsonb_build_object('status','saved','futureNotes',p_value,'settingsVersion',p_version+1);
end $$;

create function public.hosted_note_owner_list(p_after uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare uid uuid := jnotes_private.require_owner();
begin
  return coalesce((select jsonb_agg(to_jsonb(items) order by items.id) from (
    select h.note_id id,h.revision,h.generation from jnotes_private.hosted_note_head h
    join jnotes_private.owner_account a on a.owner_uid=h.owner_uid and a.epoch=h.epoch
    join public.vaults v on v.owner_uid=h.owner_uid and v.key_id=h.key_id
    where h.owner_uid=uid and (p_after is null or h.note_id>p_after)
    order by h.note_id limit 100
  ) items),'[]'::jsonb);
end $$;

create function public.hosted_note_disable_all() returns void
language plpgsql security definer set search_path='' as $$
declare uid uuid := jnotes_private.require_owner();
begin
  perform 1 from jnotes_private.owner_account where owner_uid=uid for update;
  perform jnotes_private.hosted_note_retire(uid);
end $$;

-- Capability data never contains a wrapping key's private half. Clients must
-- verify membership in a release-controlled manifest before using the SPKI.
create or replace function public.hosted_note_capabilities(p_note uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  a jnotes_private.owner_account;
  k uuid;
  c jnotes_private.hosted_note_config;
  s jnotes_private.hosted_note_settings;
  h jnotes_private.hosted_note_head;
begin
  select * into strict a from jnotes_private.owner_account where owner_uid=uid;
  select key_id into k from public.vaults where owner_uid=uid;
  select * into strict c from jnotes_private.hosted_note_config where singleton;
  select * into s from jnotes_private.hosted_note_settings where owner_uid=uid and epoch=a.epoch and key_id=k;
  select * into h from jnotes_private.hosted_note_head where owner_uid=uid and epoch=a.epoch and key_id=k and note_id=p_note;
  return jsonb_build_object('enabled',c.enabled,'epoch',a.epoch,'keyId',k,'wrapperFormat',1,'maxTextBytes',61440,
    'keyVersion',c.key_version,'fingerprint',c.fingerprint,'spki',c.spki,'futureNotes',coalesce(s.future_notes,false),
    'settingsVersion',coalesce(s.version,0),'generation',h.generation,'revision',h.revision);
end $$;

create function jnotes_private.hosted_wrapping_write(a jnotes_private.owner_account,p_note uuid,p_revision bigint,
  p_key uuid,p_generation uuid,p_envelope jsonb,p_wrapper jsonb) returns void
language plpgsql set search_path='' as $$
declare
  digest text := jnotes_private.hosted_envelope_digest(p_envelope,p_key);
  version text := p_wrapper->>'keyVersion';
begin
  if p_wrapper->'format' is distinct from '1'::jsonb or p_wrapper->>'envelopeDigest' is distinct from digest
    or not exists (select 1 from jnotes_private.hosted_note_config
      where key_version=version and spki is not null)
    then raise exception 'INVALID_HOSTED_WRAPPER'; end if;
  insert into jnotes_private.hosted_note_head values(a.owner_uid,p_note,a.epoch,p_key,
      p_generation,p_revision,digest,version,p_wrapper->>'wrappedKey')
    on conflict (owner_uid,note_id) do update set epoch=excluded.epoch,key_id=excluded.key_id,
      generation=excluded.generation,revision=excluded.revision,envelope_digest=excluded.envelope_digest,
      key_version=excluded.key_version,wrapped_key=excluded.wrapped_key;
end $$;

-- All callers lock owner_account and check the base before calling this
-- writer. Writes feed the original sequence and encrypted history.
create function jnotes_private.hosted_canonical_write(a jnotes_private.owner_account,p_note uuid,p_revision bigint,
  p_envelope jsonb,p_deleted boolean,p_op uuid,p_device uuid) returns bigint
language plpgsql set search_path='' as $$
declare n bigint := a.high_water+1;
begin
  insert into public.records values(a.owner_uid,p_note,p_revision,n,p_envelope,p_deleted)
    on conflict (owner_uid,id) do update set revision=excluded.revision,seq=excluded.seq,
      envelope=excluded.envelope,deleted=excluded.deleted;
  insert into public.record_history(owner_uid,id,revision,seq,envelope,deleted,op_id,device_id)
    values(a.owner_uid,p_note,p_revision,n,p_envelope,p_deleted,p_op,p_device);
  update jnotes_private.owner_account set high_water=n,history_bytes=history_bytes+octet_length(p_envelope::text)
    where owner_uid=a.owner_uid;
  return n;
end $$;

-- A task projection is advanced only if it was current when sealed. It
-- contains no note data, so a note revision changes only the projection AAD.
create function jnotes_private.hosted_projection_ok(a jnotes_private.owner_account,g jnotes_private.chatgpt_todo,p jsonb)
returns boolean language sql stable set search_path='' as $$
  select (p->>'cursor')::bigint is not distinct from a.high_water
    and (p ? 'taskSnapshot')=coalesce(g.cursor=a.high_water,false)
    and (not (p ? 'taskSnapshot') or (jsonb_typeof(p->'taskSnapshot')='object' and
      octet_length((p->'taskSnapshot')::text)<=3000000));
$$;

create function jnotes_private.hosted_advance_projection(a jnotes_private.owner_account,g jnotes_private.chatgpt_todo,p jsonb)
returns void language sql set search_path='' as $$
  update jnotes_private.chatgpt_todo set cursor=a.high_water+1,snapshot=p->'taskSnapshot',published_at=clock_timestamp()
    where grant_id=g.grant_id and p ? 'taskSnapshot';
$$;

-- Owner receipts live in normal canonical history. A writer can reconcile
-- an ambiguous transport result without gaining any access to hosted keys.
create function public.hosted_note_owner_receipt(p_epoch uuid,p_op uuid,p_note uuid,p_base bigint) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  r public.record_history;
begin
  if not exists (select 1 from jnotes_private.owner_account where owner_uid=uid and epoch=p_epoch)
    then return '{"status":"changed"}'::jsonb; end if;
  select * into r from public.record_history where owner_uid=uid and op_id=p_op;
  if not found then return '{"status":"missing"}'::jsonb; end if;
  if r.id is distinct from p_note or r.revision is distinct from p_base+1 then
    return '{"status":"request_id_reused"}'::jsonb;
  end if;
  return jsonb_build_object('status','OK','revision',r.revision,'seq',r.seq,'envelope',r.envelope,'deleted',r.deleted);
end $$;

-- Only Edge may pass owner identity and sealed title/projection updates.
-- Edge first validates the live Supabase owner session, or the live OAuth
-- grant for a typed MCP create. No client has direct EXECUTE on this RPC.
create function public.chatgpt_hosted_owner(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  s jnotes_private.hosted_note_settings;
  h jnotes_private.hosted_note_head;
  r public.records;
  prior public.record_history;
  c jnotes_private.hosted_note_config;
  k jnotes_private.chatgpt_write_key;
  q jnotes_private.chatgpt_note_job;
  v_key uuid;
  note uuid := (p->>'noteId')::uuid;
  op uuid := (p->>'op')::uuid;
  base bigint := (p->>'base')::bigint;
  generation uuid := (p->>'generation')::uuid;
  mode text := p->>'mode';
  envelope jsonb := p->'envelope';
  deleted boolean := coalesce((p->>'deleted')::boolean,false);
  seq bigint;
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found or (not (p ? 'accessHash') and ((p->>'owner')::uuid is distinct from a.owner_uid or
      not exists (select 1 from auth.sessions ses join auth.users u on u.id=ses.user_id
        where ses.user_id=a.owner_uid and ses.id=(p->>'ownerSession')::uuid and u.email_confirmed_at is not null)))
    then return '{"status":"revoked"}'::jsonb; end if;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid and epoch=a.epoch
    and expires_at>clock_timestamp() and access_hash is not null;
  if (p ? 'accessHash') and (g.access_hash is distinct from p->>'accessHash' or g.access_expires_at<=clock_timestamp())
    then return '{"status":"revoked"}'::jsonb; end if;
  select key_id into v_key from public.vaults where owner_uid=a.owner_uid;
  select * into c from jnotes_private.hosted_note_config where singleton;
  select * into s from jnotes_private.hosted_note_settings where owner_uid=a.owner_uid and epoch=a.epoch and key_id=v_key;
  select * into k from jnotes_private.chatgpt_write_key where owner_uid=a.owner_uid and epoch=a.epoch and key_id=v_key;
  select * into h from jnotes_private.hosted_note_head where owner_uid=a.owner_uid and note_id=note and epoch=a.epoch and key_id=v_key;
  select * into r from public.records where owner_uid=a.owner_uid and public.records.id=note;
  if p_action='create_basis' and p ? 'accessHash' then
    select * into q from jnotes_private.chatgpt_note_job where jnotes_private.chatgpt_note_job.id=op
      and grant_id=g.grant_id and note_id=note and kind='create';
    if q.id is null or q.expires_at<=clock_timestamp() then return '{"status":"missing"}'::jsonb; end if;
    if q.state<>'queued' then return jsonb_build_object('status',q.state,'noteId',q.note_id,'id',q.id); end if;
  end if;
  if p_action in ('basis','create_basis') then
    return jsonb_build_object('status','ready','owner',a.owner_uid,'epoch',a.epoch,'keyId',v_key,'publicKey',k.public_key,
      'grant',g.grant_id,'cursor',a.high_water,'taskSnapshot',case when g.cursor=a.high_water then g.snapshot end,
      'futureNotes',coalesce(s.future_notes,false),'settingsVersion',coalesce(s.version,0),
      'noteSnapshot',(select snapshot from jnotes_private.chatgpt_note_share
        where owner_uid=a.owner_uid and grant_id=g.grant_id and cursor=a.high_water),
      'enabled',c.enabled,'keyVersion',c.key_version,'fingerprint',c.fingerprint,'spki',c.spki,
      'generation',h.generation,'revision',r.revision,'deleted',r.deleted,
      'requestedAt',q.requested_at,'payload',q.payload,
      'deployment',(select deployment_id from public.public_bootstrap where singleton),
      'sharing',exists (select 1 from jnotes_private.chatgpt_note_share where owner_uid=a.owner_uid and grant_id=g.grant_id));
  end if;
  if p_action is distinct from 'commit' or base is null or base<0 or note is null or op is null or
      (p->>'device')::uuid is null or (p->>'epoch')::uuid is distinct from a.epoch or
      (p->>'keyId')::uuid is distinct from v_key then return '{"status":"changed"}'::jsonb; end if;
  if p ? 'accessHash' then
    select * into q from jnotes_private.chatgpt_note_job where jnotes_private.chatgpt_note_job.id=op
      and grant_id=g.grant_id and note_id=note and kind='create';
    if q.id is null or mode not in ('default','private') or base<>0 or deleted or q.expires_at<=clock_timestamp() then
      return '{"status":"revoked"}'::jsonb;
    end if;
  end if;
  select * into prior from public.record_history where owner_uid=a.owner_uid and op_id=op;
  if found then
    if prior.id is distinct from note or prior.revision is distinct from base+1 or prior.envelope is distinct from envelope
       or prior.deleted is distinct from deleted then return '{"status":"request_id_reused"}'::jsonb; end if;
    return jsonb_build_object('status','OK','revision',prior.revision,'seq',prior.seq);
  end if;
  if coalesce(r.revision,0)<>base then
    return jsonb_build_object('status','CONFLICT','current',case when r.id is not null then to_jsonb(r)-'owner_uid' end);
  end if;
  if mode is null or mode not in ('enable','edit','retire','private','default') or
      ((mode in ('enable','default','private') and h.generation is not null)
       or (mode in ('edit','retire') and (h.generation is null or h.generation is distinct from generation))) then
    return '{"status":"changed"}'::jsonb;
  end if;
  if mode='enable' and (base=0 or r.deleted or deleted) or
      mode='default' and (base<>0 or deleted or not coalesce(s.future_notes,false)) or
      mode='private' and base=0 and p->>'kind'='standard' and coalesce(s.future_notes,false) or
      mode in ('default','enable') and (not c.enabled or k.public_key is null or
        (p->>'settingsVersion')::bigint is distinct from coalesce(s.version,0)) then
    return '{"status":"changed"}'::jsonb;
  end if;
  if mode in ('enable','default','edit') and (generation is null or deleted or
      (p->>'grant')::uuid is distinct from g.grant_id or
      not exists (select 1 from jnotes_private.chatgpt_note_share where owner_uid=a.owner_uid and grant_id=g.grant_id)
      or jsonb_typeof(p->'title') is distinct from 'object') then return '{"status":"disabled"}'::jsonb; end if;
  if (p->>'kind'='task' and ((p->>'cursor')::bigint is distinct from a.high_water or p ? 'taskSnapshot'))
    or (p->>'kind' is distinct from 'task' and not jnotes_private.hosted_projection_ok(a,g,p)) then return '{"status":"retry"}'::jsonb; end if;
  if a.history_bytes+octet_length(envelope::text)>a.max_history_bytes or
      (base=0 and (select count(*) from public.records where owner_uid=a.owner_uid)>=a.max_records) then
    return '{"status":"quota"}'::jsonb;
  end if;
  if mode in ('enable','default','edit') then
    perform jnotes_private.hosted_wrapping_write(a,note,base+1,v_key,generation,envelope,p->'wrapper');
  else
    if q.id is not null then perform jnotes_private.hosted_envelope_digest(envelope,v_key);
    else perform jnotes_private.check_envelope(envelope,v_key); end if;
    if mode='retire' then perform jnotes_private.hosted_note_retire(a.owner_uid,note); end if;
  end if;
  if mode='enable' then
    update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=clock_timestamp()
      where grant_id=g.grant_id and note_id=note and state in ('approved','pending');
    perform jnotes_private.chatgpt_sweep_note_relay();
  end if;
  seq:=jnotes_private.hosted_canonical_write(a,note,base+1,envelope,deleted,op,(p->>'device')::uuid);
  if (p ? 'title') and not deleted and g.grant_id is not null then
    perform jnotes_private.hosted_title_write(a.owner_uid,g.grant_id,a.epoch,note,base+1,p->'title');
  else
    delete from jnotes_private.note_title_entry where owner_uid=a.owner_uid and note_id=note;
  end if;
  if q.id is not null then
    update jnotes_private.chatgpt_note_job set state='applied',payload=null,finished_at=clock_timestamp()
      where jnotes_private.chatgpt_note_job.id=q.id;
  end if;
  perform jnotes_private.hosted_advance_projection(a,g,p);
  return jsonb_build_object('status','OK','revision',base+1,'seq',seq,'generation',generation);
end $$;

-- Keep the installed v1 client RPC and its exact idempotency behavior. A
-- new opaque Personal creation during default-on needs a typed writer.
alter function public.commit_operation(uuid,bigint,uuid,uuid,uuid,bigint,jsonb,boolean) rename to commit_operation_legacy;
revoke all on function public.commit_operation_legacy(uuid,bigint,uuid,uuid,uuid,bigint,jsonb,boolean)
  from public,anon,authenticated,service_role,jnotes_hosted_editor;
create function public.commit_operation(p_epoch uuid,p_floor bigint,p_op_id uuid,p_device_id uuid,p_id uuid,
  p_expected_revision bigint,p_envelope jsonb,p_deleted boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid := jnotes_private.require_owner();
begin
  perform 1 from jnotes_private.owner_account where owner_uid=uid for update;
  if p_expected_revision=0 and exists (select 1 from jnotes_private.hosted_note_settings
      where owner_uid=uid and epoch=p_epoch and future_notes)
      and not exists (select 1 from public.record_history where owner_uid=uid and op_id=p_op_id) then
    raise exception 'HOSTED_CLIENT_UPDATE_REQUIRED';
  end if;
  return public.commit_operation_legacy(p_epoch,p_floor,p_op_id,p_device_id,p_id,p_expected_revision,p_envelope,p_deleted);
end $$;
revoke all on function public.commit_operation(uuid,bigint,uuid,uuid,uuid,bigint,jsonb,boolean)
  from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function public.commit_operation(uuid,bigint,uuid,uuid,uuid,bigint,jsonb,boolean) to authenticated;

revoke all on function public.hosted_note_owner_receipt(uuid,uuid,uuid,bigint),public.hosted_note_owner_list(uuid),
  public.hosted_note_disable_all(),public.hosted_note_set_default(uuid,bigint,boolean),public.chatgpt_hosted_owner(text,jsonb),
  jnotes_private.hosted_title_write(uuid,uuid,uuid,uuid,bigint,jsonb),
  jnotes_private.hosted_wrapping_write(jnotes_private.owner_account,uuid,bigint,uuid,uuid,jsonb,jsonb),
  jnotes_private.hosted_canonical_write(jnotes_private.owner_account,uuid,bigint,jsonb,boolean,uuid,uuid),
  jnotes_private.hosted_projection_ok(jnotes_private.owner_account,jnotes_private.chatgpt_todo,jsonb),
  jnotes_private.hosted_advance_projection(jnotes_private.owner_account,jnotes_private.chatgpt_todo,jsonb)
  from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function public.hosted_note_owner_receipt(uuid,uuid,uuid,bigint),public.hosted_note_owner_list(uuid),
  public.hosted_note_disable_all(),public.hosted_note_set_default(uuid,bigint,boolean) to authenticated;
grant execute on function public.chatgpt_hosted_owner(text,jsonb) to service_role;
