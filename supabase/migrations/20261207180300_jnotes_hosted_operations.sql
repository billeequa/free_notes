set local lock_timeout = '10s';
create role jnotes_hosted_rotator nologin;
grant usage on schema jnotes_private to jnotes_hosted_rotator;

create table jnotes_private.hosted_note_audit (
  created_at timestamptz not null default clock_timestamp(),
  actor text not null check (actor in ('worker','owner','operator')),
  operation text not null check (operation in ('read','edit','disable','rotate')),
  record_id uuid,
  approval_id uuid,
  revision bigint,
  key_version text
);
create index hosted_note_audit_time on jnotes_private.hosted_note_audit(created_at);
alter table jnotes_private.hosted_note_audit enable row level security;
revoke all on jnotes_private.hosted_note_audit from public,anon,authenticated,service_role,jnotes_hosted_editor,jnotes_hosted_rotator;

create function jnotes_private.hosted_note_audit_event() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then
    insert into jnotes_private.hosted_note_audit(actor,operation,record_id,revision,key_version)
      values('owner','disable',old.note_id,old.revision,old.key_version);
    return old;
  end if;
  insert into jnotes_private.hosted_note_audit(actor,operation,record_id,approval_id,revision,key_version)
    select 'worker',tg_argv[0],q.note_id,new.approval_id,new.revision,h.key_version
    from jnotes_private.chatgpt_note_approval q join jnotes_private.hosted_note_head h
      on h.generation=q.hosted_generation where q.id=new.approval_id;
  return new;
end $$;
create trigger hosted_note_audit_disable after delete on jnotes_private.hosted_note_head
  for each row execute function jnotes_private.hosted_note_audit_event();
create trigger hosted_note_audit_edit after insert on jnotes_private.hosted_note_receipt
  for each row execute function jnotes_private.hosted_note_audit_event('edit');
create trigger hosted_note_audit_read after insert on jnotes_private.hosted_note_read_request
  for each row execute function jnotes_private.hosted_note_audit_event('read');

-- Only an explicitly provisioned operator login is allowed to move
-- current wrappers between versions. No canonical revision is created.
create function jnotes_private.hosted_note_rotate(p_action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  a jnotes_private.owner_account;
  h jnotes_private.hosted_note_head;
  c jnotes_private.hosted_note_config;
  target uuid := (p->>'noteId')::uuid;
  after_id uuid := (p->>'after')::uuid;
begin
  select * into a from jnotes_private.owner_account where singleton for update;
  select * into c from jnotes_private.hosted_note_config where singleton;
  if (p->>'next') is distinct from c.key_version or (p->>'previous') is not distinct from c.key_version
    then return '{"status":"changed"}'::jsonb; end if;
  if p_action='list' then
    return jsonb_build_object('status','ready','items',coalesce((select jsonb_agg(to_jsonb(x) order by x."noteId") from (
      select w.note_id "noteId",w.owner_uid owner,w.epoch,w.generation,w.revision,w.key_id "keyId",
        w.envelope_digest "envelopeDigest",w.wrapped_key "wrappedKey",b.deployment_id deployment
      from jnotes_private.hosted_note_head w join public.public_bootstrap b on b.singleton
      join public.records r on r.owner_uid=w.owner_uid and r.id=w.note_id and r.revision=w.revision and not r.deleted
      where w.owner_uid=a.owner_uid and w.epoch=a.epoch and w.key_version=p->>'previous'
        and (after_id is null or w.note_id>after_id) order by w.note_id limit 25
    ) x),'[]'::jsonb));
  end if;
  select * into h from jnotes_private.hosted_note_head where owner_uid=a.owner_uid and note_id=target and epoch=a.epoch;
  if p_action is distinct from 'commit' or h.note_id is null or h.epoch is distinct from (p->>'epoch')::uuid
      or h.generation is distinct from (p->>'generation')::uuid or h.revision is distinct from (p->>'revision')::bigint
      or h.envelope_digest is distinct from p->>'envelopeDigest' or h.key_version is distinct from p->>'previous'
    then return '{"status":"changed"}'::jsonb; end if;
  update jnotes_private.hosted_note_head set key_version=c.key_version,wrapped_key=p->>'wrappedKey'
    where owner_uid=a.owner_uid and note_id=target;
  insert into jnotes_private.hosted_note_audit(actor,operation,record_id,revision,key_version)
    values('operator','rotate',target,h.revision,c.key_version);
  return '{"status":"rotated"}'::jsonb;
end $$;

create function jnotes_private.hosted_note_maintain() returns void
language plpgsql security definer set search_path='' as $$
begin
  delete from jnotes_private.hosted_note_audit where ctid in (select ctid from jnotes_private.hosted_note_audit
    where created_at<clock_timestamp()-interval '30 days' order by created_at limit 5000);
  delete from jnotes_private.hosted_note_receipt where ctid in (
    select z.ctid from jnotes_private.hosted_note_receipt z join jnotes_private.chatgpt_note_approval q on q.id=z.approval_id
      where greatest(z.created_at,coalesce(q.decided_at,z.created_at))<clock_timestamp()-interval '14 days'
        and (q.state<>'approved' or q.expires_at<=clock_timestamp()) limit 5000
  );
end $$;

revoke all on function jnotes_private.hosted_note_audit_event(),jnotes_private.hosted_note_rotate(text,jsonb),
  jnotes_private.hosted_note_maintain() from public,anon,authenticated,service_role,jnotes_hosted_editor,jnotes_hosted_rotator;
grant execute on function jnotes_private.hosted_note_rotate(text,jsonb) to jnotes_hosted_rotator;
