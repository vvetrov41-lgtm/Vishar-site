-- Disposable local PostgreSQL candidate, not an applied migration or a public RPC.
-- Account registration, verified provider identity, lease issuance and authorized
-- operator projection must be implemented separately before runtime integration.
create schema muse_inbound_candidate;
revoke all on schema muse_inbound_candidate from public, anon, authenticated, service_role;

create table muse_inbound_candidate.accounts (
  id uuid primary key,
  artist_id uuid not null,
  channel text not null check (channel in ('gmail','whatsapp','instagram')),
  provider_account_key text not null check (length(provider_account_key) between 1 and 255),
  unique (artist_id, channel, provider_account_key)
);
create table muse_inbound_candidate.bindings (
  id uuid primary key,
  account_id uuid not null references muse_inbound_candidate.accounts(id),
  active boolean not null default false,
  cursor text not null check (cursor ~ '^[1-9][0-9]{0,39}$'),
  page text not null default '' check (length(page) <= 4096),
  revision bigint not null default 0 check (revision >= 0),
  lease_epoch bigint not null check (lease_epoch > 0),
  lease_until timestamptz not null,
  unique (id, account_id)
);
create unique index one_active_binding on muse_inbound_candidate.bindings(account_id) where active;
create table muse_inbound_candidate.messages (
  account_id uuid not null references muse_inbound_candidate.accounts(id),
  message_id text not null check (message_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  thread_id text not null check (thread_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  state text not null default 'pending_review' check (state = 'pending_review'),
  primary key (account_id, message_id)
);
create table muse_inbound_candidate.observations (
  binding_id uuid not null,
  account_id uuid not null,
  message_id text not null,
  primary key (binding_id, message_id),
  foreign key (binding_id, account_id) references muse_inbound_candidate.bindings(id, account_id),
  foreign key (account_id, message_id) references muse_inbound_candidate.messages(account_id, message_id)
);
alter table muse_inbound_candidate.accounts enable row level security;
alter table muse_inbound_candidate.bindings enable row level security;
alter table muse_inbound_candidate.messages enable row level security;
alter table muse_inbound_candidate.observations enable row level security;
revoke all on all tables in schema muse_inbound_candidate from public, anon, authenticated, service_role;

-- Invoker only; no grant to browser, service_role or Muse in this candidate.
-- The binding argument is an internal trusted server reference, not agent input.
create function muse_inbound_candidate.commit_gmail_page(
  p_binding uuid, p_revision bigint, p_epoch bigint, p_cursor text, p_page text,
  p_next_cursor text, p_next_page text, p_refs jsonb
) returns void language plpgsql security invoker
set search_path = pg_catalog
as $$
declare
  v_account uuid;
  v_binding muse_inbound_candidate.bindings%rowtype;
  v_ref jsonb;
  v_message text;
  v_thread text;
  v_existing text;
begin
  if p_binding is null or p_revision is null or p_epoch is null
     or p_cursor is null or p_page is null or p_next_cursor is null or p_next_page is null
     or p_cursor !~ '^[1-9][0-9]{0,39}$' or p_next_cursor !~ '^[1-9][0-9]{0,39}$'
     or length(p_page) > 4096 or length(p_next_page) > 4096
     or p_page ~ '[[:space:][:cntrl:]]' or p_next_page ~ '[[:space:][:cntrl:]]'
     or p_next_cursor::numeric < p_cursor::numeric
     or (p_next_page <> '' and (p_next_cursor <> p_cursor or p_next_page = p_page))
     or p_refs is null or jsonb_typeof(p_refs) <> 'array' then
    raise exception using errcode='22023', message='invalid_page';
  end if;
  if jsonb_array_length(p_refs) > 2000 then
    raise exception using errcode='22023', message='page_too_large';
  end if;
  -- Serialize all generations of one canonical account. Runtime rotation must
  -- take the same account lock before changing active bindings or lease state.
  select a.id into v_account
    from muse_inbound_candidate.accounts a
    join muse_inbound_candidate.bindings b on b.account_id=a.id
    where b.id=p_binding and a.channel='gmail' for update of a;
  if not found then raise exception using errcode='P0001', message='unknown_scope'; end if;
  select * into v_binding from muse_inbound_candidate.bindings
    where id=p_binding and account_id=v_account for update;
  if not found or not v_binding.active or v_binding.revision <> p_revision
     or v_binding.lease_epoch <> p_epoch or v_binding.cursor <> p_cursor
     or v_binding.page <> p_page or v_binding.lease_until <= clock_timestamp() then
    raise exception using errcode='P0001', message='stale_binding';
  end if;
  for v_ref in select value from jsonb_array_elements(p_refs) loop
    if jsonb_typeof(v_ref) <> 'object' then
      raise exception using errcode='22023', message='invalid_reference';
    end if;
    if not (v_ref ? 'message_id' and v_ref ? 'thread_id')
       or (v_ref - 'message_id' - 'thread_id') <> '{}'::jsonb
       or jsonb_typeof(v_ref->'message_id') <> 'string'
       or jsonb_typeof(v_ref->'thread_id') <> 'string' then
      raise exception using errcode='22023', message='invalid_reference';
    end if;
    v_message := v_ref->>'message_id';
    v_thread := v_ref->>'thread_id';
    if v_message !~ '^[A-Za-z0-9_-]{4,255}$' or v_thread !~ '^[A-Za-z0-9_-]{4,255}$' then
      raise exception using errcode='22023', message='invalid_reference';
    end if;
    insert into muse_inbound_candidate.messages(account_id,message_id,thread_id)
      values (v_account,v_message,v_thread) on conflict do nothing;
    select thread_id into v_existing from muse_inbound_candidate.messages
      where account_id=v_account and message_id=v_message;
    if not found or v_existing <> v_thread then
      raise exception using errcode='P0001', message='thread_conflict';
    end if;
    insert into muse_inbound_candidate.observations(binding_id,account_id,message_id)
      values(p_binding,v_account,v_message) on conflict do nothing;
  end loop;
  update muse_inbound_candidate.bindings set cursor=p_next_cursor,page=p_next_page,revision=revision+1
    where id=p_binding and active and revision=p_revision and lease_epoch=p_epoch
      and lease_until > clock_timestamp();
  if not found then raise exception using errcode='P0001', message='lease_expired'; end if;
end;
$$;
revoke all on function muse_inbound_candidate.commit_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)
  from public, anon, authenticated, service_role;
