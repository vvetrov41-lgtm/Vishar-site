-- #1594: candidate only; NOT an installed migration.
-- Caller must be the trusted OAuth Worker after same pinned account verification,
-- successful People read with refreshed credential, and metadata enablement.
-- The binding timestamp is read from the authoritative integration before proof.
-- One receipt per binding; a replay must not reopen jobs again.
create table if not exists crm_private.google_contacts_recovery_receipts (
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  binding_updated_at timestamptz not null,
  verified_at timestamptz not null,
  primary key (integration_id, binding_updated_at)
);
alter table crm_private.google_contacts_recovery_receipts enable row level security;
revoke all on crm_private.google_contacts_recovery_receipts from public, anon, authenticated, service_role;

create or replace function public.recover_google_contacts_after_oauth(
  p_artist_id uuid,
  p_integration_key text,
  p_account_label text,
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
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts recovery is backend-only' using errcode = '42501';
  end if;
  if p_binding_updated_at is null or p_verified_at is null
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
  insert into crm_private.google_contacts_recovery_receipts
    (integration_id, binding_updated_at, verified_at)
  values (v_integration.id, p_binding_updated_at, p_verified_at)
  on conflict do nothing;
  if not found then return 0; end if;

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
revoke all on function public.recover_google_contacts_after_oauth(uuid,text,text,timestamptz,timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.recover_google_contacts_after_oauth(uuid,text,text,timestamptz,timestamptz)
  to service_role;
