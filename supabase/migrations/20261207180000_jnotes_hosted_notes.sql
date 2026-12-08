-- Hosted editing is opt-in. This migration never rewrites existing records or history.
set local lock_timeout = '10s';

create role jnotes_hosted_editor nologin;

create table jnotes_private.hosted_note_config (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  key_version text,
  fingerprint text,
  check (not enabled or (key_version is not null and fingerprint is not null))
);
insert into jnotes_private.hosted_note_config(singleton) values (true);

create table jnotes_private.hosted_note_settings (
  owner_uid uuid primary key references auth.users(id),
  epoch uuid not null,
  key_id uuid not null,
  future_notes boolean not null default false,
  version bigint not null default 0 check (version >= 0)
);

create table jnotes_private.hosted_note_head (
  owner_uid uuid not null references auth.users(id),
  note_id uuid not null,
  epoch uuid not null,
  key_id uuid not null,
  generation uuid not null,
  revision bigint not null check (revision between 1 and 9007199254740991),
  envelope_digest text not null check (envelope_digest ~ '^[A-Za-z0-9+/]{43}=$'),
  key_version text not null check (octet_length(key_version) between 1 and 320),
  wrapped_key text not null check (length(wrapped_key)=512 and wrapped_key ~ '^[A-Za-z0-9+/]+$'),
  primary key (owner_uid, note_id),
  unique (owner_uid, epoch, generation)
);

alter table jnotes_private.chatgpt_note_approval add column hosted_generation uuid;

create table jnotes_private.hosted_note_receipt (
  owner_uid uuid not null references auth.users(id),
  epoch uuid not null,
  approval_id uuid not null references jnotes_private.chatgpt_note_approval(id) on delete cascade,
  generation uuid not null,
  request_id uuid not null,
  fingerprint text not null check (fingerprint ~ '^[A-Za-z0-9+/]{43}=$'),
  base_revision bigint not null,
  revision bigint not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_uid, epoch, approval_id, request_id)
);

create table jnotes_private.hosted_note_read (
  approval_id uuid primary key references jnotes_private.chatgpt_note_approval(id) on delete cascade,
  revision bigint not null,
  total_bytes integer not null check (total_bytes between 0 and 2100000),
  coverage int4multirange not null
);

create table jnotes_private.hosted_note_nonce (
  nonce uuid primary key,
  expires_at timestamptz not null
);
create index hosted_note_nonce_expiry on jnotes_private.hosted_note_nonce(expires_at);

alter table jnotes_private.hosted_note_config enable row level security;
alter table jnotes_private.hosted_note_settings enable row level security;
alter table jnotes_private.hosted_note_head enable row level security;
alter table jnotes_private.hosted_note_receipt enable row level security;
alter table jnotes_private.hosted_note_read enable row level security;
alter table jnotes_private.hosted_note_nonce enable row level security;
revoke all on jnotes_private.hosted_note_config,jnotes_private.hosted_note_settings,
  jnotes_private.hosted_note_head,jnotes_private.hosted_note_receipt,jnotes_private.hosted_note_read,
  jnotes_private.hosted_note_nonce from public,anon,authenticated,service_role,jnotes_hosted_editor;

-- All fields are fixed ASCII after validation. PostgreSQL and the clients hash
-- the same compact JSON array without relying on object-key order.
create function jnotes_private.hosted_envelope_digest(e jsonb,k uuid) returns text
language plpgsql immutable set search_path='' as $$
declare
  value text;
begin
  perform jnotes_private.check_direct_record(e,k);
  if e->'protocol_version' is distinct from '2'::jsonb or
     (e - array['protocol_version','algorithm','key_id','ephemeral_key','nonce','ciphertext_with_tag']) <> '{}'::jsonb then
    raise exception 'INVALID_HOSTED_ENVELOPE';
  end if;
  foreach value in array array[e->>'ephemeral_key',e->>'nonce',e->>'ciphertext_with_tag'] loop
    if replace(encode(decode(value,'base64'),'base64'),chr(10),'') is distinct from value then
      raise exception 'INVALID_HOSTED_ENVELOPE';
    end if;
  end loop;
  return encode(sha256(convert_to('[2,'||to_jsonb(e->>'algorithm')::text||','||to_jsonb(e->>'key_id')::text
    ||','||to_jsonb(e->>'ephemeral_key')::text||','||to_jsonb(e->>'nonce')::text||','
    ||to_jsonb(e->>'ciphertext_with_tag')::text||']','UTF8')),'base64');
end $$;

create function jnotes_private.hosted_note_guard_head() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  h jnotes_private.hosted_note_head;
begin
  select w.* into h from jnotes_private.hosted_note_head w
    join jnotes_private.owner_account a on a.owner_uid=w.owner_uid and a.epoch=w.epoch
    join public.vaults v on v.owner_uid=w.owner_uid and v.key_id=w.key_id
    where w.owner_uid=new.owner_uid and w.note_id=new.id;
  if found and (new.deleted or new.revision is distinct from h.revision or
      jnotes_private.hosted_envelope_digest(new.envelope,h.key_id) is distinct from h.envelope_digest) then
    raise exception 'HOSTED_CLIENT_UPDATE_REQUIRED';
  end if;
  return new;
end $$;

create trigger hosted_note_guard_head before insert or update on public.records
  for each row execute function jnotes_private.hosted_note_guard_head();

create function jnotes_private.hosted_note_retire(p_owner uuid,p_note uuid default null)
returns void language plpgsql security definer set search_path='' as $$
begin
  with disabled as (
    delete from jnotes_private.hosted_note_head
      where owner_uid=p_owner and (p_note is null or note_id=p_note) returning generation
  ), revoked as (
    update jnotes_private.chatgpt_note_approval q set state='revoked',decided_at=clock_timestamp()
      where q.hosted_generation in (select generation from disabled)
        and q.state in ('pending','approved') returning q.id
  )
  delete from jnotes_private.hosted_note_read where approval_id in (select id from revoked);
  if p_note is null then
    update jnotes_private.hosted_note_settings set future_notes=false,version=version+1
      where owner_uid=p_owner and future_notes;
  end if;
end $$;

create function jnotes_private.hosted_note_retire_on_identity_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform jnotes_private.hosted_note_retire(old.owner_uid);
  return old;
end $$;

create trigger hosted_note_retire_connection_delete after delete on jnotes_private.chatgpt_todo
  for each row execute function jnotes_private.hosted_note_retire_on_identity_change();
create trigger hosted_note_retire_connection_change after update of grant_id,epoch,access_hash on jnotes_private.chatgpt_todo
  for each row when (old.grant_id is distinct from new.grant_id or old.epoch is distinct from new.epoch or new.access_hash is null)
  execute function jnotes_private.hosted_note_retire_on_identity_change();
create trigger hosted_note_retire_epoch after update of epoch on jnotes_private.owner_account
  for each row when (old.epoch is distinct from new.epoch)
  execute function jnotes_private.hosted_note_retire_on_identity_change();
create trigger hosted_note_retire_vault after update of key_id on public.vaults
  for each row when (old.key_id is distinct from new.key_id)
  execute function jnotes_private.hosted_note_retire_on_identity_change();
create trigger hosted_note_retire_vault_delete after delete on public.vaults
  for each row execute function jnotes_private.hosted_note_retire_on_identity_change();

create function jnotes_private.hosted_note_clear_read() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from jnotes_private.hosted_note_read where approval_id=new.id;
  return new;
end $$;
create trigger hosted_note_clear_read after update of state on jnotes_private.chatgpt_note_approval
  for each row when (old.state='approved' and new.state<>'approved')
  execute function jnotes_private.hosted_note_clear_read();

create function public.hosted_note_capabilities(p_note uuid default null) returns jsonb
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
    'keyVersion',c.key_version,'fingerprint',c.fingerprint,'futureNotes',coalesce(s.future_notes,false),
    'settingsVersion',coalesce(s.version,0),'generation',h.generation,'revision',h.revision);
end $$;

create function public.hosted_note_disable(p_note uuid,p_generation uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  uid uuid := jnotes_private.require_owner();
  h jnotes_private.hosted_note_head;
begin
  perform 1 from jnotes_private.owner_account where owner_uid=uid for update;
  if p_note is null or p_generation is null then return '{"status":"invalid_input"}'::jsonb; end if;
  select * into h from jnotes_private.hosted_note_head where owner_uid=uid and note_id=p_note;
  if h.generation is null then return '{"status":"private"}'::jsonb; end if;
  if h.generation is distinct from p_generation then return '{"status":"changed"}'::jsonb; end if;
  perform jnotes_private.hosted_note_retire(uid,p_note);
  return '{"status":"private"}'::jsonb;
end $$;

create function jnotes_private.hosted_note_take_nonce(p_nonce uuid,p_expiry timestamptz) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_nonce is null or p_expiry is null or p_expiry<=clock_timestamp()
      or p_expiry>clock_timestamp()+interval '70 seconds' then return false; end if;
  delete from jnotes_private.hosted_note_nonce where nonce in (
    select nonce from jnotes_private.hosted_note_nonce where expires_at<=clock_timestamp()
    order by expires_at limit 128
  );
  insert into jnotes_private.hosted_note_nonce values(p_nonce,p_expiry) on conflict do nothing;
  return found;
end $$;

revoke all on function jnotes_private.hosted_envelope_digest(jsonb,uuid),
  jnotes_private.hosted_note_guard_head(),jnotes_private.hosted_note_retire(uuid,uuid),
  jnotes_private.hosted_note_retire_on_identity_change(),jnotes_private.hosted_note_clear_read(),
  jnotes_private.hosted_note_take_nonce(uuid,timestamptz),public.hosted_note_capabilities(uuid),
  public.hosted_note_disable(uuid,uuid) from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant usage on schema jnotes_private to jnotes_hosted_editor;
grant execute on function jnotes_private.hosted_note_take_nonce(uuid,timestamptz) to jnotes_hosted_editor;
grant execute on function public.hosted_note_capabilities(uuid),public.hosted_note_disable(uuid,uuid) to authenticated;
