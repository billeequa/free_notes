-- The primary vault stays client-encrypted. This is a separate, explicitly
-- authorized projection of active Personal To-Do titles and flags.
create table jnotes_private.chatgpt_todo (
  owner_uid uuid primary key references jnotes_private.owner_account(owner_uid) on delete cascade,
  grant_id uuid not null,
  expires_at timestamptz not null,
  epoch uuid not null,
  cursor bigint not null check (cursor >= 0),
  snapshot jsonb not null,
  published_at timestamptz not null default now(),
  code_hash text,
  code_challenge text,
  code_expires_at timestamptz,
  access_hash text,
  access_expires_at timestamptz,
  refresh_hash text
);
alter table jnotes_private.chatgpt_todo enable row level security;
revoke all on jnotes_private.chatgpt_todo from public, anon, authenticated, service_role;

-- This also serves as the Edge Function's owner identity check. It requires
-- the project's existing confirmed, current owner session.
create function public.chatgpt_todo_status() returns jsonb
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
    'cursor', g.cursor, 'highWater', a.high_water);
end;
$$;
revoke all on function public.chatgpt_todo_status() from public, anon, authenticated, service_role;
grant execute on function public.chatgpt_todo_status() to authenticated;

-- All token changes, revocations, and projection updates serialize against
-- the same row as Personal sync writes. Only the Edge Function may call this.
create function public.chatgpt_todo_operation(p_action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  a jnotes_private.owner_account;
  g jnotes_private.chatgpt_todo;
begin
  if p_action = 'read' then
    return (
      select case when t.cursor <> o.high_water then '{"stale": true}'::jsonb
        else jsonb_build_object('grant', t.grant_id, 'epoch', t.epoch, 'cursor', t.cursor,
          'snapshot', t.snapshot, 'publishedAt', t.published_at) end
      from jnotes_private.chatgpt_todo t
      join jnotes_private.owner_account o using (owner_uid)
      where t.epoch = o.epoch and t.cursor <= o.high_water and t.expires_at > now()
        and t.access_expires_at > now() and t.access_hash = p->>'accessHash'
    );
  end if;
  select * into a from jnotes_private.owner_account where singleton for update;
  if not found then return null; end if;
  if p_action in ('approve', 'replace', 'revoke') and
     (p->>'owner')::uuid is distinct from a.owner_uid then return null; end if;
  if p_action = 'revoke' then
    delete from jnotes_private.chatgpt_todo where owner_uid = a.owner_uid;
    return 'true'::jsonb;
  end if;

  if p_action in ('approve', 'replace') and
     ((p->>'epoch')::uuid is distinct from a.epoch or (p->>'cursor')::bigint is distinct from a.high_water) then
    return null;
  end if;

  if p_action = 'approve' then
    insert into jnotes_private.chatgpt_todo
      (owner_uid, grant_id, expires_at, epoch, cursor, snapshot, code_hash, code_challenge, code_expires_at)
    values (a.owner_uid, (p->>'grant')::uuid, now() + interval '90 days', a.epoch, a.high_water,
      p->'snapshot', p->>'codeHash', p->>'challenge', now() + interval '5 minutes')
    on conflict (owner_uid) do update set grant_id = excluded.grant_id, epoch = excluded.epoch,
      cursor = excluded.cursor, snapshot = excluded.snapshot, published_at = now(), expires_at = excluded.expires_at,
      code_hash = excluded.code_hash, code_challenge = excluded.code_challenge, code_expires_at = excluded.code_expires_at,
      access_hash = null, access_expires_at = null, refresh_hash = null;
    return 'true'::jsonb;
  end if;

  select * into g from jnotes_private.chatgpt_todo where owner_uid = a.owner_uid
    and epoch = a.epoch and cursor <= a.high_water and expires_at > now();
  if not found then return null; end if;

  if p_action = 'replace' and g.grant_id = (p->>'grant')::uuid and g.access_hash is not null then
    if g.cursor < a.high_water then
      update jnotes_private.chatgpt_todo set cursor = a.high_water, snapshot = p->'snapshot', published_at = now()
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
      floor(extract(epoch from least(now() + interval '1 hour', g.expires_at)-now()))::integer);
  end if;

  return null;
end;
$$;
revoke all on function public.chatgpt_todo_operation(text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.chatgpt_todo_operation(text,jsonb) to service_role;
