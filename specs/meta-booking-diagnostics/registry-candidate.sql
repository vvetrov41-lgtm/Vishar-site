-- Review candidate only. NOT an applied migration. Generate ordered migration,
-- function manifest and privilege tests on exact private trunk before release.
-- Explicit narrow RPC grants only; no seed enabling the feature.
begin;

create table crm_private.meta_booking_diagnostic_settings (
  artist_id uuid primary key references public.artists(id) on delete cascade,
  enabled boolean not null default false,
  isolated_dataset_id text check (isolated_dataset_id ~ '^[1-9][0-9]{5,24}$'
    and isolated_dataset_id not in ('2163876287819749','1729215778134902')),
  check (not enabled or isolated_dataset_id is not null)
);
alter table crm_private.meta_booking_diagnostic_settings enable row level security;
alter table crm_private.meta_booking_diagnostic_settings force row level security;
revoke all on crm_private.meta_booking_diagnostic_settings from public, anon, authenticated, service_role;

create table crm_private.meta_booking_diagnostic_runs (
  event_id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  issuer_id uuid not null,
  artist_id uuid not null references public.artists(id) on delete cascade,
  booking_source_id uuid not null references public.booking_sources(id) on delete cascade,
  source_origin text not null check (source_origin ~ '^https://[a-z0-9.-]+$'),
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  dataset_id text not null check (dataset_id ~ '^[1-9][0-9]{5,24}$'
    and dataset_id not in ('2163876287819749','1729215778134902')),
  live_dataset_id text not null check (live_dataset_id ~ '^[1-9][0-9]{5,24}$' and live_dataset_id <> dataset_id),
  graph_api_version text not null check (graph_api_version = 'v26.0'),
  test_event_code text not null check (test_event_code ~ '^TEST[0-9]{1,20}$'),
  issued_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > issued_at and expires_at <= issued_at + interval '15 minutes'),
  claimed_at timestamptz,
  cancelled_at timestamptz,
  check (claimed_at is null or (claimed_at >= issued_at and claimed_at < expires_at))
);
alter table crm_private.meta_booking_diagnostic_runs enable row level security;
alter table crm_private.meta_booking_diagnostic_runs force row level security;
revoke all on crm_private.meta_booking_diagnostic_runs from public, anon, authenticated, service_role;
create index meta_booking_diagnostic_runs_expiry on crm_private.meta_booking_diagnostic_runs(expires_at);

-- Internal owner-authorized issuer. A future reviewed API wrapper must
-- explicitly grant execution to authenticated callers only, preserve JWT/MFA
-- context, and never record returned credentials in logs, URLs or referrers.
create function crm_private.issue_meta_booking_diagnostic(p_artist_id uuid, p_test_event_code text)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $$
declare
  v_issuer uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_token text;
  v_run crm_private.meta_booking_diagnostic_runs%rowtype;
  v_route record;
  v_test_dataset text;
begin
  if v_issuer is null or public.is_owner() is not true then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  perform crm_private.require_artist_access(p_artist_id, 'manage_integrations');
  if p_test_event_code is null or p_test_event_code !~ '^TEST[0-9]{1,20}$' then
    raise exception 'invalid diagnostic code' using errcode = '22023';
  end if;
  -- Serialize issuance per artist. Unfinished runs block another; terminal
  -- results remain inspectable without preventing the next consent scenario.
  select isolated_dataset_id into v_test_dataset from crm_private.meta_booking_diagnostic_settings
    where artist_id = p_artist_id and enabled for update;
  if not found then raise exception 'diagnostic unavailable' using errcode = '42501'; end if;
  v_now := clock_timestamp();
  if exists (select 1 from crm_private.meta_booking_diagnostic_runs r
    where r.artist_id = p_artist_id and r.cancelled_at is null and r.expires_at > v_now
      and (not exists (select 1 from crm_private.meta_booking_diagnostic_evidence e where e.event_id=r.event_id)
        or exists (select 1 from crm_private.meta_booking_diagnostic_delivery d
          where d.event_id=r.event_id and d.state in ('pending','leased')))) then
    raise exception 'diagnostic already active' using errcode = '55000';
  end if;
  select b.id as source_id, b.allowed_origin as source_origin, i.id as integration_id,
         i.configuration->>'dataset_id' as dataset_id,
         i.configuration->>'graph_api_version' as graph_api_version
  into strict v_route
  from public.artists a
  join public.booking_sources b on b.artist_id = a.id and b.is_active
  join public.artist_integrations i on i.artist_id = a.id and i.is_enabled
  where a.id = p_artist_id and a.is_active and a.slug = 'vladimir'
    and b.source_key = 'vladimir-website'
    and b.allowed_origin ~ '^https://[a-z0-9.-]+$'
    and b.form_version = 'booking-v1'
    and i.integration_type = 'meta_ads' and i.provider = 'meta'
    and i.integration_key = 'meta_ads_vladimir';
  if v_test_dataset is null or v_test_dataset = v_route.dataset_id
    or exists (select 1 from public.artist_integrations
      where integration_type='meta_ads' and configuration->>'dataset_id'=v_test_dataset)
  then raise exception 'diagnostic unavailable' using errcode='42501'; end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into crm_private.meta_booking_diagnostic_runs(
    token_hash, issuer_id, artist_id, booking_source_id, source_origin, integration_id,
    dataset_id, live_dataset_id, graph_api_version, test_event_code, issued_at, expires_at
  ) values (
    extensions.digest(v_token, 'sha256'), v_issuer, p_artist_id,
    v_route.source_id, v_route.source_origin, v_route.integration_id, v_test_dataset, v_route.dataset_id,
    v_route.graph_api_version, p_test_event_code, v_now, v_now + interval '15 minutes'
  ) returning * into v_run;
  return jsonb_build_object('eventId', v_run.event_id, 'token', v_token,
    'expiresAt', v_run.expires_at, 'datasetId', v_run.dataset_id);
exception
  when no_data_found or too_many_rows then
    raise exception 'diagnostic unavailable' using errcode = '42501';
end;
$$;
revoke all on function crm_private.issue_meta_booking_diagnostic(uuid,text) from public, anon, authenticated, service_role;

-- Backend-only atomic one-use claim. A failed or ambiguous claim cannot become
-- a normal booking. Once claimed, retry the provider delivery by run/event ID,
-- not by reusing the visitor token. Check current routing and active issuer.
create function crm_private.claim_meta_booking_diagnostic(p_token text, p_event_id uuid, p_origin text)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_run crm_private.meta_booking_diagnostic_runs%rowtype;
begin
  if crm_private.is_service_backend() is not true then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$'
      or p_event_id is null or p_origin is null or p_origin !~ '^https://[a-z0-9.-]+$' then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  update crm_private.meta_booking_diagnostic_runs r
  set claimed_at = v_now
  where r.event_id = p_event_id and r.token_hash = extensions.digest(p_token, 'sha256')
    and r.claimed_at is null and r.cancelled_at is null
    and r.source_origin = p_origin
    and r.expires_at > v_now and r.issued_at <= v_now
    and exists (select 1 from crm_private.meta_booking_diagnostic_settings s
      where s.artist_id = r.artist_id and s.enabled and s.isolated_dataset_id=r.dataset_id)
    and not exists (select 1 from public.artist_integrations where integration_type='meta_ads' and configuration->>'dataset_id'=r.dataset_id)
    and exists (select 1 from crm_private.profile_access p
      join crm_private.artist_access aa on aa.profile_id = p.profile_id
      join crm_private.artist_state ast on ast.artist_id = aa.artist_id
      where p.profile_id = r.issuer_id and p.is_active and p.role = 'owner'
        and aa.artist_id = r.artist_id and aa.is_active and ast.is_active
        and crm_private.capability_from_grant(p.role, aa.access_level,
          aa.can_view_finance, aa.can_manage_finance, aa.can_manage_sessions,
          aa.can_manage_integrations, 'manage_integrations'))
    and exists (select 1 from public.booking_sources b
      join public.artists a on a.id = b.artist_id and a.is_active
      join public.artist_integrations i on i.artist_id = a.id and i.is_enabled
      where b.id = r.booking_source_id and b.artist_id = r.artist_id
        and a.slug = 'vladimir' and b.is_active and b.allowed_origin = p_origin
        and b.source_key = 'vladimir-website' and b.form_version = 'booking-v1'
        and i.id = r.integration_id and i.integration_type = 'meta_ads'
        and i.provider = 'meta' and i.integration_key = 'meta_ads_vladimir'
        and i.configuration->>'dataset_id' = r.live_dataset_id
        and i.configuration->>'graph_api_version' = r.graph_api_version)
  returning r.* into v_run;
  if not found then raise exception 'diagnostic unavailable' using errcode = '42501'; end if;
  return jsonb_build_object(
    'diagnosticOnly', true, 'eventId', v_run.event_id,
    'artistId', v_run.artist_id, 'bookingSourceId', v_run.booking_source_id,
    'sourceKey', 'vladimir-website', 'origin', p_origin,
    'sourceUrl', p_origin || '/booking/', 'datasetId', v_run.dataset_id,
    'graphApiVersion', v_run.graph_api_version,
    'testEventCode', v_run.test_event_code,
    'issuedAt', floor(extract(epoch from v_run.issued_at))::bigint,
    'expiresAt', floor(extract(epoch from v_run.expires_at))::bigint);
end;
$$;
revoke all on function crm_private.claim_meta_booking_diagnostic(text,uuid,text) from public, anon, authenticated, service_role;


-- Persist diagnostic evidence separately from enquiries, clients, files and
-- the ordinary integration outbox. File bytes, names, checksums and free
-- text are not retained here; only the validated attachment count.
create table crm_private.meta_booking_diagnostic_evidence (
  event_id uuid primary key references crm_private.meta_booking_diagnostic_runs(event_id) on delete cascade,
  recorded_at timestamptz not null,
  form_schema text not null check (form_schema = 'enquiry-v2'),
  consent_granted boolean not null,
  reference_count integer not null check (reference_count between 1 and 6)
);
alter table crm_private.meta_booking_diagnostic_evidence enable row level security;
alter table crm_private.meta_booking_diagnostic_evidence force row level security;
revoke all on crm_private.meta_booking_diagnostic_evidence from public, anon, authenticated, service_role;

create function crm_private.persist_meta_booking_diagnostic_evidence(
  p_event_id uuid, p_form_schema text, p_consent_granted boolean, p_reference_count integer
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_run crm_private.meta_booking_diagnostic_runs%rowtype;
  v_evidence crm_private.meta_booking_diagnostic_evidence%rowtype;
begin
  if crm_private.is_service_backend() is not true then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  if p_event_id is null or p_form_schema is distinct from 'enquiry-v2'
      or p_consent_granted is null or p_reference_count is null
      or p_reference_count not between 1 and 6 then
    raise exception 'invalid diagnostic evidence' using errcode = '22023';
  end if;
  select r.* into v_run
  from crm_private.meta_booking_diagnostic_runs r
  join crm_private.meta_booking_diagnostic_settings s on s.artist_id = r.artist_id
  where r.event_id = p_event_id and r.claimed_at is not null
    and r.cancelled_at is null and r.expires_at > v_now and s.enabled
  for update of r;
  if not found then raise exception 'diagnostic unavailable' using errcode = '42501'; end if;
  -- Retry with the same evidence is harmless; altered evidence is refused.
  insert into crm_private.meta_booking_diagnostic_evidence(
    event_id, recorded_at, form_schema, consent_granted, reference_count
  ) values (p_event_id, v_now, p_form_schema, p_consent_granted, p_reference_count)
  on conflict (event_id) do nothing;
  select * into strict v_evidence from crm_private.meta_booking_diagnostic_evidence where event_id = p_event_id;
  if v_evidence.form_schema is distinct from p_form_schema
    or v_evidence.consent_granted is distinct from p_consent_granted
    or v_evidence.reference_count is distinct from p_reference_count then
    raise exception 'diagnostic evidence mismatch' using errcode = '22023';
  end if;
  -- No provider delivery yet. A separate reviewed diagnostic-only lease and
  -- acknowledgement path must re-check authorization/routing/expiry and consent.
  return jsonb_build_object('eventId', p_event_id, 'intakeState', 'complete',
    'consentGranted', v_evidence.consent_granted);
end;
$$;
revoke all on function crm_private.persist_meta_booking_diagnostic_evidence(uuid,text,boolean,integer)
  from public, anon, authenticated, service_role;


-- Separate delivery state, never public.integration_outbox.
-- A job exists only for durable consented diagnostic evidence.
create table crm_private.meta_booking_diagnostic_delivery (
  event_id uuid primary key references crm_private.meta_booking_diagnostic_evidence(event_id) on delete cascade,
  state text not null default 'pending' check (state in ('pending','leased','succeeded','failed','expired')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  next_attempt_at timestamptz not null,
  lease_id uuid,
  lease_until timestamptz,
  acknowledged_at timestamptz,
  error_code text check (error_code in ('meta_rate_limited','meta_provider_unavailable','meta_auth_rejected','meta_request_rejected','meta_response_invalid','meta_timeout','meta_network_error','meta_access_token_missing','meta_diagnostic_run_invalid','meta_diagnostic_unavailable','meta_connector_error','expired')),
  check ((state = 'leased') = (lease_id is not null and lease_until is not null)),
  check ((state = 'succeeded') = (acknowledged_at is not null))
);
alter table crm_private.meta_booking_diagnostic_delivery enable row level security;
alter table crm_private.meta_booking_diagnostic_delivery force row level security;
revoke all on crm_private.meta_booking_diagnostic_delivery from public, anon, authenticated, service_role;

-- Shared current authorization and exact provider mapping check.
create function crm_private.meta_booking_diagnostic_route_valid(p_event_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, crm_private, public
as $body$
  select exists (
    select 1 from crm_private.meta_booking_diagnostic_runs r
    join crm_private.meta_booking_diagnostic_settings s on s.artist_id=r.artist_id and s.enabled and s.isolated_dataset_id=r.dataset_id
    join crm_private.profile_access p on p.profile_id=r.issuer_id and p.is_active and p.role='owner'
    join crm_private.artist_access aa on aa.profile_id=p.profile_id and aa.artist_id=r.artist_id and aa.is_active
    join crm_private.artist_state ast on ast.artist_id=r.artist_id and ast.is_active
    join public.artists a on a.id=r.artist_id and a.is_active and a.slug='vladimir'
    join public.booking_sources b on b.id=r.booking_source_id and b.artist_id=a.id and b.is_active
    join public.artist_integrations i on i.id=r.integration_id and i.artist_id=a.id and i.is_enabled
    where r.event_id=p_event_id and r.claimed_at is not null and r.cancelled_at is null
      and r.expires_at > statement_timestamp()
      and crm_private.capability_from_grant(p.role, aa.access_level, aa.can_view_finance,
        aa.can_manage_finance, aa.can_manage_sessions, aa.can_manage_integrations, 'manage_integrations')
      and b.source_key='vladimir-website' and b.allowed_origin=r.source_origin and b.form_version='booking-v1'
      and i.integration_type='meta_ads' and i.provider='meta' and i.integration_key='meta_ads_vladimir'
      and i.configuration->>'dataset_id'=r.live_dataset_id and i.configuration->>'graph_api_version'=r.graph_api_version
       and not exists (select 1 from public.artist_integrations where integration_type='meta_ads' and configuration->>'dataset_id'=r.dataset_id)
  );
$body$;
revoke all on function crm_private.meta_booking_diagnostic_route_valid(uuid) from public, anon, authenticated, service_role;

-- Insert is atomic with evidence persistence; no ordinary triggers or queues.
create function crm_private.enqueue_meta_booking_diagnostic_delivery()
returns trigger language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $body$
begin
  if new.consent_granted and crm_private.meta_booking_diagnostic_route_valid(new.event_id) then
    insert into crm_private.meta_booking_diagnostic_delivery(event_id,next_attempt_at)
      values(new.event_id,new.recorded_at) on conflict(event_id) do nothing;
  end if;
  return new;
end;
$body$;
revoke all on function crm_private.enqueue_meta_booking_diagnostic_delivery() from public, anon, authenticated, service_role;
create trigger enqueue_meta_booking_diagnostic_delivery after insert on crm_private.meta_booking_diagnostic_evidence
for each row execute function crm_private.enqueue_meta_booking_diagnostic_delivery();

-- Bounded claim for one specified diagnostic, not a general scheduler drain.
-- Expired/revoked runs never become ordinary events. A 30s lease exceeds
-- provider transport's 5s timeout. Maximum three attempts in 15 minutes.
create function crm_private.claim_meta_booking_diagnostic_delivery(p_event_id uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $body$
declare
  v_now timestamptz := clock_timestamp();
  v_run crm_private.meta_booking_diagnostic_runs%rowtype;
  v_evidence crm_private.meta_booking_diagnostic_evidence%rowtype;
  v_job crm_private.meta_booking_diagnostic_delivery%rowtype;
begin
  if crm_private.is_service_backend() is not true then raise exception 'diagnostic unavailable' using errcode='42501'; end if;
  select * into v_run from crm_private.meta_booking_diagnostic_runs where event_id=p_event_id for update;
  if not found then return null; end if;
  select * into v_job from crm_private.meta_booking_diagnostic_delivery where event_id=p_event_id for update;
  if not found or v_job.state in ('succeeded','failed','expired') then return null; end if;
  v_now := clock_timestamp();
  if v_job.state='leased' and v_job.lease_until>v_now then return null; end if;
  if not crm_private.meta_booking_diagnostic_route_valid(p_event_id) or v_run.expires_at<=v_now+interval '10 seconds' then
    update crm_private.meta_booking_diagnostic_delivery set state='expired',lease_id=null,lease_until=null,error_code='expired' where event_id=p_event_id;
    return null;
  end if;
  if v_job.attempts>=3 then
    update crm_private.meta_booking_diagnostic_delivery set state='failed',lease_id=null,lease_until=null,error_code='meta_connector_error' where event_id=p_event_id;
    return null;
  end if;
  if v_job.next_attempt_at>v_now then return null; end if;
  select * into v_evidence from crm_private.meta_booking_diagnostic_evidence where event_id=p_event_id and consent_granted;
  if not found then return null; end if;
  update crm_private.meta_booking_diagnostic_delivery
    set state='leased',attempts=attempts+1,lease_id=gen_random_uuid(),
      lease_until=least(v_run.expires_at,v_now+interval '30 seconds')
    where event_id=p_event_id returning * into v_job;
  return jsonb_build_object('leaseId',v_job.lease_id,'attempt',v_job.attempts,
    'leaseUntil',floor(extract(epoch from v_job.lease_until))::bigint,
    'run',jsonb_build_object('eventId',v_run.event_id,'artistId',v_run.artist_id,
      'bookingSourceId',v_run.booking_source_id,'datasetId',v_run.dataset_id,
      'graphApiVersion',v_run.graph_api_version,'sourceUrl',v_run.source_origin || '/booking/',
      'diagnosticOnly',true,'consentGranted',true,'eventName','Lead','intakeState','complete',
      'issuedAt',floor(extract(epoch from v_run.issued_at))::bigint,
      'eventTime',floor(extract(epoch from v_evidence.recorded_at))::bigint,
      'expiresAt',floor(extract(epoch from v_run.expires_at))::bigint,'testEventCode',v_run.test_event_code),
    'route',jsonb_build_object('artistId',v_run.artist_id,'bookingSourceId',v_run.booking_source_id,
      'datasetId',v_run.dataset_id,'graphApiVersion',v_run.graph_api_version,
      'sourceUrl',v_run.source_origin || '/booking/','integrationKey','meta_ads_vladimir'));
end;
$body$;
revoke all on function crm_private.claim_meta_booking_diagnostic_delivery(uuid) from public, anon, authenticated, service_role;

create function crm_private.ack_meta_booking_diagnostic_delivery(
  p_event_id uuid,p_lease_id uuid,p_succeeded boolean,p_retryable boolean,p_error_code text
) returns boolean language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $body$
declare
  v_now timestamptz := clock_timestamp();
  v_run crm_private.meta_booking_diagnostic_runs%rowtype;
  v_job crm_private.meta_booking_diagnostic_delivery%rowtype;
  v_error text;
  v_next timestamptz;
begin
  if crm_private.is_service_backend() is not true then raise exception 'diagnostic unavailable' using errcode='42501'; end if;
  if p_event_id is null or p_lease_id is null or p_succeeded is null or p_retryable is null then
    raise exception 'invalid acknowledgement' using errcode='22023'; end if;
  select * into v_run from crm_private.meta_booking_diagnostic_runs where event_id=p_event_id for update;
  if not found then return false; end if;
  select * into v_job from crm_private.meta_booking_diagnostic_delivery where event_id=p_event_id for update;
  v_now := clock_timestamp();
  if not found or v_job.state<>'leased' or v_job.lease_id is distinct from p_lease_id
    or v_job.lease_until<=v_now then return false; end if;
  v_error := case when p_error_code in ('meta_rate_limited','meta_provider_unavailable','meta_auth_rejected',
    'meta_request_rejected','meta_response_invalid','meta_timeout','meta_network_error','meta_access_token_missing',
    'meta_diagnostic_run_invalid','meta_diagnostic_unavailable','meta_connector_error')
    then p_error_code else 'meta_connector_error' end;
  v_next := v_now + case when v_job.attempts=1 then interval '10 seconds' else interval '30 seconds' end;
  update crm_private.meta_booking_diagnostic_delivery
    set state=case when p_succeeded then 'succeeded'
      when p_retryable and v_job.attempts<3 and v_next+interval '10 seconds'<v_run.expires_at
        and crm_private.meta_booking_diagnostic_route_valid(p_event_id) then 'pending'
      else 'failed' end,
      next_attempt_at=v_next,lease_id=null,lease_until=null,
      acknowledged_at=case when p_succeeded then v_now else null end,
      error_code=case when p_succeeded then null else v_error end
    where event_id=p_event_id;
  return true;
end;
$body$;
revoke all on function crm_private.ack_meta_booking_diagnostic_delivery(uuid,uuid,boolean,boolean,text)
  from public, anon, authenticated, service_role;


-- Explicit API surface. The wrappers delegate to private functions which
-- check live owner/MFA/artist or service-role authorization. No private
-- table or helper grants, and no anonymous execution.
create function public.issue_meta_booking_diagnostic(p_artist_id uuid,p_test_event_code text)
returns jsonb language sql security definer
set search_path = pg_catalog, crm_private
as $body$
  select crm_private.issue_meta_booking_diagnostic(p_artist_id,p_test_event_code);
$body$;
revoke all on function public.issue_meta_booking_diagnostic(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.issue_meta_booking_diagnostic(uuid,text) to authenticated;

create function public.service_claim_meta_booking_diagnostic(p_token text,p_event_id uuid,p_origin text)
returns jsonb language sql security definer
set search_path = pg_catalog, crm_private
as $body$
  select crm_private.claim_meta_booking_diagnostic(p_token,p_event_id,p_origin);
$body$;
revoke all on function public.service_claim_meta_booking_diagnostic(text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_meta_booking_diagnostic(text,uuid,text) to service_role;

create function public.service_persist_meta_booking_diagnostic(p_event_id uuid,p_form_schema text,p_consent_granted boolean,p_reference_count integer)
returns jsonb language sql security definer
set search_path = pg_catalog, crm_private
as $body$
  select crm_private.persist_meta_booking_diagnostic_evidence(p_event_id,p_form_schema,p_consent_granted,p_reference_count);
$body$;
revoke all on function public.service_persist_meta_booking_diagnostic(uuid,text,boolean,integer) from public, anon, authenticated, service_role;
grant execute on function public.service_persist_meta_booking_diagnostic(uuid,text,boolean,integer) to service_role;

create function public.service_claim_meta_booking_diagnostic_delivery(p_event_id uuid)
returns jsonb language sql security definer
set search_path = pg_catalog, crm_private
as $body$
  select crm_private.claim_meta_booking_diagnostic_delivery(p_event_id);
$body$;
revoke all on function public.service_claim_meta_booking_diagnostic_delivery(uuid) from public, anon, authenticated, service_role;
grant execute on function public.service_claim_meta_booking_diagnostic_delivery(uuid) to service_role;

create function public.service_ack_meta_booking_diagnostic_delivery(p_event_id uuid,p_lease_id uuid,p_succeeded boolean,p_retryable boolean,p_error_code text)
returns boolean language sql security definer
set search_path = pg_catalog, crm_private
as $body$
  select crm_private.ack_meta_booking_diagnostic_delivery(p_event_id,p_lease_id,p_succeeded,p_retryable,p_error_code);
$body$;
revoke all on function public.service_ack_meta_booking_diagnostic_delivery(uuid,uuid,boolean,boolean,text) from public, anon, authenticated, service_role;
grant execute on function public.service_ack_meta_booking_diagnostic_delivery(uuid,uuid,boolean,boolean,text) to service_role;

-- Owner status is deliberately redacted. Only the issuer can retrieve
-- their run, and only while they still have the artist capability.
create function public.get_meta_booking_diagnostic(p_event_id uuid)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $body$
declare v_result jsonb; v_artist uuid;
begin
  if auth.uid() is null or public.is_owner() is not true then
    raise exception 'diagnostic unavailable' using errcode='42501';
  end if;
  select r.artist_id into v_artist from crm_private.meta_booking_diagnostic_runs r
    where r.event_id=p_event_id and r.issuer_id=auth.uid();
  if not found then raise exception 'diagnostic unavailable' using errcode='42501'; end if;
  perform crm_private.require_artist_access(v_artist,'manage_integrations');
  select jsonb_build_object('eventId',r.event_id,'datasetId',r.dataset_id,
    'issuedAt',r.issued_at,'expiresAt',r.expires_at,'cancelled',r.cancelled_at is not null,
    'expired',r.expires_at<=statement_timestamp(),'claimed',r.claimed_at is not null,
    'intakeState',case when e.event_id is not null then 'complete' else 'not_recorded' end,
    'consentGranted',e.consent_granted,'referenceCount',e.reference_count,
    'deliveryState',case when d.event_id is null then 'not_queued'
      when d.state in ('pending','leased') and r.expires_at<=statement_timestamp() then 'expired'
      else d.state end,
    'attempts',coalesce(d.attempts,0),'nextAttemptAt',d.next_attempt_at,
    'leaseExpiresAt',d.lease_until,
    'providerAcknowledgedAt',d.acknowledged_at,'errorCode',d.error_code,
    'browserLeadVerified',false,'deduplicationVerified',false)
  into v_result from crm_private.meta_booking_diagnostic_runs r
  left join crm_private.meta_booking_diagnostic_evidence e on e.event_id=r.event_id
  left join crm_private.meta_booking_diagnostic_delivery d on d.event_id=r.event_id
  where r.event_id=p_event_id and r.issuer_id=auth.uid();
  return v_result;
end;
$body$;
revoke all on function public.get_meta_booking_diagnostic(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_meta_booking_diagnostic(uuid) to authenticated;

create function public.cancel_meta_booking_diagnostic(p_event_id uuid)
returns boolean language plpgsql security definer
set search_path = pg_catalog, crm_private, public
as $body$
declare v_artist uuid;
begin
  if auth.uid() is null or public.is_owner() is not true then
    raise exception 'diagnostic unavailable' using errcode='42501';
  end if;
  select r.artist_id into v_artist from crm_private.meta_booking_diagnostic_runs r
    where r.event_id=p_event_id and r.issuer_id=auth.uid() for update;
  if not found then raise exception 'diagnostic unavailable' using errcode='42501'; end if;
  perform crm_private.require_artist_access(v_artist,'manage_integrations');
  update crm_private.meta_booking_diagnostic_runs set cancelled_at=coalesce(cancelled_at,clock_timestamp())
    where event_id=p_event_id;
  -- Stop future attempts; an already-leased request might be in flight.
  -- Preserve that lease so its actual acknowledgement can still be recorded.
  update crm_private.meta_booking_diagnostic_delivery set state='expired',error_code='expired'
    where event_id=p_event_id and state='pending';
  return true;
end;
$body$;
revoke all on function public.cancel_meta_booking_diagnostic(uuid) from public, anon, authenticated, service_role;
grant execute on function public.cancel_meta_booking_diagnostic(uuid) to authenticated;

-- Maintenance is local database housekeeping only. No HTTP, provider sends,
-- public RPC, ordinary outbox or business table access. Invocation is reserved
-- for a separately reviewed database-owner maintenance job. No job is seeded
-- or enabled by this candidate. Preserve a still-valid in-flight lease.
create function crm_private.maintain_meta_booking_diagnostics()
returns jsonb language plpgsql security invoker
set search_path = pg_catalog, crm_private
as $body$
declare
  v_now timestamptz := clock_timestamp();
  v_expired integer;
  v_purged integer;
begin
  with eligible as materialized (
    select r.event_id from crm_private.meta_booking_diagnostic_runs r
    join crm_private.meta_booking_diagnostic_delivery d on d.event_id=r.event_id
    where (r.expires_at<=v_now or r.cancelled_at is not null)
      and d.state in ('pending','leased')
      and (d.lease_until is null or d.lease_until<=v_now)
    order by r.expires_at,r.event_id limit 100
    for update of r skip locked
  )
  update crm_private.meta_booking_diagnostic_delivery d
    set state='expired',lease_id=null,lease_until=null,error_code='expired'
    from eligible e where d.event_id=e.event_id
    and d.state in ('pending','leased')
    and (d.lease_until is null or d.lease_until<=v_now);
  get diagnostics v_expired=row_count;

  with eligible as materialized (
    select r.event_id from crm_private.meta_booking_diagnostic_runs r
    where r.expires_at<=v_now-interval '30 days'
      and not exists (select 1 from crm_private.meta_booking_diagnostic_delivery d
        where d.event_id=r.event_id and d.state='leased' and d.lease_until>v_now)
    order by r.expires_at,r.event_id limit 100
    for update of r skip locked
  )
  delete from crm_private.meta_booking_diagnostic_runs r
    using eligible e where r.event_id=e.event_id;
  get diagnostics v_purged=row_count;
  return jsonb_build_object('expiredDeliveries',v_expired,'purgedRuns',v_purged);
end;
$body$;
revoke all on function crm_private.maintain_meta_booking_diagnostics()
  from public,anon,authenticated,service_role;

commit;
