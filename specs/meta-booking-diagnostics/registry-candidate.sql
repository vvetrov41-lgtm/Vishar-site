-- Review candidate only. NOT an applied migration. Generate ordered migration,
-- function manifest and privilege tests on exact private trunk before release.
-- No public RPC, no grants to API roles, no seed enabling the feature.
begin;

create table crm_private.meta_booking_diagnostic_settings (
  artist_id uuid primary key references public.artists(id) on delete cascade,
  enabled boolean not null default false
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
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  dataset_id text not null check (dataset_id ~ '^[1-9][0-9]{5,24}$'),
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
begin
  if v_issuer is null or not public.is_owner() then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  perform crm_private.require_artist_access(p_artist_id, 'manage_integrations');
  if p_test_event_code is null or p_test_event_code !~ '^TEST[0-9]{1,20}$' then
    raise exception 'invalid diagnostic code' using errcode = '22023';
  end if;
  -- Serialize issuance per artist. An unclaimed, unexpired run blocks another.
  perform 1 from crm_private.meta_booking_diagnostic_settings
    where artist_id = p_artist_id and enabled for update;
  if not found then raise exception 'diagnostic unavailable' using errcode = '42501'; end if;
  if exists (select 1 from crm_private.meta_booking_diagnostic_runs
    where artist_id = p_artist_id and cancelled_at is null and expires_at > v_now) then
    raise exception 'diagnostic already active' using errcode = '55000';
  end if;
  select b.id as source_id, i.id as integration_id,
         i.configuration->>'dataset_id' as dataset_id,
         i.configuration->>'graph_api_version' as graph_api_version
  into strict v_route
  from public.artists a
  join public.booking_sources b on b.artist_id = a.id and b.is_active
  join public.artist_integrations i on i.artist_id = a.id and i.is_enabled
  where a.id = p_artist_id and a.is_active and a.slug = 'vladimir'
    and b.source_key = 'vladimir-website'
    and b.allowed_origin = 'https://vishartattoo.com'
    and b.form_version = 'booking-v1'
    and i.integration_type = 'meta_ads' and i.provider = 'meta'
    and i.integration_key = 'meta_ads_vladimir';
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into crm_private.meta_booking_diagnostic_runs(
    token_hash, issuer_id, artist_id, booking_source_id, integration_id,
    dataset_id, graph_api_version, test_event_code, issued_at, expires_at
  ) values (
    extensions.digest(v_token, 'sha256'), v_issuer, p_artist_id,
    v_route.source_id, v_route.integration_id, v_route.dataset_id,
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
  if not crm_private.is_service_backend() then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$'
      or p_event_id is null or p_origin is distinct from 'https://vishartattoo.com' then
    raise exception 'diagnostic unavailable' using errcode = '42501';
  end if;
  update crm_private.meta_booking_diagnostic_runs r
  set claimed_at = v_now
  where r.event_id = p_event_id and r.token_hash = extensions.digest(p_token, 'sha256')
    and r.claimed_at is null and r.cancelled_at is null
    and r.expires_at > v_now and r.issued_at <= v_now
    and exists (select 1 from crm_private.meta_booking_diagnostic_settings s
      where s.artist_id = r.artist_id and s.enabled)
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
        and i.configuration->>'dataset_id' = r.dataset_id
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
  if not crm_private.is_service_backend() then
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

commit;
