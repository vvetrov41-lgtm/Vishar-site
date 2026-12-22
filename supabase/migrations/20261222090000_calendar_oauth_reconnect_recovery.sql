-- 20261222090000_calendar_oauth_reconnect_recovery.sql
--
-- Issue #1596. A calendar job that fails with calendar_oauth_expired goes dead
-- at once, and nothing revived it after the artist reconnected Google.
--
-- * When a calendar job goes dead on an expired grant, record the destination
--   it failed against (calendar id and account). Jobs that died before this
--   migration have no record and are never replayed: the destination they were
--   meant for cannot be proved.
-- * A successful reconnect returns to the queue only jobs whose artist, account,
--   destination, appointment version and appointment state still match. The job
--   keeps its id, dedupe key, payload and attempt count.
-- * calendar_create is safe to repeat because the Worker derives the Google
--   event id from artist and appointment and patches on 409. calendar_cancel is
--   safe because deleting a missing event counts as done.
-- * calendar_update is recorded but NOT replayed: an earlier attempt may have
--   had an unknown outcome, and that needs a provider read first.
--
-- No Worker change. The calendar drain picks requeued jobs up on its schedule.

create table crm_private.calendar_oauth_dead_jobs (
  outbox_id uuid primary key
    references public.integration_outbox(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete cascade,
  calendar_id text not null,
  account_label text not null,
  recorded_at timestamptz not null default now(),
  recovered_at timestamptz,
  recovery_count integer not null default 0
);

alter table crm_private.calendar_oauth_dead_jobs enable row level security;
revoke all on table crm_private.calendar_oauth_dead_jobs
  from public, anon, authenticated, service_role;

create or replace function crm_private.snapshot_calendar_oauth_dead_job()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  insert into crm_private.calendar_oauth_dead_jobs (outbox_id, artist_id, calendar_id, account_label)
  select new.id, new.artist_id,
         coalesce(nullif(btrim(i.configuration ->> 'calendar_id'), ''), 'primary'),
         lower(btrim(i.external_account_label))
  from public.artist_integrations i
  join public.artists a on a.id = i.artist_id
  where i.artist_id = new.artist_id
    and i.integration_type = 'calendar'::public.artist_integration_type
    and i.provider = 'google'
    and i.integration_key = 'google_calendar_' || a.slug
    and nullif(btrim(i.external_account_label), '') is not null
  on conflict (outbox_id) do update
    set calendar_id = excluded.calendar_id,
        account_label = excluded.account_label,
        recorded_at = now();
  return null;
end;
$$;

revoke all on function crm_private.snapshot_calendar_oauth_dead_job()
  from public, anon, authenticated, service_role;

create trigger integration_outbox_calendar_oauth_snapshot
after update of status on public.integration_outbox
for each row
when (new.status = 'dead'
  and old.status is distinct from 'dead'
  and new.last_error_code = 'calendar_oauth_expired'
  and new.kind in ('calendar_create', 'calendar_update', 'calendar_cancel'))
execute function crm_private.snapshot_calendar_oauth_dead_job();

create or replace function crm_private.recover_calendar_outbox_after_reconnect(p_artist_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_job record;
  v_recovered integer := 0;
begin
  for v_job in
    select o.id, o.kind, o.client_id, o.enquiry_id, o.project_id, o.session_id,
           o.attempt_count, s.calendar_version
    from public.integration_outbox o
    join crm_private.calendar_oauth_dead_jobs d
      on d.outbox_id = o.id and d.artist_id = o.artist_id
    join public.sessions s
      on s.id = o.session_id and s.artist_id = o.artist_id
    join public.artists a on a.id = o.artist_id
    join public.artist_integrations i
      on i.artist_id = o.artist_id
     and i.integration_type = 'calendar'::public.artist_integration_type
     and i.provider = 'google'
     and i.integration_key = 'google_calendar_' || a.slug
    where o.artist_id = p_artist_id
      and o.status = 'dead'
      -- calendar_not_configured only for a job this function already revived:
      -- the OAuth callback can disable the integration again after a later step
      -- fails, and the revived job then dies with that code.
      and (o.last_error_code = 'calendar_oauth_expired'
        or (o.last_error_code = 'calendar_not_configured' and d.recovery_count > 0))
      and i.is_enabled
      and coalesce(nullif(btrim(i.configuration ->> 'calendar_id'), ''), 'primary') = d.calendar_id
      and lower(btrim(i.external_account_label)) = d.account_label
      and o.payload ->> 'session_id' = s.id::text
      and o.payload ->> 'appointment_type' = s.appointment_type::text
      and o.payload ->> 'calendar_version' = s.calendar_version::text
      and (
        (o.kind = 'calendar_create'
          and s.status = 'confirmed'
          and s.calendar_event_id is null
          and s.end_at > now())
        or (o.kind = 'calendar_cancel'
          and s.status = 'cancelled'
          and s.calendar_event_id is not null)
      )
    order by o.created_at, o.id
    for update of o skip locked
    limit 50
  loop
    update public.integration_outbox o
    set status = 'pending',
        next_attempt_at = now(),
        leased_by = null,
        leased_at = null,
        lease_expires_at = null,
        last_error_code = null,
        updated_at = now()
    where o.id = v_job.id;

    update crm_private.calendar_oauth_dead_jobs d
    set recovered_at = now(),
        recovery_count = d.recovery_count + 1
    where d.outbox_id = v_job.id;

    perform crm_private.log_activity(
      'outbox.calendar_oauth_recovered', 'worker', null,
      v_job.client_id, v_job.enquiry_id, v_job.project_id, v_job.session_id,
      null, null, null, v_job.id,
      jsonb_build_object(
        'reason', 'verified_calendar_oauth_reconnect',
        'kind', v_job.kind,
        'calendar_version', v_job.calendar_version,
        'attempt_count', v_job.attempt_count
      )
    );
    v_recovered := v_recovered + 1;
  end loop;

  return v_recovered;
end;
$$;

revoke all on function crm_private.recover_calendar_outbox_after_reconnect(uuid)
  from public, anon, authenticated, service_role;

-- Same definition as 20260921150000, plus the recovery call and its count.
create or replace function public.set_calendar_connection_metadata(
  p_artist_id uuid,
  p_integration_key text,
  p_external_account_label text,
  p_is_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist_slug text;
  v_external_account_label text;
  v_existing_label text;
  v_existing_configuration jsonb;
  v_calendar_id text;
  v_destination_event_label_id text;
  v_presentation jsonb;
  v_integration_id uuid;
  v_reconciled integer := 0;
  v_recovered_calendar_jobs integer := 0;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar connection metadata is backend-only'
      using errcode = '42501';
  end if;

  if p_artist_id is null or p_is_enabled is null then
    raise exception 'calendar connection metadata is incomplete'
      using errcode = '22023';
  end if;

  perform crm_private.require_active_artist(p_artist_id);

  select a.slug
  into v_artist_slug
  from public.artists a
  where a.id = p_artist_id
    and a.is_active;

  if v_artist_slug is null then
    raise exception 'calendar artist is not active'
      using errcode = '55000';
  end if;

  if p_integration_key is distinct from ('google_calendar_' || v_artist_slug) then
    raise exception 'calendar integration key does not match artist route'
      using errcode = '22023';
  end if;

  v_external_account_label := lower(btrim(coalesce(p_external_account_label, '')));
  if v_external_account_label = ''
     or length(v_external_account_label) > 160
     or v_external_account_label !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
    raise exception 'calendar account label is invalid'
      using errcode = '22023';
  end if;

  select i.external_account_label, i.configuration
    into v_existing_label, v_existing_configuration
  from public.artist_integrations i
  where i.artist_id = p_artist_id
    and i.integration_type = 'calendar'::public.artist_integration_type
    and i.integration_key = 'google_calendar_' || v_artist_slug;

  v_calendar_id := nullif(btrim(coalesce(v_existing_configuration ->> 'calendar_id', '')), '');
  if (
    v_calendar_id is null
    or char_length(v_calendar_id) > 1024
    or v_calendar_id ~ '[[:space:][:cntrl:]]'
  ) then
    v_calendar_id := 'primary';
  end if;

  v_destination_event_label_id := lower(nullif(
    btrim(coalesce(v_existing_configuration ->> 'destination_event_label_id', '')),
    ''
  ));
  if v_destination_event_label_id is not null
     and v_destination_event_label_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    v_destination_event_label_id := null;
  end if;

  if v_existing_label is not null
     and lower(btrim(v_existing_label)) is distinct from v_external_account_label then
    raise exception 'calendar account is already bound to a different Google account'
      using errcode = '23505',
            detail = 'Disconnect and clear the recorded account before binding a different one.';
  end if;

  if exists (
    select 1
    from public.artist_integrations i
    where i.integration_type = 'calendar'::public.artist_integration_type
      and i.artist_id <> p_artist_id
      and lower(btrim(i.external_account_label)) = v_external_account_label
  ) then
    raise exception 'calendar account is already bound to another artist'
      using errcode = '23505';
  end if;

  v_presentation := crm_private.normalized_calendar_presentation(
    p_artist_id,
    v_existing_configuration -> 'presentation'
  );

  insert into public.artist_integrations (
    artist_id,
    integration_type,
    provider,
    integration_key,
    external_account_label,
    configuration,
    is_enabled
  ) values (
    p_artist_id,
    'calendar',
    'google',
    'google_calendar_' || v_artist_slug,
    v_external_account_label,
    jsonb_build_object(
      'calendar_id', v_calendar_id,
      'oauth_scope', 'calendar.events',
      'connection_mode', 'worker_oauth',
      'artist_slug', v_artist_slug,
      'presentation', v_presentation
    ) || case
      when v_destination_event_label_id is not null then
        jsonb_build_object('destination_event_label_id', v_destination_event_label_id)
      else '{}'::jsonb
    end,
    p_is_enabled
  )
  on conflict (artist_id, integration_type, integration_key) do update
    set provider = 'google',
        external_account_label = excluded.external_account_label,
        configuration = excluded.configuration,
        is_enabled = excluded.is_enabled,
        updated_at = now()
  returning id into v_integration_id;

  perform crm_private.log_artist_activity(
    p_artist_id,
    case
      when p_is_enabled then 'integration.calendar_connected'
      else 'integration.calendar_disconnected'
    end,
    'worker',
    null,
    null,
    null,
    null,
    null,
    null,
    jsonb_build_object(
      'integration_type', 'calendar',
      'provider', 'google',
      'integration_key', 'google_calendar_' || v_artist_slug,
      'is_enabled', p_is_enabled
    )
  );

  -- Reconnecting re-queues Time Off blocks that never reached Google, exactly
  -- as migration 0041 established. Losing this would silently drop the
  -- recovery path for every artist.
  if p_is_enabled then
    v_reconciled := crm_private.reconcile_artist_availability_calendar(p_artist_id);

    -- Appointment jobs that died on an expired grant. A fault here must not
    -- roll back a connection Google has already granted, so it is contained and
    -- reported as null; the jobs stay dead and visible.
    begin
      v_recovered_calendar_jobs := crm_private.recover_calendar_outbox_after_reconnect(p_artist_id);
    exception when others then
      v_recovered_calendar_jobs := null;
      raise warning 'calendar appointment recovery skipped after reconnect (sqlstate %)', sqlstate;
    end;
  end if;

  return jsonb_build_object(
    'integration_id', v_integration_id,
    'artist_id', p_artist_id,
    'artist_slug', v_artist_slug,
    'provider', 'google',
    'integration_key', 'google_calendar_' || v_artist_slug,
    'is_enabled', p_is_enabled,
    'reconciled_availability_jobs', v_reconciled,
    'recovered_calendar_jobs', v_recovered_calendar_jobs
  );
end;
$$;

revoke all on function public.set_calendar_connection_metadata(uuid,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_calendar_connection_metadata(uuid,text,text,boolean)
  to service_role;
