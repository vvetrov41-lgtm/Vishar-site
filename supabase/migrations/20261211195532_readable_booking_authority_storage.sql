-- Dormant private storage only. No registrations, active settings, RPCs,
-- provider operations or grants. A later reviewed integration must serialize
-- claims, rotation, opt-in, evidence and durable send intent on the route row.
create table crm_private.readable_booking_route_authority (
  artist_id uuid primary key
    check (artist_id='a1111111-1111-4111-8111-111111111111'::uuid),
  integration_type public.artist_integration_type not null default 'whatsapp'
    check (integration_type='whatsapp'),
  integration_key text not null,
  waba_id text not null check(waba_id ~ '^[0-9]{5,32}$'),
  phone_number_id text not null check(phone_number_id ~ '^[0-9]{5,32}$'),
  credential_generation uuid not null
    check(credential_generation::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  authority_epoch bigint not null default 1 check(authority_epoch>0),
  enabled boolean not null default false,
  foreign key (artist_id,integration_type,integration_key)
    references public.artist_integrations(artist_id,integration_type,integration_key)
    on update restrict on delete cascade
);
alter table crm_private.readable_booking_route_authority enable row level security;
revoke all on crm_private.readable_booking_route_authority from public,anon,authenticated,service_role;

-- Every opt-in and readback records its original authority epoch and
-- credential generation; rotation must NOT cascade new identities into
-- old evidence. Removing the owning integration deletes only this dormant
-- authority metadata, preserving existing account lifecycle deletion. The future intent gate must compare these to the locked
-- current route row. Evidence alone cannot enable delivery.
create table crm_private.readable_booking_template_authority (
  artist_id uuid not null references crm_private.readable_booking_route_authority(artist_id) on delete cascade,
  template_name text not null
    check(template_name ~ '^booking_card_tattoo_cash_(single|pair|group_([3-9]|1[0-2]))_v5$'),
  template_language text not null default 'en_GB' check(template_language='en_GB'),
  integration_key text not null check(integration_key ~ '^[a-z][a-z0-9_-]{2,79}$'),
  waba_id text not null check(waba_id ~ '^[0-9]{5,32}$'),
  phone_number_id text not null check(phone_number_id ~ '^[0-9]{5,32}$'),
  credential_generation uuid not null
    check(credential_generation::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  authority_epoch bigint not null check(authority_epoch>0),
  enabled boolean not null default false,
  pinned_provider_template_id text check(pinned_provider_template_id ~ '^[0-9]{5,32}$'),
  observed_provider_template_id text check(observed_provider_template_id ~ '^[0-9]{5,32}$'),
  approval_status text not null default 'UNKNOWN'
    check(approval_status in ('UNKNOWN','PENDING','APPROVED','REJECTED','PAUSED')),
  verified_at timestamptz,
  evidence_revision uuid check(evidence_revision::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  last_failure_code text check(last_failure_code ~ '^[a-z][a-z0-9_]{2,63}$'),
  readback_claim_id uuid,
  readback_claim_expires_at timestamptz,
  primary key(artist_id,template_name),
  check(not enabled or pinned_provider_template_id is not null),
  check(approval_status<>'APPROVED' or
    (observed_provider_template_id is not null and verified_at is not null and evidence_revision is not null)),
  check((readback_claim_id is null)=(readback_claim_expires_at is null))
);
alter table crm_private.readable_booking_template_authority enable row level security;
revoke all on crm_private.readable_booking_template_authority from public,anon,authenticated,service_role;

comment on table crm_private.readable_booking_route_authority is
  'Private dormant v5 route identity and revocation epoch; no credentials. Future writers must lock this row and advance epoch when invalidating authority.';
comment on table crm_private.readable_booking_template_authority is
  'Private v5 opt-in and evidence snapshot; stale generations never inherit rotation. No direct API access or automatic activation.';
