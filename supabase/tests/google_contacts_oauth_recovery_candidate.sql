-- Generated from the Google Contacts recovery fixture/candidate sources.
-- Uses the complete installed schema or bootstraps a wholly absent candidate in the test transaction.
-- Run ONLY on a disposable local database reset to the canonical schema.
-- psql -X -v ON_ERROR_STOP=1 -f specs/whatsapp-google-contact-sync/oauth-recovery-candidate-test.sql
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

$contacts_test_candidate$;
  elsif v_objects <> 16 then
    raise exception 'Google Contacts fixture found a partial installed schema' using errcode='55000';
  end if;
end;
$contacts_test_fixture$;
select plan(58);
select ok(not has_function_privilege('authenticated',
 'public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)','EXECUTE'),
 'browser cannot recover contacts');
select ok(has_function_privilege('service_role',
 'public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)','EXECUTE'),
 'backend can recover contacts');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-recovery@example.test','{"google_contacts_sync":false,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619999-9999-4999-8999-999999999999','Synthetic Recovery Fixture','+447700900999',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
values ('e6199999-9999-4999-8999-999999999999','ca619999-9999-4999-8999-999999999999','ENQ-2099-9699',
 '96999999-9999-4999-8999-999999999999',repeat('a',64),false,'Synthetic Recovery Fixture','fixture@example.test',
 '+447700900999','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::integer from public.integration_outbox
 where kind='google_contact_create' and client_id='ca619999-9999-4999-8999-999999999999'),0,'disabled integration does not enqueue');
-- Insert an older terminal row directly as a fixture while the capability is
-- disabled. All normal insert constraints/triggers remain active. This avoids
-- transaction-stable now() overwriting the simulated failure time on UPDATE.
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create',
 'google_contact_create:a1111111-1111-4111-8111-111111111111:ca619999-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619999-9999-4999-8999-999999999999"}',
 'ca619999-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',
 1,8,'calendar_oauth_expired',now()-interval '1 day',now()-interval '1 day');
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619998-9999-4999-8999-999999999999','Synthetic Negative Recovery Fixture','+447700900998',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
values ('e6199998-9999-4999-8999-999999999999','ca619998-9999-4999-8999-999999999999','ENQ-2099-9698','96999998-9999-4999-8999-999999999999',repeat('b',64),false,'Synthetic Negative Recovery Fixture',
 'negative-recovery@example.test','+447700900998','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create','google_contact_create:a1111111-1111-4111-8111-111111111111:ca619998-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619998-9999-4999-8999-999999999999"}','ca619998-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',1,8,
 'google_contacts_permission_denied',now()-interval '1 day',now()-interval '1 day');
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619997-9999-4999-8999-999999999999','Synthetic Negative Recovery Fixture','+447700900997',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create','google_contact_create:a1111111-1111-4111-8111-111111111111:ca619997-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619997-9999-4999-8999-999999999999"}','ca619997-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',1,8,
 'calendar_oauth_expired',now()-interval '1 day',now()-interval '1 day');
update public.artist_integrations
set configuration=jsonb_set(configuration,'{google_contacts_sync}','true'::jsonb)
where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_key='google_calendar_vladimir';
create temp table recovery_fixture as
select o.id as job_id, i.updated_at as binding, clock_timestamp() as verified, o.dedupe_key
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.client_id='ca619999-9999-4999-8999-999999999999'
 and o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir';
select ok(not has_function_privilege('authenticated','public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)','EXECUTE'),'browser cannot register generation');
select ok(not has_function_privilege('authenticated','public.read_google_contacts_oauth_binding(uuid,text,text,uuid)','EXECUTE'),'browser cannot read backend binding');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d1111111-1111-4111-8111-111111111111')->>'changed','true','register first generation');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d1111111-1111-4111-8111-111111111111')->>'changed','false','same registration is idempotent');
select is(public.read_google_contacts_oauth_binding(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111')->>'generation','d1111111-1111-4111-8111-111111111111','read exact current binding');
select throws_ok($q$select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d2222222-2222-4222-8222-222222222222')$q$,'55000','Google Contacts generation CAS rejected','stale CAS cannot rotate generation');
-- Synthetic historical lineage for the preexisting recovery assertions.
update crm_private.google_contacts_oauth_generations
 set recovery_not_before=now()-interval '2 days' where generation='d1111111-1111-4111-8111-111111111111';
select ok((select updated_at < (select binding from recovery_fixture)
 from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'fixture failure predates verified binding');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','wrong@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture))$q$,
 '55000','Google Contacts recovery binding changed or disabled','wrong account fails closed');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),clock_timestamp()-interval '10 minutes')$q$,
 '22023','Google Contacts recovery proof is invalid or stale','stale proof rejected');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture)),1,
 'fresh verified same-account binding restores exactly one eligible old failure');
select is((select status::text from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'pending','existing job restored');
select is((select attempt_count from public.integration_outbox where id=(select job_id from recovery_fixture)),
 0,'fresh grant starts a new bounded attempt budget');
select is((select last_error_code from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'calendar_oauth_expired','unresolved diagnostic retained until provider disposition');
select is((select dedupe_key from public.integration_outbox where id=(select job_id from recovery_fixture)),
 (select dedupe_key from recovery_fixture),'original row and dedupe key preserved');
select is((select status::text from public.integration_outbox where client_id='ca619998-9999-4999-8999-999999999999' and kind='google_contact_create'),
 'dead','permanent provider denial is not recovered');
select is((select status::text from public.integration_outbox where client_id='ca619997-9999-4999-8999-999999999999' and kind='google_contact_create'),
 'dead','ineligible client is not recovered');
-- A transaction-stable now() precedes the recovery clock_timestamp(). Set the
-- fixture due explicitly to simulate the next scheduler transaction.
update public.integration_outbox set next_attempt_at=now()
where id=(select job_id from recovery_fixture);
select is((select job_valid from public.claim_google_contact_outbox('google-contacts-recovery-test',20,120)
 where outbox_id=(select job_id from recovery_fixture)),true,'normal claim validates restored job');
select is(public.record_google_contact_outbox_result((select job_id from recovery_fixture),
 'google-contacts-recovery-test',false,null,'google_contacts_provider_unavailable')->>'status',
 'failed','real acknowledgement schedules temporary failure for retry');
select ok((select next_attempt_at > now() from public.integration_outbox
 where id=(select job_id from recovery_fixture)),'temporary failure backs off');
update public.integration_outbox set next_attempt_at=now()
where id=(select job_id from recovery_fixture);
select is((select job_valid from public.claim_google_contact_outbox('google-contacts-recovery-test',20,120)
 where outbox_id=(select job_id from recovery_fixture)),true,'due retry claims the same row');
select is(public.record_google_contact_outbox_result((select job_id from recovery_fixture),
 'google-contacts-recovery-test',false,null,'calendar_oauth_expired')->>'status',
 'dead','revoked authorization remains terminal pending new proof');
-- A renewed failure after the receipt must not be reopened by a repeated call.
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture)),0,'same receipt cannot replay');
select is((select status::text from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'dead','new failure remains intact');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),'d1111111-1111-4111-8111-111111111111','d2222222-2222-4222-8222-222222222222')->>'changed','true','valid CAS rotates generation');
select throws_ok($q$select public.read_google_contacts_oauth_binding(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111')$q$,
 '55000','Google Contacts generation binding changed','retired generation cannot read binding');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111',
 (select binding from recovery_fixture),(select verified from recovery_fixture))$q$,
 '55000','Google Contacts generation binding changed','retired generation cannot recover');
select throws_ok($q$select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),'d2222222-2222-4222-8222-222222222222','d1111111-1111-4111-8111-111111111111')$q$,
 '55000','Google Contacts generation CAS rejected','retired generation cannot be reused');
select ok(not has_function_privilege('authenticated','public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)','EXECUTE'),'browser cannot commit OAuth generation');
create temp table prior_connection as select public.inspect_google_contacts_oauth_connection(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir') as state;
select is((select state->>'generation' from prior_connection),'d2222222-2222-4222-8222-222222222222','inspect returns exact previous generation');
select throws_ok($q$select public.connect_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select (state->>'integrationId')::uuid from prior_connection),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),
 'd1111111-1111-4111-8111-111111111111','d5555555-5555-4555-8555-555555555555')$q$,'55000','Google Contacts connection CAS rejected','stale callback cannot change metadata');
select is(public.connect_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select (state->>'integrationId')::uuid from prior_connection),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),
 'd2222222-2222-4222-8222-222222222222','d5555555-5555-4555-8555-555555555555')->>'generation','d5555555-5555-4555-8555-555555555555','metadata and new generation committed together');
select is((select recovery_not_before from crm_private.google_contacts_oauth_generations where generation='d5555555-5555-4555-8555-555555555555'),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),'same-account history is bounded by prior binding');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d5555555-5555-4555-8555-555555555555',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 clock_timestamp()),0,'old backlog outside verified previous binding cannot reopen');
select ok(not has_function_privilege('authenticated','public.claim_google_contacts_recovery_checks(integer)','EXECUTE'),'browser cannot claim recovery check');
select ok(not has_function_privilege('authenticated','public.record_google_contacts_recovery_check_failure(uuid,uuid,text)','EXECUTE'),'browser cannot record recovery failure');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'verified receipt excludes current binding from retry');
select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 'd5555555-5555-4555-8555-555555555555','d6666666-6666-4666-8666-666666666666');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
create temp table retry_claim as select public.claim_google_contacts_recovery_checks(2) as claims;
select is(jsonb_array_length((select claims from retry_claim)),1,'unverified current grant is claimed once');
select is((select claims->0->>'generation' from retry_claim),'d6666666-6666-4666-8666-666666666666','retired generations excluded');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'overlapping claim cannot reclaim before due');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666','d7777777-7777-4777-8777-777777777777','temporary'),false,'wrong attempt cannot change result');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666',
 (select (claims->0->>'attemptId')::uuid from retry_claim),'temporary'),true,'temporary failure recorded');
select is((select recovery_error from crm_private.google_contacts_oauth_generations where generation='d6666666-6666-4666-8666-666666666666'),'temporary','safe failure category persisted');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
create temp table retry_second as select public.claim_google_contacts_recovery_checks(2) as claims;
select is((select (claims->0->>'attemptCount')::integer from retry_second),2,'due retry consumes next bounded attempt');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666',
 (select (claims->0->>'attemptId')::uuid from retry_second),'authorization'),true,'revoked grant requires new consent');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'authorization failure is not retried automatically');

-- Simulate a crash/lost acknowledgement after the last allowed scheduled claim.
select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 'd6666666-6666-4666-8666-666666666666','d8888888-8888-4888-8888-888888888888');
update crm_private.google_contacts_oauth_generations
 set recovery_attempt_count=7,recovery_next_attempt_at=clock_timestamp()-interval '1 second'
 where generation='d8888888-8888-4888-8888-888888888888';
create temp table final_probe as select public.claim_google_contacts_recovery_checks(2)->0 as result;
select is((select (result->>'attemptCount')::integer from final_probe),8,'last scheduled claim consumes attempt eight');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'final attempt not reclaimed before due');
select is((select recovery_terminal from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),false,'final attempt is not prematurely terminal');
update crm_private.google_contacts_oauth_generations
 set recovery_next_attempt_at=clock_timestamp()-interval '1 second'
 where generation='d8888888-8888-4888-8888-888888888888';
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'final expiry does not claim a ninth attempt');
select is((select recovery_error from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'exhausted','final expiry records actionable status');
select ok((select recovery_terminal and recovery_attempt_id is null
 from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'exhaustion settles unacknowledged attempt');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd8888888-8888-4888-8888-888888888888',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 clock_timestamp()),0,'fresh positive proof can settle exhausted binding without old backlog');
select ok((select not recovery_terminal and recovery_attempt_id is null and recovery_error is null
 from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'positive receipt supersedes exhaustion diagnostics');
select is(public.record_google_contacts_recovery_check_failure('d8888888-8888-4888-8888-888888888888',
 (select (result->>'attemptId')::uuid from final_probe),'temporary'),false,'late failure cannot clobber receipt');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'verified receipt prevents new claims after exhaustion');
select * from finish();
rollback;
