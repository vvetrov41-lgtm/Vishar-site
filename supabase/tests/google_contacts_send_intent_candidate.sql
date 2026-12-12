-- Generated from the Google Contacts send intent fixture/candidate sources.
-- Uses the complete installed schema or bootstraps a wholly absent candidate in the test transaction.
-- Run in the disposable database only.
begin;
-- The installed schema is tested in place. Before promotion, load the
-- candidate only if none of its related tables or RPCs exist.
do $contacts_test_fixture$
declare v_objects integer;
begin
  select (to_regclass('crm_private.google_contacts_oauth_generations') is not null)::integer +
    (to_regclass('crm_private.google_contacts_recovery_receipts') is not null)::integer +
    (to_regclass('crm_private.google_contacts_send_intents') is not null)::integer +
    (to_regprocedure('crm_private.google_contacts_current_integration(uuid,text,text)') is not null)::integer +
    (to_regprocedure('public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)') is not null)::integer +
    (to_regprocedure('public.read_google_contacts_oauth_binding(uuid,text,text,uuid)') is not null)::integer +
    (to_regprocedure('public.inspect_google_contacts_oauth_connection(uuid,text)') is not null)::integer +
    (to_regprocedure('public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)') is not null)::integer +
    (to_regprocedure('public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)') is not null)::integer +
    (to_regprocedure('public.claim_google_contacts_recovery_checks(integer)') is not null)::integer +
    (to_regprocedure('public.record_google_contacts_recovery_check_failure(uuid,uuid,text)') is not null)::integer +
    (to_regprocedure('crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)') is not null)::integer +
    (to_regprocedure('public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)') is not null)::integer +
    (to_regprocedure('public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +
    (to_regprocedure('public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)') is not null)::integer +
    (to_regprocedure('public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)') is not null)::integer into v_objects;
  if v_objects = 0 then
    execute $contacts_test_candidate$
-- #1594: candidate only; NOT an installed migration.
-- Caller must be the trusted OAuth Worker after same pinned account verification,
-- successful People read with refreshed credential, and metadata enablement.
-- The binding timestamp is read from the authoritative integration before proof.
-- One receipt per binding; a replay must not reopen jobs again.
-- Durable OAuth generation registry. A previous generation is never reused.
-- All methods are service-only. Registration must occur from an authorized
-- callback, after validated consent and metadata enablement; expected previous
-- generation is a CAS fence, not an authorization claim from a browser.
create table crm_private.google_contacts_oauth_generations (
  generation uuid primary key,
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  account_hash bytea not null check(octet_length(account_hash)=32),
  binding_updated_at timestamptz not null,
  registered_at timestamptz not null default clock_timestamp(),
  recovery_not_before timestamptz,
  recovery_attempt_count integer not null default 0 check(recovery_attempt_count between 0 and 8),
  recovery_next_attempt_at timestamptz not null default (clock_timestamp()+interval '1 minute'),
  recovery_attempt_id uuid,
  recovery_error text check(recovery_error is null or recovery_error in ('temporary','authorization','binding','provider','internal','exhausted')),
  recovery_terminal boolean not null default false,
  retired_at timestamptz
);
create unique index google_contacts_one_current_generation
  on crm_private.google_contacts_oauth_generations(integration_id) where retired_at is null;
alter table crm_private.google_contacts_oauth_generations enable row level security;
revoke all on crm_private.google_contacts_oauth_generations from public,anon,authenticated,service_role;

create or replace function crm_private.google_contacts_current_integration(
  p_artist_id uuid,p_integration_key text,p_account_label text
) returns public.artist_integrations
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_i public.artist_integrations%rowtype;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts binding is backend-only' using errcode='42501';
  end if;
  select i.* into v_i from public.artist_integrations i join public.artists a on a.id=i.artist_id
  where a.id=p_artist_id and a.is_active
    and i.integration_type='calendar' and i.provider='google'
    and i.integration_key=p_integration_key and i.integration_key='google_calendar_'||a.slug
  for update of i;
  if not found or v_i.is_enabled is distinct from true
    or nullif(btrim(p_account_label),'') is null
    or lower(btrim(v_i.external_account_label)) is distinct from lower(btrim(p_account_label))
    or not crm_private.google_contacts_sync_enabled(p_artist_id) then
    raise exception 'Google Contacts binding invalid' using errcode='55000';
  end if;
  return v_i;
end;
$$;
revoke all on function crm_private.google_contacts_current_integration(uuid,text,text)
  from public,anon,authenticated,service_role;

create or replace function public.register_google_contacts_oauth_generation(
  p_artist_id uuid,p_integration_key text,p_account_label text,
  p_binding_updated_at timestamptz,p_expected_previous_generation uuid,p_generation uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_i public.artist_integrations%rowtype;
  v_current crm_private.google_contacts_oauth_generations%rowtype;
  v_hash bytea;
begin
  v_i:=crm_private.google_contacts_current_integration(p_artist_id,p_integration_key,p_account_label);
  if p_generation is null or p_binding_updated_at is null
    or not isfinite(p_binding_updated_at) or p_binding_updated_at is distinct from v_i.updated_at then
    raise exception 'Google Contacts generation binding changed' using errcode='55000';
  end if;
  v_hash:=sha256(convert_to(lower(btrim(v_i.external_account_label)),'UTF8'));
  select g.* into v_current from crm_private.google_contacts_oauth_generations g
    where g.integration_id=v_i.id and g.retired_at is null for update;
  if v_current.generation is not null and v_current.account_hash is distinct from v_hash then
    raise exception 'Google Contacts generation account changed' using errcode='55000';
  end if;
  -- A retry of the identical already-committed registration is harmless.
  if v_current.generation=p_generation and v_current.binding_updated_at=p_binding_updated_at then
    return jsonb_build_object('generation',p_generation,'changed',false);
  end if;
  if v_current.generation is distinct from p_expected_previous_generation
    or exists(select 1 from crm_private.google_contacts_oauth_generations where generation=p_generation) then
    raise exception 'Google Contacts generation CAS rejected' using errcode='55000';
  end if;
  update crm_private.google_contacts_oauth_generations set retired_at=clock_timestamp()
    where integration_id=v_i.id and retired_at is null;
  insert into crm_private.google_contacts_oauth_generations(generation,integration_id,account_hash,binding_updated_at)
    values(p_generation,v_i.id,v_hash,p_binding_updated_at);
  return jsonb_build_object('generation',p_generation,'changed',true);
end;
$$;
revoke all on function public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid) to service_role;

create or replace function public.read_google_contacts_oauth_binding(
  p_artist_id uuid,p_integration_key text,p_account_label text,p_generation uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_i public.artist_integrations%rowtype;
begin
  v_i:=crm_private.google_contacts_current_integration(p_artist_id,p_integration_key,p_account_label);
  if not exists(select 1 from crm_private.google_contacts_oauth_generations g
    where g.integration_id=v_i.id and g.generation=p_generation and g.retired_at is null
      and g.binding_updated_at=v_i.updated_at
      and g.account_hash=sha256(convert_to(lower(btrim(v_i.external_account_label)),'UTF8'))) then
    raise exception 'Google Contacts generation binding changed' using errcode='55000';
  end if;
  return jsonb_build_object('artistId',p_artist_id,'integrationKey',p_integration_key,
    'accountEmail',lower(btrim(v_i.external_account_label)),'generation',p_generation,
    'bindingUpdatedAt',v_i.updated_at,'observedAt',clock_timestamp(),'enabled',true);
end;
$$;
revoke all on function public.read_google_contacts_oauth_binding(uuid,text,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.read_google_contacts_oauth_binding(uuid,text,text,uuid) to service_role;

-- Capture the exact pre-consent integration state (including unbound state).
-- The callback must not infer an earlier account from a job or a token alone.
create or replace function public.inspect_google_contacts_oauth_connection(
  p_artist_id uuid,p_integration_key text
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_slug text; v_i public.artist_integrations%rowtype; v_generation uuid;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts connection is backend-only' using errcode='42501';
  end if;
  select a.slug into v_slug from public.artists a where a.id=p_artist_id and a.is_active for update;
  if not found or p_integration_key is distinct from ('google_calendar_'||v_slug) then
    raise exception 'Google Contacts connection route invalid' using errcode='55000';
  end if;
  select i.* into v_i from public.artist_integrations i
    where i.artist_id=p_artist_id and i.integration_type='calendar'
      and i.provider='google' and i.integration_key=p_integration_key for update;
  select g.generation into v_generation from crm_private.google_contacts_oauth_generations g
    where g.integration_id=v_i.id and g.retired_at is null;
  return jsonb_build_object('artistId',p_artist_id,'integrationKey',p_integration_key,
    'integrationId',v_i.id,'accountEmail',v_i.external_account_label,
    'bindingUpdatedAt',v_i.updated_at,'generation',v_generation);
end;
$$;
revoke all on function public.inspect_google_contacts_oauth_connection(uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.inspect_google_contacts_oauth_connection(uuid,text) to service_role;

-- Atomic metadata + generation commit. Serialize callbacks on the artist row,
-- verify the complete previous snapshot, and reuse existing metadata routines.
-- Only the previous same-account binding timestamp authorizes legacy backlog
-- recovery; first connection or changed/unpinned account cannot reopen it.
create or replace function public.connect_google_contacts_oauth_generation(
  p_artist_id uuid,p_integration_key text,p_account_label text,
  p_expected_integration_id uuid,p_expected_binding_updated_at timestamptz,
  p_expected_previous_generation uuid,p_generation uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_before jsonb; v_after public.artist_integrations%rowtype;
  v_floor timestamptz;
begin
  v_before:=public.inspect_google_contacts_oauth_connection(p_artist_id,p_integration_key);
  if p_generation is null
    or (v_before->>'integrationId')::uuid is distinct from p_expected_integration_id
    or (v_before->>'bindingUpdatedAt')::timestamptz is distinct from p_expected_binding_updated_at
    or (v_before->>'generation')::uuid is distinct from p_expected_previous_generation then
    raise exception 'Google Contacts connection CAS rejected' using errcode='55000';
  end if;
  if nullif(btrim(p_account_label),'') is null then
    raise exception 'Google Contacts connection account invalid' using errcode='22023';
  end if;
  if lower(btrim(v_before->>'accountEmail'))=lower(btrim(p_account_label)) then
    v_floor:=p_expected_binding_updated_at;
  elsif nullif(btrim(v_before->>'accountEmail'),'') is not null then
    raise exception 'Google Contacts connection account changed' using errcode='55000';
  end if;
  perform public.set_calendar_connection_metadata(p_artist_id,p_integration_key,p_account_label,true);
  perform public.set_google_contacts_sync(p_artist_id,p_integration_key,true);
  v_after:=crm_private.google_contacts_current_integration(p_artist_id,p_integration_key,p_account_label);
  perform public.register_google_contacts_oauth_generation(p_artist_id,p_integration_key,p_account_label,
    v_after.updated_at,p_expected_previous_generation,p_generation);
  update crm_private.google_contacts_oauth_generations
    set recovery_not_before=v_floor where generation=p_generation and retired_at is null;
  return public.read_google_contacts_oauth_binding(p_artist_id,p_integration_key,p_account_label,p_generation);
end;
$$;
revoke all on function public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid) to service_role;

create table if not exists crm_private.google_contacts_recovery_receipts (
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  generation uuid not null references crm_private.google_contacts_oauth_generations(generation) on delete cascade,
  binding_updated_at timestamptz not null,
  verified_at timestamptz not null,
  primary key (integration_id, generation)
);
alter table crm_private.google_contacts_recovery_receipts enable row level security;
revoke all on crm_private.google_contacts_recovery_receipts from public, anon, authenticated, service_role;

create or replace function public.recover_google_contacts_after_oauth(
  p_artist_id uuid,
  p_integration_key text,
  p_account_label text,
  p_generation uuid,
  p_binding_updated_at timestamptz,
  p_verified_at timestamptz
) returns integer
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_integration public.artist_integrations%rowtype;
  v_now timestamptz := clock_timestamp();
  v_slug text;
  v_job record;
  v_recovered integer := 0;
  v_recovery_floor timestamptz;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts recovery is backend-only' using errcode = '42501';
  end if;
  if p_generation is null or p_binding_updated_at is null or p_verified_at is null
     or not isfinite(p_binding_updated_at) or not isfinite(p_verified_at)
     or p_verified_at < p_binding_updated_at
     or p_verified_at > v_now
     or p_verified_at < v_now - interval '5 minutes'
     or nullif(btrim(p_account_label), '') is null then
    raise exception 'Google Contacts recovery proof is invalid or stale' using errcode = '22023';
  end if;
  select a.slug into v_slug from public.artists a where a.id = p_artist_id and a.is_active;
  if v_slug is null or p_integration_key is distinct from ('google_calendar_' || v_slug) then
    raise exception 'Google Contacts recovery route invalid' using errcode = '22023';
  end if;
  select i.* into v_integration from public.artist_integrations i
  where i.artist_id = p_artist_id and i.integration_type = 'calendar'
    and i.provider = 'google' and i.integration_key = p_integration_key
  for update;
  if not found or v_integration.is_enabled is distinct from true
     or v_integration.updated_at is distinct from p_binding_updated_at
     or lower(btrim(v_integration.external_account_label)) is distinct from lower(btrim(p_account_label))
     or not crm_private.google_contacts_sync_enabled(p_artist_id) then
    raise exception 'Google Contacts recovery binding changed or disabled' using errcode = '55000';
  end if;
  -- The authoritative generation must match in the same transaction as replay
  -- protection and requeue. A stale adapter proof cannot revive a retired grant.
  perform public.read_google_contacts_oauth_binding(p_artist_id,p_integration_key,p_account_label,p_generation);
  insert into crm_private.google_contacts_recovery_receipts
    (integration_id, generation, binding_updated_at, verified_at)
  values (v_integration.id, p_generation, p_binding_updated_at, p_verified_at)
  on conflict do nothing;
  if not found then return 0; end if;
  -- A recent positive proof for this current binding is authoritative, even
  -- when its final scheduled attempt was already marked exhausted.
  update crm_private.google_contacts_oauth_generations
    set recovery_attempt_id=null,recovery_error=null,recovery_terminal=false
    where generation=p_generation;
  select g.recovery_not_before into v_recovery_floor
    from crm_private.google_contacts_oauth_generations g where g.generation=p_generation;
  if v_recovery_floor is null then return 0; end if;

  -- Preserve row identity and dedupe key. The existing Worker must still search
  -- exact phone before create. Never revive permanent provider rejection or a
  -- live lease. Retain the old error until successful provider disposition.
  for v_job in
    select o.id, o.client_id, o.attempt_count
    from public.integration_outbox o
    where o.artist_id = p_artist_id
      and o.kind = 'google_contact_create'
      and o.status = 'dead'
      and o.last_error_code = 'calendar_oauth_expired'
      and o.updated_at < p_binding_updated_at
      and o.created_at >= v_recovery_floor
      and o.updated_at >= v_recovery_floor
      and o.attempt_count > 0
      and o.payload ->> 'client_id' = o.client_id::text
      and o.dedupe_key = 'google_contact_create:' || p_artist_id::text || ':' || o.client_id::text
      and crm_private.google_contact_client_eligible(p_artist_id, o.client_id)
    order by o.id for update
  loop
    update public.integration_outbox
      set status = 'pending', attempt_count = 0, next_attempt_at = v_now,
          leased_by = null, leased_at = null, lease_expires_at = null
      where id = v_job.id;
    perform crm_private.log_activity('outbox.requeued', 'worker', null,
      v_job.client_id, null, null, null, null, null, null, v_job.id,
      jsonb_build_object('kind','google_contact_create','reason','verified_oauth_recovery',
        'previous_attempt_count',v_job.attempt_count,'previous_error_code','calendar_oauth_expired'));
    v_recovered := v_recovered + 1;
  end loop;
  return v_recovered;
end;
$$;
revoke all on function public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)
  to service_role;

-- Recovery retries are independent of contact-create attempts. A callback's
-- failed proof leaves no receipt, hence the scheduled worker can try again.
-- Claim increments the bounded attempt budget before external I/O; a crash
-- consumes one attempt and never leaves a permanent lease.
create or replace function public.claim_google_contacts_recovery_checks(p_limit integer default 2)
returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_now timestamptz:=clock_timestamp(); v_result jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts recovery claim is backend-only' using errcode='42501';
  end if;
  if p_limit is null or p_limit<1 or p_limit>4 then
    raise exception 'Google Contacts recovery claim limit invalid' using errcode='22023';
  end if;

  -- An interrupted final attempt has no failure acknowledgement. Once its
  -- window has elapsed, surface exhausted without scheduling another request.
  -- Bound the maintenance work and preserve the binding/receipt fences.
  with exhausted as (
    select g.generation
    from crm_private.google_contacts_oauth_generations g
    join public.artist_integrations i on i.id=g.integration_id
    join public.artists a on a.id=i.artist_id
    where g.retired_at is null and not g.recovery_terminal
      and g.recovery_attempt_count=8 and g.recovery_attempt_id is not null
      and g.recovery_next_attempt_at<=v_now
      and i.is_enabled and i.integration_type='calendar' and i.provider='google'
      and i.integration_key='google_calendar_'||a.slug and a.is_active
      and crm_private.google_contacts_sync_enabled(i.artist_id)
      and g.binding_updated_at=i.updated_at
      and g.account_hash=sha256(convert_to(lower(btrim(i.external_account_label)),'UTF8'))
      and not exists(select 1 from crm_private.google_contacts_recovery_receipts r
        where r.integration_id=i.id and r.generation=g.generation)
    order by g.recovery_next_attempt_at,g.generation limit p_limit
    for update of g skip locked
  )
  update crm_private.google_contacts_oauth_generations g
    set recovery_error='exhausted',recovery_attempt_id=null,recovery_terminal=true
    from exhausted e where g.generation=e.generation;

  with candidates as (
    select g.generation
    from crm_private.google_contacts_oauth_generations g
    join public.artist_integrations i on i.id=g.integration_id
    join public.artists a on a.id=i.artist_id
    where g.retired_at is null and not g.recovery_terminal
      and g.recovery_attempt_count<8 and g.recovery_next_attempt_at<=v_now
      and i.is_enabled and i.integration_type='calendar' and i.provider='google'
      and i.integration_key='google_calendar_'||a.slug and a.is_active
      and crm_private.google_contacts_sync_enabled(i.artist_id)
      and g.binding_updated_at=i.updated_at
      and g.account_hash=sha256(convert_to(lower(btrim(i.external_account_label)),'UTF8'))
      and not exists(select 1 from crm_private.google_contacts_recovery_receipts r
        where r.integration_id=i.id and r.generation=g.generation)
    order by g.recovery_next_attempt_at,g.generation limit p_limit
    for update of g skip locked
  ), claimed as (
    update crm_private.google_contacts_oauth_generations g
    set recovery_attempt_count=g.recovery_attempt_count+1,
      recovery_attempt_id=gen_random_uuid(),
      recovery_next_attempt_at=v_now+make_interval(secs=>least(3600,120*(1<<g.recovery_attempt_count)))
    from candidates c where c.generation=g.generation
    returning g.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'artistId',i.artist_id,'integrationKey',i.integration_key,
    'accountEmail',lower(btrim(i.external_account_label)),
    'generation',g.generation,'attemptId',g.recovery_attempt_id,
    'attemptCount',g.recovery_attempt_count)), '[]'::jsonb)
  into v_result from claimed g join public.artist_integrations i on i.id=g.integration_id;
  return v_result;
end;
$$;
revoke all on function public.claim_google_contacts_recovery_checks(integer)
  from public,anon,authenticated,service_role;
grant execute on function public.claim_google_contacts_recovery_checks(integer) to service_role;

-- A stale attempt cannot overwrite a newer attempt, a retired binding, or
-- a successful receipt. Only bounded machine categories are stored.
create or replace function public.record_google_contacts_recovery_check_failure(
  p_generation uuid,p_attempt_id uuid,p_error text
) returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_g crm_private.google_contacts_oauth_generations%rowtype;
  v_i public.artist_integrations%rowtype;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts recovery result is backend-only' using errcode='42501';
  end if;
  if p_generation is null or p_attempt_id is null or p_error is null
    or p_error not in ('temporary','authorization','binding','provider','internal') then
    raise exception 'Google Contacts recovery result invalid' using errcode='22023';
  end if;
  -- Same integration -> generation lock order as the connection/recovery RPC.
  select i.* into v_i from public.artist_integrations i
    join crm_private.google_contacts_oauth_generations g on g.integration_id=i.id
    where g.generation=p_generation for update of i;
  if not found or not v_i.is_enabled or not crm_private.google_contacts_sync_enabled(v_i.artist_id) then
    return false;
  end if;
  select g.* into v_g from crm_private.google_contacts_oauth_generations g
    where g.generation=p_generation for update;
  if not found or v_g.retired_at is not null or v_g.recovery_terminal
    or v_g.binding_updated_at is distinct from v_i.updated_at
    or v_g.account_hash is distinct from sha256(convert_to(lower(btrim(v_i.external_account_label)),'UTF8'))
    or v_g.recovery_attempt_id is distinct from p_attempt_id
    or exists(select 1 from crm_private.google_contacts_recovery_receipts r
      where r.integration_id=v_i.id and r.generation=p_generation) then
    return false;
  end if;
  update crm_private.google_contacts_oauth_generations
    set recovery_error=p_error,recovery_attempt_id=null,
      recovery_terminal=(p_error='authorization' or v_g.recovery_attempt_count>=8)
    where generation=p_generation;
  return true;
end;
$$;
revoke all on function public.record_google_contacts_recovery_check_failure(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.record_google_contacts_recovery_check_failure(uuid,uuid,text) to service_role;

-- #1594 isolated send-intent candidate. Not a deployed migration.
-- An intent survives a Worker crash, expired lease, or lost acknowledgement.
-- Hashes are private pseudonymous data, not anonymized data.
create table crm_private.google_contacts_send_intents (
  artist_id uuid not null,
  phone_hash bytea not null,
  account_hash bytea not null,
  -- Tenant integration deletion removes its intents; deleting a generation alone
  -- must not discard the durable duplicate-send fence.
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  intent_id uuid not null unique default gen_random_uuid(),
  outbox_id uuid not null,
  worker_id text not null,
  binding_updated_at timestamptz not null,
  oauth_generation uuid not null references crm_private.google_contacts_oauth_generations(generation),
  state text not null default 'reserved' check (state in ('reserved','confirmed')),
  created_at timestamptz not null default clock_timestamp(),
  primary key (artist_id, phone_hash),
  unique (account_hash, phone_hash),
  check (octet_length(phone_hash)=32 and octet_length(account_hash)=32)
);
alter table crm_private.google_contacts_send_intents enable row level security;
revoke all on crm_private.google_contacts_send_intents from public, anon, authenticated, service_role;

-- No credential or route authority comes from the Worker arguments. They are
-- expected values only; compare them with the live leased row and pinned route.
-- Lock order integration -> job -> client, matching recovery's integration/job order.
create or replace function crm_private.google_contacts_intent_context(
  p_outbox_id uuid, p_worker_id text, p_phone text,
  p_account_label text, p_generation uuid, p_binding_updated_at timestamptz
) returns table(artist_id uuid, integration_id uuid, phone_hash bytea, account_hash bytea)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist uuid;
  v_slug text;
  v_integration public.artist_integrations%rowtype;
  v_job public.integration_outbox%rowtype;
  v_phone text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts intent is backend-only' using errcode='42501';
  end if;
  if coalesce(p_worker_id,'') !~ '^[a-z][a-z0-9_-]{2,127}$'
    or coalesce(p_phone,'') !~ E'^\\+[1-9][0-9]{7,14}$'
    or nullif(btrim(p_account_label),'') is null
    or p_generation is null or p_binding_updated_at is null or not isfinite(p_binding_updated_at) then
    raise exception 'Google Contacts intent proof invalid' using errcode='22023';
  end if;
  select o.artist_id, a.slug into v_artist,v_slug
  from public.integration_outbox o join public.artists a on a.id=o.artist_id
  where o.id=p_outbox_id and o.kind='google_contact_create' and a.is_active;
  if not found then
    raise exception 'Google Contacts intent job invalid' using errcode='55000';
  end if;
  select i.* into v_integration from public.artist_integrations i
  where i.artist_id=v_artist and i.integration_type='calendar'
    and i.provider='google' and i.integration_key='google_calendar_'||v_slug
  for update;
  if not found or v_integration.is_enabled is distinct from true
    or v_integration.updated_at is distinct from p_binding_updated_at
    or lower(btrim(v_integration.external_account_label)) is distinct from lower(btrim(p_account_label))
    or not crm_private.google_contacts_sync_enabled(v_artist) then
    raise exception 'Google Contacts intent binding invalid' using errcode='55000';
  end if;
  -- Recheck generation while holding the integration lock, in the same
  -- transaction that grants or finishes a send permit.
  perform public.read_google_contacts_oauth_binding(v_artist,v_integration.integration_key,p_account_label,p_generation);
  select o.* into v_job from public.integration_outbox o
  where o.id=p_outbox_id and o.kind='google_contact_create' and o.artist_id=v_artist for update;
  if not found or v_job.status<>'leased' or v_job.leased_by is distinct from p_worker_id
    or v_job.lease_expires_at is null or v_job.lease_expires_at<=clock_timestamp()
    or v_job.payload->>'client_id' is distinct from v_job.client_id::text
    or v_job.dedupe_key is distinct from ('google_contact_create:'||v_artist::text||':'||v_job.client_id::text)
    or not crm_private.google_contact_client_eligible(v_artist,v_job.client_id) then
    raise exception 'Google Contacts intent lease invalid' using errcode='55000';
  end if;
  select c.phone_normalized into v_phone from public.clients c where c.id=v_job.client_id for share;
  if not found or v_phone is distinct from p_phone then
    raise exception 'Google Contacts intent phone changed' using errcode='55000';
  end if;
  return query select v_artist,v_integration.id,
    sha256(convert_to(v_phone,'UTF8')),
    sha256(convert_to(lower(btrim(v_integration.external_account_label)),'UTF8'));
end;
$$;
revoke all on function crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)
 from public,anon,authenticated,service_role;

-- A positive exact-phone observation may confirm an unresolved intent, even
-- after the original lease expires. Absence cannot remove the fence.
-- Reserve returns a new permit ONLY on the inserting transaction. A repeated
-- request, including one whose response was lost, never returns that permit.
create or replace function public.prepare_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_observed_existing boolean default false
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_intent uuid; v_existing crm_private.google_contacts_send_intents%rowtype;
begin
  if p_observed_existing is null then
    raise exception 'Google Contacts intent observation invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  insert into crm_private.google_contacts_send_intents
    (artist_id,phone_hash,account_hash,integration_id,outbox_id,worker_id,binding_updated_at,oauth_generation,state)
  values (v_ctx.artist_id,v_ctx.phone_hash,v_ctx.account_hash,v_ctx.integration_id,
    p_outbox_id,p_worker_id,p_binding_updated_at,p_generation,
    case when p_observed_existing then 'confirmed' else 'reserved' end)
  on conflict do nothing returning intent_id into v_intent;
  if v_intent is not null then
    if p_observed_existing then return jsonb_build_object('status','existing'); end if;
    return jsonb_build_object('status','reserved','intent_id',v_intent);
  end if;
  select i.* into v_existing from crm_private.google_contacts_send_intents i
  where i.artist_id=v_ctx.artist_id and i.phone_hash=v_ctx.phone_hash for update;
  if not found or v_existing.account_hash is distinct from v_ctx.account_hash
     or v_existing.integration_id is distinct from v_ctx.integration_id then
    return jsonb_build_object('status','binding_conflict');
  end if;
  if p_observed_existing then
    update crm_private.google_contacts_send_intents set state='confirmed'
    where intent_id=v_existing.intent_id;
    return jsonb_build_object('status','existing');
  end if;
  return jsonb_build_object('status','blocked');
end;
$$;
revoke all on function public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)
 from public,anon,authenticated,service_role;
grant execute on function public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean) to service_role;

-- Only the exact original reservation, with live lease and unchanged binding,
-- may be released after a definitive provider rejection. A timeout, ambiguous
-- response, failed acknowledgement or empty search is NEVER such a rejection.
-- The trusted adapter must classify the definitive rejection, not the browser.
create or replace function public.finish_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_intent_id uuid,p_disposition text
) returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record;
begin
  if p_disposition is null or p_disposition not in ('confirmed','definitive_rejection') then
    raise exception 'Google Contacts intent disposition invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  if p_disposition='confirmed' then
    update crm_private.google_contacts_send_intents i set state='confirmed'
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at
      and i.oauth_generation=p_generation;
  else
    delete from crm_private.google_contacts_send_intents i
    where i.intent_id=p_intent_id and i.outbox_id=p_outbox_id
      and i.worker_id=p_worker_id and i.artist_id=v_ctx.artist_id
      and i.integration_id=v_ctx.integration_id and i.account_hash=v_ctx.account_hash
      and i.phone_hash=v_ctx.phone_hash and i.binding_updated_at=p_binding_updated_at
      and i.oauth_generation=p_generation
      and i.state='reserved';
  end if;
  return found;
end;
$$;
revoke all on function public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)
 from public,anon,authenticated,service_role;
grant execute on function public.finish_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text) to service_role;

-- Positive evidence and the outbox success must commit under the same
-- generation/lease lock. Never acknowledge success through the legacy RPC
-- after releasing the fence transaction.
create or replace function public.complete_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_intent_id uuid,p_result_code text
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_result jsonb;
begin
  if p_result_code is null or p_result_code not in ('created','existing')
    or (p_result_code='created' and p_intent_id is null)
    or (p_result_code='existing' and p_intent_id is not null) then
    raise exception 'Google Contacts completion invalid' using errcode='22023';
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  if p_result_code='created' then
    if not public.finish_google_contact_send(p_outbox_id,p_worker_id,p_phone,p_account_label,
      p_generation,p_binding_updated_at,p_intent_id,'confirmed') then
      raise exception 'Google Contacts completion permit invalid' using errcode='55000';
    end if;
  else
    -- The trusted provider adapter has performed a positive exact-phone
    -- observation for this job; prepare recorded that observation.
    if not exists(select 1 from crm_private.google_contacts_send_intents i
      where i.artist_id=v_ctx.artist_id and i.integration_id=v_ctx.integration_id
        and i.account_hash=v_ctx.account_hash and i.phone_hash=v_ctx.phone_hash
        and i.state='confirmed') then
      raise exception 'Google Contacts completion observation missing' using errcode='55000';
    end if;
  end if;
  v_result:=public.record_google_contact_outbox_result(p_outbox_id,p_worker_id,true,p_result_code,null);
  if v_result->>'status' is distinct from 'succeeded' then
    raise exception 'Google Contacts completion acknowledgement invalid' using errcode='55000';
  end if;
  return v_result;
end;
$$;
revoke all on function public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text) to service_role;

-- A late error from a retired grant is not evidence that the current grant
-- failed. The same current generation and live lease checks apply to failures.
create or replace function public.fail_google_contact_send(
  p_outbox_id uuid,p_worker_id text,p_phone text,p_account_label text,
  p_generation uuid,p_binding_updated_at timestamptz,p_error_code text
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_ctx record; v_status public.outbox_status;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts failure is backend-only' using errcode='42501';
  end if;
  if coalesce(p_error_code,'') !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'Google Contacts failure code invalid' using errcode='22023';
  end if;
  -- A lost completion receipt may be followed by an error. Read-only
  -- acknowledgement of an already-succeeded job cannot change its state.
  select o.status into v_status from public.integration_outbox o
    where o.id=p_outbox_id and o.kind='google_contact_create';
  if v_status='succeeded' then
    return jsonb_build_object('status','succeeded','changed',false);
  end if;
  select * into v_ctx from crm_private.google_contacts_intent_context(
    p_outbox_id,p_worker_id,p_phone,p_account_label,p_generation,p_binding_updated_at);
  return public.record_google_contact_outbox_result(p_outbox_id,p_worker_id,false,null,p_error_code);
end;
$$;
revoke all on function public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)
  from public,anon,authenticated,service_role;
grant execute on function public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text) to service_role;

$contacts_test_candidate$;
  elsif v_objects <> 16 then
    raise exception 'Google Contacts fixture found a partial installed schema' using errcode='55000';
  end if;
end;
$contacts_test_fixture$;
select plan(32);
select ok(not has_function_privilege('authenticated','public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)','EXECUTE'),'browser cannot reserve');
select ok(not has_function_privilege('service_role','crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)','EXECUTE'),'context helper is private');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-intent@example.test','{"google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
insert into public.clients(id,full_name,phone,workspace_id)
select v.id, 'Synthetic Intent Fixture', '+447700901099', a.workspace_id
from (values ('ca629999-9999-4999-8999-999999999999'::uuid),('ca629998-9999-4999-8999-999999999999'::uuid)) v(id)
cross join public.artists a where a.id='a1111111-1111-4111-8111-111111111111';
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
select v.id,v.client_id,v.ref,v.key::uuid,repeat('c',64),false,'Synthetic Intent Fixture',v.email,
 '+447700901099','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111'
from (values
 ('e6299999-9999-4999-8999-999999999999'::uuid,'ca629999-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9699','97999999-9999-4999-8999-999999999999','intent-a@example.test'),
 ('e6299998-9999-4999-8999-999999999999'::uuid,'ca629998-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9698','97999998-9999-4999-8999-999999999999','intent-b@example.test')
) v(id,client_id,ref,key,email);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temp table intent_fixture as select o.id,o.client_id,i.updated_at as binding
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir'
 and o.client_id in ('ca629999-9999-4999-8999-999999999999','ca629998-9999-4999-8999-999999999999');
select is((select count(*)::integer from intent_fixture),2,'two eligible jobs share phone');
select is(public.register_google_contacts_oauth_generation('a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-intent@example.test',
 (select binding from intent_fixture limit 1),null,'d3333333-3333-4333-8333-333333333333')->>'changed','true','register current OAuth generation for send fence');
-- Deterministically represent two workers with independently leased jobs.
update public.integration_outbox o set status='leased',leased_by='intent-worker-a',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999');
update public.integration_outbox o set status='leased',leased_by='intent-worker-b',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999');
create temp view intent_a as select * from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999';
create temp view intent_b as select * from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999';
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent lease invalid','wrong worker cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901098','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent phone changed','stale phone cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','wrong@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent binding invalid','wrong account cannot reserve');
create temp table permit_a as select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) as receipt from intent_a;
select is((select receipt->>'status' from permit_a),'reserved','first worker obtains one permit');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','lost reservation response cannot issue permit again');
select is((select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_b),'blocked','second independently leased job cannot issue POST');
select is((select public.finish_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,(select (receipt->>'intent_id')::uuid from permit_a),'definitive_rejection') from intent_a),true,'explicit rejection releases exact live reservation');
create temp table permit_b as select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) as receipt from intent_b;
select is((select receipt->>'status' from permit_b),'reserved','second worker may reserve after definitive rejection');
update public.integration_outbox set lease_expires_at=clock_timestamp()-interval '1 second' where id=(select id from intent_b);
select throws_ok($q$select public.finish_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,(select (receipt->>'intent_id')::uuid from permit_b),'definitive_rejection') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired worker cannot release reservation');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','intent survives expiration and negative search');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,true)->>'status' from intent_a),'existing','positive search can settle ambiguous intent');
select is((select state from crm_private.google_contacts_send_intents),'confirmed','positive observation recorded durably');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','confirmed contact cannot be created again');
select is(public.register_google_contacts_oauth_generation('a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-intent@example.test',
 (select binding from intent_fixture limit 1),'d3333333-3333-4333-8333-333333333333','d4444444-4444-4444-8444-444444444444')->>'changed','true','rotate OAuth generation with same metadata timestamp');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts generation binding changed','old generation cannot reserve after rotation');
select ok(not has_function_privilege('authenticated','public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)','EXECUTE'),'browser cannot finalize send');
select throws_ok($q$select public.complete_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,null,'existing') from intent_a$q$,
 '55000','Google Contacts generation binding changed','late success after rotation cannot acknowledge');
select is((select status::text from public.integration_outbox where id=(select id from intent_a)),'leased','stale success leaves job unchanged');
select throws_ok($q$select public.complete_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,null,'existing') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired lease cannot acknowledge positive observation');
select is((select public.complete_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,null,'existing')->>'status' from intent_a),'succeeded','current lease and positive observation complete atomically');
select is((select status::text from public.integration_outbox where id=(select id from intent_a)),'succeeded','success persisted in original job');
select is((select attempt_count from public.integration_outbox where id=(select id from intent_a)),1,'success counted once');
select ok(not has_function_privilege('authenticated','public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)','EXECUTE'),'browser cannot acknowledge fenced failure');
select throws_ok($q$select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,'calendar_oauth_expired') from intent_b$q$,
 '55000','Google Contacts generation binding changed','retired grant failure cannot kill current queue');
select throws_ok($q$select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,'calendar_oauth_expired') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired lease failure cannot kill current queue');
select is((select public.fail_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,'calendar_oauth_expired')->>'status' from intent_a),'succeeded','lost success receipt is read-only');
update public.integration_outbox set lease_expires_at=clock_timestamp()+interval '2 minutes' where id=(select id from intent_b);
select is((select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,'google_contacts_create_result_unknown')->>'status' from intent_b),'failed','current failure uses existing bounded retry');
select is((select attempt_count from public.integration_outbox where id=(select id from intent_b)),1,'only valid failure consumes attempt');
select * from finish();
rollback;
