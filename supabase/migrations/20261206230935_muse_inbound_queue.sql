-- Inbound triage storage and scoped backend RPCs.
-- Empty, inactive until explicit enrollment and approved rollout.

-- Source: specs/muse-inbound-postgres/queue-candidate.sql
-- Disposable local PostgreSQL candidate, not an applied migration or a public RPC.
-- Account registration, verified provider identity, lease issuance and authorized
-- operator projection must be implemented separately before runtime integration.
create schema muse_inbound;
revoke all on schema muse_inbound from public, anon, authenticated, service_role;

create table muse_inbound.accounts (
  id uuid primary key,
  artist_id uuid not null,
  channel text not null check (channel in ('gmail','whatsapp','instagram')),
  provider_account_key text not null check (length(provider_account_key) between 1 and 255),
  unique (artist_id, channel, provider_account_key)
);
create table muse_inbound.bindings (
  id uuid primary key,
  account_id uuid not null references muse_inbound.accounts(id),
  active boolean not null default false,
  cursor text not null check (cursor ~ '^[1-9][0-9]{0,39}$'),
  page text not null default '' check (length(page) <= 4096),
  revision bigint not null default 0 check (revision >= 0),
  lease_epoch bigint not null check (lease_epoch > 0),
  lease_until timestamptz not null,
  unique (id, account_id)
);
create unique index one_active_binding on muse_inbound.bindings(account_id) where active;
create table muse_inbound.messages (
  account_id uuid not null references muse_inbound.accounts(id),
  message_id text not null check (message_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  thread_id text not null check (thread_id ~ '^[A-Za-z0-9_-]{4,255}$'),
  state text not null default 'pending_review' check (state = 'pending_review'),
  primary key (account_id, message_id)
);
create table muse_inbound.observations (
  binding_id uuid not null,
  account_id uuid not null,
  message_id text not null,
  primary key (binding_id, message_id),
  foreign key (binding_id, account_id) references muse_inbound.bindings(id, account_id),
  foreign key (account_id, message_id) references muse_inbound.messages(account_id, message_id)
);
alter table muse_inbound.accounts enable row level security;
alter table muse_inbound.bindings enable row level security;
alter table muse_inbound.messages enable row level security;
alter table muse_inbound.observations enable row level security;
revoke all on all tables in schema muse_inbound from public, anon, authenticated, service_role;

-- Invoker only; no grant to browser, service_role or Muse in this candidate.
-- The binding argument is an internal trusted server reference, not agent input.
create function muse_inbound.commit_gmail_page(
  p_binding uuid, p_revision bigint, p_epoch bigint, p_cursor text, p_page text,
  p_next_cursor text, p_next_page text, p_refs jsonb
) returns void language plpgsql security invoker
set search_path = pg_catalog
as $$
declare
  v_account uuid;
  v_binding muse_inbound.bindings%rowtype;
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
    from muse_inbound.accounts a
    join muse_inbound.bindings b on b.account_id=a.id
    where b.id=p_binding and a.channel='gmail' for update of a;
  if not found then raise exception using errcode='P0001', message='unknown_scope'; end if;
  select * into v_binding from muse_inbound.bindings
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
    insert into muse_inbound.messages(account_id,message_id,thread_id)
      values (v_account,v_message,v_thread) on conflict do nothing;
    select thread_id into v_existing from muse_inbound.messages
      where account_id=v_account and message_id=v_message;
    if not found or v_existing <> v_thread then
      raise exception using errcode='P0001', message='thread_conflict';
    end if;
    insert into muse_inbound.observations(binding_id,account_id,message_id)
      values(p_binding,v_account,v_message) on conflict do nothing;
  end loop;
  update muse_inbound.bindings set cursor=p_next_cursor,page=p_next_page,revision=revision+1
    where id=p_binding and active and revision=p_revision and lease_epoch=p_epoch
      and lease_until > clock_timestamp();
  if not found then raise exception using errcode='P0001', message='lease_expired'; end if;
end;
$$;
revoke all on function muse_inbound.commit_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)
  from public, anon, authenticated, service_role;

-- Source: specs/muse-inbound-postgres/meta-capture.sql
-- Offline candidate only. Install after queue-candidate.sql in rollback-only CI.
-- The existing, committed CRM row is the durable identity, not a mutable route.
-- Account provenance is intentionally unresolved until a trusted event-time
-- binding can be proved. Never send these references to Muse.
create table muse_inbound.meta_refs (
  source_message_id uuid primary key,
  artist_id uuid not null,
  channel text not null check (channel in ('whatsapp','instagram')),
  state text not null default 'pending_review' check (state='pending_review'),
  account_provenance text not null default 'unverified' check (account_provenance='unverified')
);
alter table muse_inbound.meta_refs enable row level security;
revoke all on muse_inbound.meta_refs from public, anon, authenticated, service_role;

-- Internal scoped entry point, not a service/browser RPC. No high-water
-- cursor: a later committed row with older created_at remains discoverable.
-- The fixture scans existing stored rows; runtime needs explicit baseline,
-- retention and bounded reconciliation/anti-join performance evidence.
create function muse_inbound.capture_meta_refs(p_artist uuid, p_limit integer)
returns integer language plpgsql security invoker
set search_path = pg_catalog
as $$
declare captured integer;
begin
  if p_artist is null or p_limit is null or p_limit not between 1 and 50 then
    raise exception using errcode='22023', message='invalid_capture_scope';
  end if;
  insert into muse_inbound.meta_refs(source_message_id,artist_id,channel)
    select m.id,m.artist_id,m.channel::text
    from public.communication_messages m
    where m.artist_id=p_artist and m.channel::text in ('whatsapp','instagram')
      and m.direction::text='inbound' and m.origin::text='contact'
      and m.status::text='received'
      and not exists(select 1 from muse_inbound.meta_refs r
                     where r.source_message_id=m.id)
    order by m.created_at,m.id
    limit p_limit
    on conflict(source_message_id) do nothing;
  get diagnostics captured = row_count;
  return captured;
end;
$$;
revoke all on function muse_inbound.capture_meta_refs(uuid,integer)
  from public, anon, authenticated, service_role;

-- Source: specs/muse-inbound-postgres/gmail-lease-candidate.sql
-- Isolated PostgreSQL candidate. No grants to any runtime role.
-- The caller must resolve the canonical account from verified provider identity.
alter table muse_inbound.bindings
  add column gap boolean not null default false;

create function muse_inbound.claim_gmail_page(p_artist uuid,p_account uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog
as $$
declare
  v_account uuid;
  b muse_inbound.bindings%rowtype;
begin
  select id into v_account from muse_inbound.accounts
    where id=p_account and artist_id=p_artist and channel='gmail' for update;
  if not found then return jsonb_build_object('state','scope_denied'); end if;
  select * into b from muse_inbound.bindings
    where account_id=v_account and active for update;
  if not found or b.gap then
    return jsonb_build_object('state','reconciliation_required');
  end if;
  if b.lease_until > clock_timestamp() then
    return jsonb_build_object('state','idle');
  end if;
  update muse_inbound.bindings
    set lease_epoch=lease_epoch+1,lease_until=clock_timestamp()+interval '60 seconds'
    where id=b.id returning * into b;
  return jsonb_build_object('state','claimed','binding_id',b.id,
    'revision',b.revision::text,'lease_epoch',b.lease_epoch::text,
    'lease_until',b.lease_until,'checkpoint',jsonb_build_object('start',b.cursor,'page',nullif(b.page,'')));
end;
$$;

create function muse_inbound.finish_gmail_page(
  p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,
  p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
begin
  -- Existing commit function locks the canonical account and binding.
  perform muse_inbound.commit_gmail_page(p_binding,p_revision,p_epoch,
    p_cursor,coalesce(p_page,''),p_next_cursor,coalesce(p_next_page,''),p_refs);
  update muse_inbound.bindings set lease_until=clock_timestamp()
    where id=p_binding and revision=p_revision+1 and lease_epoch=p_epoch;
  if not found then raise exception 'release_failed'; end if;
  return 'committed';
end;
$$;

create function muse_inbound.record_gmail_gap(
  p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security invoker set search_path=pg_catalog
as $$
declare v_account uuid;
begin
  select a.id into v_account from muse_inbound.accounts a
    join muse_inbound.bindings b on b.account_id=a.id
    where b.id=p_binding and a.channel='gmail' for update of a;
  if not found then raise exception 'unknown_scope'; end if;
  update muse_inbound.bindings
    set gap=true,lease_until=clock_timestamp(),revision=revision+1
    where id=p_binding and account_id=v_account and active and not gap
      and revision=p_revision and lease_epoch=p_epoch and cursor=p_cursor
      and page=coalesce(p_page,'') and lease_until>clock_timestamp();
  if not found then raise exception 'stale_binding'; end if;
  return 'recorded';
end;
$$;
revoke all on function muse_inbound.claim_gmail_page(uuid,uuid),
  muse_inbound.finish_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound.record_gmail_gap(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;

-- Source: specs/muse-inbound-postgres/gmail-rpc-candidate.sql
-- Local authorization candidate; not a deployed migration.
-- Enrollment is explicit, never inferred from a mailbox name or initialized
-- at the latest history ID. The registry must be populated by a separate
-- verified account enrollment/reconciliation workflow before activation.
create table muse_inbound.gmail_routes (
  binding_id uuid primary key references muse_inbound.bindings(id),
  integration_id uuid not null references public.artist_integrations(id),
  mailbox_email text not null check (mailbox_email=lower(btrim(mailbox_email)) and length(mailbox_email) between 3 and 254)
);
alter table muse_inbound.gmail_routes enable row level security;
revoke all on muse_inbound.gmail_routes from public,anon,authenticated,service_role;

-- Internal function, no direct execute grants. Lock the integration before
-- the canonical account, consistently with claim/commit/gap. Enrollment and
-- rotation must use this same order.
create function muse_inbound.verified_gmail_route(p_binding uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog
as $$
declare v_account uuid;
begin
  select a.id into v_account
    from muse_inbound.gmail_routes r
    join muse_inbound.bindings b on b.id=r.binding_id
    join muse_inbound.accounts a on a.id=b.account_id
    join public.artist_integrations i on i.id=r.integration_id and i.artist_id=a.artist_id
    join crm_private.artist_state s on s.artist_id=a.artist_id and s.is_active
    where r.binding_id=p_binding and b.active and a.channel='gmail'
      and i.integration_type='email'::public.artist_integration_type
      and i.provider='google' and i.is_enabled
      and lower(btrim(i.external_account_label))=r.mailbox_email
    for update of i;
  if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
  return v_account;
end;
$$;
revoke all on function muse_inbound.verified_gmail_route(uuid) from public,anon,authenticated,service_role;

-- The only privileged functions reside in the unexposed candidate schema.
-- Public wrappers below are invokers. The service role has no table grants.
create function muse_inbound.claim_route(p_artist uuid,p_integration_key text,p_mailbox_email text)
returns jsonb language plpgsql security definer set search_path=pg_catalog
as $$
declare v_integration uuid; v_binding uuid; v_account uuid; answer jsonb;
begin
  if not coalesce(crm_private.is_service_backend(),false) then
    raise exception using errcode='42501',message='backend_only';
  end if;
  select i.id into v_integration from public.artist_integrations i
    join crm_private.artist_state s on s.artist_id=i.artist_id and s.is_active
    where i.artist_id=p_artist and i.integration_key=p_integration_key
      and i.integration_type='email'::public.artist_integration_type
      and i.provider='google' and i.is_enabled
      and lower(btrim(i.external_account_label))=p_mailbox_email
    for update of i;
  if not found then raise exception using errcode='42501',message='gmail_route_unverified'; end if;
  select r.binding_id into v_binding from muse_inbound.gmail_routes r
    join muse_inbound.bindings b on b.id=r.binding_id and b.active
    join muse_inbound.accounts a on a.id=b.account_id and a.artist_id=p_artist and a.channel='gmail'
    where r.integration_id=v_integration and r.mailbox_email=p_mailbox_email;
  if not found then return jsonb_build_object('state','reconciliation_required'); end if;
  -- Fail closed if a misconfigured integration has more than one active route.
  if (select count(*) from muse_inbound.gmail_routes r
        join muse_inbound.bindings b on b.id=r.binding_id and b.active
        where r.integration_id=v_integration) <> 1 then
    raise exception using errcode='42501',message='gmail_route_ambiguous';
  end if;
  v_account:=muse_inbound.verified_gmail_route(v_binding);
  answer:=muse_inbound.claim_gmail_page(p_artist,v_account);
  if answer->>'state'='claimed' then
    if answer->>'binding_id'<>v_binding::text then raise exception using errcode='42501',message='gmail_route_changed'; end if;
    answer:=answer||jsonb_build_object('artist_id',p_artist,'integration_key',p_integration_key,'mailbox_email',p_mailbox_email);
  end if;
  return answer;
end;
$$;

create function muse_inbound.finish_route(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language plpgsql security definer set search_path=pg_catalog
as $$
begin
  if not coalesce(crm_private.is_service_backend(),false) then raise exception using errcode='42501',message='backend_only'; end if;
  perform muse_inbound.verified_gmail_route(p_binding);
  return muse_inbound.finish_gmail_page(p_binding,p_revision,p_epoch,p_cursor,p_page,p_next_cursor,p_next_page,p_refs);
end;
$$;
create function muse_inbound.gap_route(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language plpgsql security definer set search_path=pg_catalog
as $$
begin
  if not coalesce(crm_private.is_service_backend(),false) then raise exception using errcode='42501',message='backend_only'; end if;
  perform muse_inbound.verified_gmail_route(p_binding);
  return muse_inbound.record_gmail_gap(p_binding,p_revision,p_epoch,p_cursor,p_page);
end;
$$;

revoke all on function muse_inbound.claim_route(uuid,text,text),
  muse_inbound.finish_route(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound.gap_route(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;
grant usage on schema muse_inbound to service_role;
grant execute on function muse_inbound.claim_route(uuid,text,text),
  muse_inbound.finish_route(uuid,bigint,bigint,text,text,text,text,jsonb),
  muse_inbound.gap_route(uuid,bigint,bigint,text,text) to service_role;

create function public.service_claim_muse_gmail_page(p_artist uuid,p_integration_key text,p_mailbox_email text)
returns jsonb language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound.claim_route(p_artist,p_integration_key,p_mailbox_email) $$;
create function public.service_finish_muse_gmail_page(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text,p_next_cursor text,p_next_page text,p_refs jsonb)
returns text language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound.finish_route(p_binding,p_revision,p_epoch,p_cursor,p_page,p_next_cursor,p_next_page,p_refs) $$;
create function public.service_record_muse_gmail_gap(p_binding uuid,p_revision bigint,p_epoch bigint,p_cursor text,p_page text)
returns text language sql security invoker set search_path=pg_catalog
as $$ select muse_inbound.gap_route(p_binding,p_revision,p_epoch,p_cursor,p_page) $$;
revoke all on function public.service_claim_muse_gmail_page(uuid,text,text),
  public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.service_claim_muse_gmail_page(uuid,text,text),
  public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb),
  public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)
  to service_role;
