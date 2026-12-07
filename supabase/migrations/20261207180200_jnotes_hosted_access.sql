set local lock_timeout = '10s';

create table jnotes_private.hosted_note_read_request (
  approval_id uuid not null references jnotes_private.chatgpt_note_approval(id) on delete cascade,
  request_id uuid not null,
  revision bigint not null,
  offset_bytes integer not null check (offset_bytes>=0),
  primary key (approval_id,request_id)
);
alter table jnotes_private.hosted_note_read_request enable row level security;
revoke all on jnotes_private.hosted_note_read_request from public,anon,authenticated,service_role,jnotes_hosted_editor;

create or replace function jnotes_private.hosted_note_clear_read() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  delete from jnotes_private.hosted_note_read where approval_id=new.id;
  delete from jnotes_private.hosted_note_read_request where approval_id=new.id;
  return new;
end $$;

-- Authentication and all final decisions serialize with canonical writes
-- and existing owner-scoped revocation RPCs. The wrapper is only returned
-- to the restricted Worker login during an approved prepare.
create function jnotes_private.hosted_note_worker(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  q jnotes_private.chatgpt_note_approval;
  h jnotes_private.hosted_note_head;
  r public.records;
  k jnotes_private.chatgpt_write_key;
  c jnotes_private.hosted_note_config;
  receipt jnotes_private.hosted_note_receipt;
  read_request jnotes_private.hosted_note_read_request;
  evidence jnotes_private.hosted_note_read;
  op uuid := (p->>'requestId')::uuid;
  approval uuid := (p->>'approvalId')::uuid;
  base bigint := (p->>'revision')::bigint;
  first_byte integer := (p->>'start')::integer;
  last_byte integer := (p->>'end')::integer;
  total_bytes integer := (p->>'totalBytes')::integer;
  fingerprint text := p->>'fingerprint';
  action_kind text := p->>'kind';
  envelope jsonb := p->'envelope';
  next_coverage int4multirange;
begin
  if op is null or nullif(p->>'chat','') is null then return '{"status":"chat_required"}'::jsonb; end if;
  select * into a from jnotes_private.owner_account where singleton for update;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid and epoch=a.epoch
    and expires_at>clock_timestamp() and access_expires_at>clock_timestamp() and access_hash=p->>'accessHash';
  if g.grant_id is null or not exists (select 1 from jnotes_private.chatgpt_note_share
      where owner_uid=a.owner_uid and grant_id=g.grant_id) then return '{"status":"revoked"}'::jsonb; end if;
  if p_action='status' then
    select z.* into receipt from jnotes_private.hosted_note_receipt z
      join jnotes_private.chatgpt_note_approval x on x.id=z.approval_id
      where z.owner_uid=a.owner_uid and z.epoch=a.epoch and z.request_id=op
        and x.grant_id=g.grant_id and x.chat_key=p->>'chat'
        and (approval is null or x.id=approval);
    approval:=receipt.approval_id;
  end if;
  select * into q from jnotes_private.chatgpt_note_approval where id=approval and grant_id=g.grant_id
    and chat_key=p->>'chat' and mode='edit';
  if q.id is null then return '{"status":"approval_needed"}'::jsonb; end if;
  if q.state<>'approved' or q.expires_at<=clock_timestamp() then return '{"status":"revoked"}'::jsonb; end if;
  select * into h from jnotes_private.hosted_note_head where owner_uid=a.owner_uid and note_id=q.note_id
    and epoch=a.epoch and generation=q.hosted_generation;
  select * into k from jnotes_private.chatgpt_write_key w where w.owner_uid=a.owner_uid and w.epoch=a.epoch
    and w.key_id=h.key_id and exists (select 1 from public.vaults v where v.owner_uid=w.owner_uid and v.key_id=w.key_id);
  if h.note_id is null or k.public_key is null then return '{"status":"revoked"}'::jsonb; end if;
  select * into c from jnotes_private.hosted_note_config where singleton;
  if not c.enabled then return '{"status":"temporarily_unavailable"}'::jsonb; end if;
  if p_action<>'status' then
    select * into receipt from jnotes_private.hosted_note_receipt where owner_uid=a.owner_uid and epoch=a.epoch
      and approval_id=q.id and request_id=op;
  end if;
  if receipt.request_id is not null then
    if p_action<>'status' and (action_kind is distinct from 'edit' or fingerprint is distinct from receipt.fingerprint)
      then return '{"status":"request_id_reused"}'::jsonb; end if;
    return jsonb_build_object('status','applied','noteId',q.note_id,'revision',receipt.revision,'requestId',op);
  end if;
  if p_action='status' then return '{"status":"missing"}'::jsonb; end if;

  select * into r from public.records where owner_uid=a.owner_uid and id=q.note_id and not deleted;
  if r.id is null or r.revision is distinct from h.revision then return '{"status":"revoked"}'::jsonb; end if;
  select * into read_request from jnotes_private.hosted_note_read_request where approval_id=q.id and request_id=op;
  if read_request.request_id is not null and (action_kind is distinct from 'read' or
      first_byte is distinct from read_request.offset_bytes or
      (base is not null and base is distinct from read_request.revision)) then
    return '{"status":"request_id_reused"}'::jsonb;
  end if;
  if (coalesce(base,read_request.revision) is not null and
      coalesce(base,read_request.revision)<>r.revision) then
    return jsonb_build_object('status','changed','revision',r.revision);
  end if;
  if p_action='prepare' then
    if action_kind='edit' and (base is null or not exists (select 1 from jnotes_private.hosted_note_read
      where approval_id=q.id and revision=r.revision)) then return '{"status":"approval_needed"}'::jsonb; end if;
    if action_kind not in ('edit','read') or action_kind is null then return '{"status":"invalid_input"}'::jsonb; end if;
    return jsonb_build_object('status','ready','context',jsonb_build_object('owner',a.owner_uid,'epoch',a.epoch,
      'deployment',(select deployment_id from public.public_bootstrap where singleton),'keyId',k.key_id,
      'id',r.id,'revision',r.revision,'deleted',false,'generation',h.generation),
      'envelope',r.envelope,'wrapper',jsonb_build_object('format',1,'keyVersion',h.key_version,
        'envelopeDigest',h.envelope_digest,'wrappedKey',h.wrapped_key),
      'publicKey',k.public_key,'nextRecipient',jsonb_build_object('keyVersion',c.key_version,'fingerprint',c.fingerprint,'spki',c.spki),
      'grant',g.grant_id,'cursor',a.high_water);
  end if;
  if base is distinct from r.revision or (p->>'generation')::uuid is distinct from h.generation
      or p->>'digest' is distinct from h.envelope_digest then
    return jsonb_build_object('status','changed','revision',r.revision);
  end if;
  if first_byte is null or last_byte is null or total_bytes is null or total_bytes not between 0 and 2100000
      or first_byte<0 or last_byte<first_byte or last_byte>total_bytes then return '{"status":"invalid_input"}'::jsonb; end if;
  select * into evidence from jnotes_private.hosted_note_read where approval_id=q.id and revision=r.revision;
  if p_action='finish_read' and action_kind='read' then
    if last_byte-first_byte>61440 or (first_byte=last_byte and first_byte<>total_bytes)
      then return '{"status":"invalid_input"}'::jsonb; end if;
    if evidence.revision is not null and evidence.total_bytes<>total_bytes then return '{"status":"changed"}'::jsonb; end if;
    if read_request.request_id is null and (select count(*) from jnotes_private.hosted_note_read_request
      where approval_id=q.id)>=20000 then return '{"status":"busy"}'::jsonb; end if;
    next_coverage:=coalesce(evidence.coverage,'{}'::int4multirange)
      + int4multirange(int4range(first_byte,last_byte,'[)'));
    if (select count(*) from unnest(next_coverage))>128 then return '{"status":"busy"}'::jsonb; end if;
    insert into jnotes_private.hosted_note_read values(q.id,r.revision,total_bytes,next_coverage)
      on conflict (approval_id) do update set revision=excluded.revision,total_bytes=excluded.total_bytes,coverage=excluded.coverage;
    insert into jnotes_private.hosted_note_read_request values(q.id,op,r.revision,first_byte) on conflict do nothing;
    return '{"status":"authorized"}'::jsonb;
  end if;
  if p_action is distinct from 'commit' or action_kind is distinct from 'edit' then
    return '{"status":"invalid_input"}'::jsonb;
  end if;
  if evidence.revision is null or evidence.total_bytes<>total_bytes or p->>'evidence' is null or
    (case p->>'evidence'
      when 'title' then false
      when 'full' then not (int4range(0,total_bytes,'[)') <@ evidence.coverage)
      when 'range' then not (int4range(first_byte,last_byte,'[)') <@ evidence.coverage)
      else true
    end) then return '{"status":"approval_needed"}'::jsonb; end if;
  if not jnotes_private.hosted_projection_ok(a,g,p) or (p->>'grant')::uuid is distinct from g.grant_id then
    return '{"status":"retry"}'::jsonb;
  end if;
  if not exists (select 1 from jnotes_private.note_title_entry where owner_uid=a.owner_uid
      and grant_id=g.grant_id and epoch=a.epoch and note_id=r.id and revision=r.revision)
    or jsonb_typeof(p->'title') is distinct from 'object' then return '{"status":"changed"}'::jsonb; end if;
  if fingerprint is null or fingerprint !~ '^[A-Za-z0-9+/]{43}=$' then return '{"status":"invalid_input"}'::jsonb; end if;
  if octet_length(envelope::text)>2800000 then return '{"status":"too_large"}'::jsonb; end if;
  if a.history_bytes+octet_length(envelope::text)>a.max_history_bytes then return '{"status":"quota"}'::jsonb; end if;
  if (select count(*) from jnotes_private.hosted_note_receipt z where z.approval_id=q.id)>=20000
    then return '{"status":"busy"}'::jsonb; end if;
  perform jnotes_private.hosted_wrapping_write(a,r.id,r.revision+1,h.key_id,h.generation,envelope,p->'wrapper');
  perform jnotes_private.hosted_canonical_write(a,r.id,r.revision+1,envelope,false,gen_random_uuid(),
    '00000000-0000-4000-8000-000000000001');
  perform jnotes_private.hosted_title_write(a.owner_uid,g.grant_id,a.epoch,r.id,r.revision+1,p->'title');
  perform jnotes_private.hosted_advance_projection(a,g,p);
  insert into jnotes_private.hosted_note_receipt(owner_uid,epoch,approval_id,generation,request_id,fingerprint,base_revision,revision)
    values(a.owner_uid,a.epoch,q.id,h.generation,op,fingerprint,r.revision,r.revision+1);
  return jsonb_build_object('status','applied','noteId',q.note_id,'revision',r.revision+1,'requestId',op);
end $$;
revoke all on function jnotes_private.hosted_note_worker(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function jnotes_private.hosted_note_worker(text,jsonb) to jnotes_hosted_editor;

-- Edge pre-seals projections. It never receives a hosted wrapper.
create function public.chatgpt_hosted_edge(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
  q jnotes_private.chatgpt_note_approval;
  entry jnotes_private.note_title_entry;
  note_mode text;
  note uuid := (p->>'noteId')::uuid;
  ref uuid := (p->>'id')::uuid;
  host_generation uuid;
  rows jsonb;
  items jsonb := p->'entries';
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  select * into g from jnotes_private.chatgpt_todo where owner_uid=a.owner_uid and epoch=a.epoch
    and expires_at>clock_timestamp() and access_hash is not null;
  if g.grant_id is null or not exists (select 1 from jnotes_private.chatgpt_note_share
      where owner_uid=a.owner_uid and grant_id=g.grant_id) then return '{"status":"disabled"}'::jsonb; end if;
  if p_action='publish' then
    if (p->>'owner')::uuid is distinct from a.owner_uid or (p->>'grant')::uuid is distinct from g.grant_id
      or (p->>'epoch')::uuid is distinct from a.epoch or (p->>'cursor')::bigint is distinct from a.high_water
      or jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)>5000 then
      return '{"status":"changed"}'::jsonb;
    end if;
    insert into jnotes_private.note_title_entry
      select a.owner_uid,g.grant_id,a.epoch,r.id,r.revision,j.value->'title'
      from jsonb_array_elements(items) j(value) join public.records r on r.owner_uid=a.owner_uid
        and r.id=(j.value->>'id')::uuid and r.revision=(j.value->>'revision')::bigint and not r.deleted
      on conflict (owner_uid,note_id) do update set grant_id=excluded.grant_id,epoch=excluded.epoch,
        revision=excluded.revision,title=excluded.title
        where note_title_entry.grant_id<>excluded.grant_id or note_title_entry.epoch<>excluded.epoch
          or note_title_entry.revision<excluded.revision;
    return '{"status":"published"}'::jsonb;
  end if;
  if g.access_hash is distinct from p->>'accessHash' or g.access_expires_at<=clock_timestamp()
    then return '{"status":"revoked"}'::jsonb; end if;
  if p_action='titles' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.id),'[]'::jsonb) into rows from (
      select e.note_id id,e.revision,e.title,case when h.note_id is null then 'device' else 'hosted' end mode
      from jnotes_private.note_title_entry e join public.records r on r.owner_uid=e.owner_uid and r.id=e.note_id
        and r.revision=e.revision and not r.deleted
      left join jnotes_private.hosted_note_head h on h.owner_uid=e.owner_uid and h.note_id=e.note_id
        and h.epoch=a.epoch and h.revision=e.revision
      where e.owner_uid=a.owner_uid and e.grant_id=g.grant_id and e.epoch=a.epoch
        and (ref is null or e.note_id>ref) order by e.note_id limit 51
        offset greatest(0,least(50000,coalesce((p->>'offset')::integer,0)))
    ) x;
    return jsonb_build_object('status','ok','owner',a.owner_uid,'grant',g.grant_id,'epoch',a.epoch,'cursor',a.high_water,
      'entries',rows,'indexed',exists (select 1 from jnotes_private.note_title_entry
        where owner_uid=a.owner_uid and grant_id=g.grant_id and epoch=a.epoch),'partial',exists (select 1 from jnotes_private.note_title_entry e
        join public.records r on r.owner_uid=e.owner_uid and r.id=e.note_id and not r.deleted and r.revision<>e.revision
        where e.owner_uid=a.owner_uid and e.grant_id=g.grant_id and e.epoch=a.epoch));
  end if;
  if nullif(p->>'chat','') is null then return '{"status":"chat_required"}'::jsonb; end if;
  if p_action in ('route','basis') then
    select * into q from jnotes_private.chatgpt_note_approval where id=ref
      and grant_id=g.grant_id and chat_key=p->>'chat';
    if q.id is null or q.hosted_generation is null then return '{"status":"device"}'::jsonb; end if;
    if q.state<>'approved' or q.expires_at<=clock_timestamp() then return '{"status":"revoked"}'::jsonb; end if;
    if p_action='route' then return '{"status":"hosted"}'::jsonb; end if;
    note:=q.note_id;
  end if;
  select h.generation into host_generation from jnotes_private.hosted_note_head h
    where h.owner_uid=a.owner_uid and h.note_id=note and h.epoch=a.epoch;
  note_mode:=case when host_generation is null then 'device' else 'hosted' end;
  select e.* into entry from jnotes_private.note_title_entry e join public.records r
    on r.owner_uid=e.owner_uid and r.id=e.note_id and r.revision=e.revision and not r.deleted
    where e.owner_uid=a.owner_uid and e.note_id=note and e.grant_id=g.grant_id and e.epoch=a.epoch;
  if p_action='lookup' then
    if entry.note_id is null then return '{"status":"missing"}'::jsonb; end if;
    return jsonb_build_object('status','ok','owner',a.owner_uid,'grant',g.grant_id,'epoch',a.epoch,
      'revision',entry.revision,'title',entry.title,'mode',note_mode);
  end if;
  if p_action='basis' then
    if host_generation is null or host_generation is distinct from q.hosted_generation
        or entry.note_id is null then return '{"status":"revoked"}'::jsonb; end if;
    return jsonb_build_object('status','ready','owner',a.owner_uid,'grant',g.grant_id,'epoch',a.epoch,
      'cursor',a.high_water,'title',entry.title,'noteId',note,'revision',entry.revision,
      'taskSnapshot',case when g.cursor=a.high_water then g.snapshot end);
  end if;
  if p_action='request' then
    if entry.note_id is null or entry.revision is distinct from (p->>'revision')::bigint then
      return '{"status":"changed"}'::jsonb;
    end if;
    if note_mode='hosted' and not exists (select 1 from jnotes_private.hosted_note_config where enabled)
      then return '{"status":"temporarily_unavailable"}'::jsonb; end if;
    select * into q from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id and chat_key=p->>'chat'
      and note_id=note and hosted_generation is not distinct from host_generation and state in ('approved','pending')
      and expires_at>clock_timestamp()
      and (state='approved' or requested_revision=entry.revision)
      order by decided_at desc nulls last,requested_at desc limit 1;
    if q.id is null then
      update jnotes_private.chatgpt_note_approval set state='revoked',decided_at=clock_timestamp()
        where grant_id=g.grant_id and chat_key=p->>'chat' and note_id=note
          and state='pending' and requested_revision<>entry.revision;
      if (select count(*) from jnotes_private.chatgpt_note_approval where grant_id=g.grant_id
        and state='pending' and expires_at>clock_timestamp())>=20 then return '{"status":"busy"}'::jsonb; end if;
      insert into jnotes_private.chatgpt_note_approval(id,grant_id,note_id,requested_revision,title,mode,expires_at,chat_key,hosted_generation)
        values(ref,g.grant_id,note,entry.revision,p->'title','edit',clock_timestamp()+interval '1 day',p->>'chat',host_generation)
        returning * into q;
    end if;
    return jsonb_build_object('id',q.id,'noteId',q.note_id,'mode',q.mode,'accessMode',note_mode,'title',q.title,'status',q.state);
  end if;
  return '{"status":"invalid_input"}'::jsonb;
end $$;
revoke all on function public.chatgpt_hosted_edge(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function public.chatgpt_hosted_edge(text,jsonb) to service_role;

-- Calls from old connector/worker versions cannot use a hosted grant through
-- the device relay. Enrolling also scrubs pending results from old grants.
alter function public.chatgpt_note_operation(text,jsonb) rename to chatgpt_note_operation_legacy;
revoke all on function public.chatgpt_note_operation_legacy(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
create function public.chatgpt_note_operation(action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  result jsonb;
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  if action='mcp_enqueue' and p->>'kind'<>'create' and exists (
    select 1 from jnotes_private.chatgpt_note_approval q where q.id=(p->>'approvalId')::uuid and
      (q.hosted_generation is not null or exists (select 1 from jnotes_private.hosted_note_head w
        where w.owner_uid=a.owner_uid and w.epoch=a.epoch and w.note_id=q.note_id))
  ) then return '{"status":"approval_needed"}'::jsonb; end if;
  if action='mcp_request' and exists (select 1 from jnotes_private.hosted_note_head where owner_uid=a.owner_uid
      and epoch=a.epoch and note_id=(p->>'noteId')::uuid) then
    return '{"status":"temporarily_unavailable"}'::jsonb;
  end if;
  result:=public.chatgpt_note_operation_legacy(action,p);
  if action in ('owner_request','mcp_approval') and result ? 'id' then
    result:=result||jsonb_build_object('accessMode',case when exists (select 1 from jnotes_private.chatgpt_note_approval
      where id=(result->>'id')::uuid and hosted_generation is not null) then 'hosted' else 'device' end);
  end if;
  if action='owner_disable' and result->>'status'='disabled' then
    perform jnotes_private.hosted_note_retire(a.owner_uid);
    delete from jnotes_private.note_title_entry where owner_uid=a.owner_uid;
  end if;
  return result;
end $$;
revoke all on function public.chatgpt_note_operation(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function public.chatgpt_note_operation(text,jsonb) to service_role;

alter function public.chatgpt_direct_save(text,jsonb) rename to chatgpt_direct_save_legacy;
revoke all on function public.chatgpt_direct_save_legacy(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
create function public.chatgpt_direct_save(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a jnotes_private.owner_account;
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  if p->>'category'='note' and exists (select 1 from jnotes_private.hosted_note_settings
    where owner_uid=a.owner_uid and epoch=a.epoch and future_notes) then
    return '{"status":"client_update_required"}'::jsonb;
  end if;
  return public.chatgpt_direct_save_legacy(p_action,p);
end $$;
revoke all on function public.chatgpt_direct_save(text,jsonb) from public,anon,authenticated,service_role,jnotes_hosted_editor;
grant execute on function public.chatgpt_direct_save(text,jsonb) to service_role;
