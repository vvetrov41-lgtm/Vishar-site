-- Persist a default tariff only on a newly scheduled tattoo session.
-- The scheduling RPCs keep their existing signatures and scope checks.
-- Existing sessions, consultations, touch-ups and explicit-price bookings
-- remain unchanged. A missing or incompatible tariff is not invented.
-- The booking-card trigger reads the saved price, not a live tariff.

create or replace function crm_private.apply_new_session_default_price(
  p_session_id uuid,
  p_artist_id uuid
)
returns void
language plpgsql
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_price numeric;
begin
  select est.amount into v_price
  from public.sessions s
  join public.projects pr on pr.id = s.project_id
    and pr.artist_id = s.artist_id and pr.client_id = s.client_id
  left join crm_private.artist_session_pricing ap on ap.artist_id = s.artist_id
    and upper(ap.currency) = upper(s.currency)
  cross join lateral crm_private.session_value_estimate(
    extract(epoch from (s.end_at - s.start_at))::numeric / 3600,
    pr.hourly_rate, pr.currency,
    ap.hourly_rate, ap.full_day_rate, ap.full_day_hours, ap.currency
  ) est
  where s.id = p_session_id and s.artist_id = p_artist_id
    and s.appointment_type = 'tattoo_session'
    and s.status in ('draft', 'proposed', 'confirmed')
    and s.price is null
    and (pr.hourly_rate is null or upper(pr.currency) = upper(s.currency))
    and est.currency = upper(s.currency)
    and est.amount between 0.01 and 100000.00;

  if v_price is null then return; end if;

  -- Called in the same transaction as creation, only for a new session.
  -- A configured default is a deterministic scheduling fact, not a grant
  -- to edit finance settings or choose an arbitrary price.
  update public.sessions
  set price = v_price
  where id = p_session_id and artist_id = p_artist_id and price is null;
end;
$$;

revoke all on function crm_private.apply_new_session_default_price(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Keep the exact existing booking implementation in a private core.
-- Explicit-price bookings must not briefly materialise a default-price card.
create or replace function crm_private.schedule_appointment_without_default_price(
  p_artist_id uuid,
  p_client_id uuid,
  p_appointment_type public.appointment_type,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_status public.session_status default 'proposed',
  p_enquiry_id uuid default null,
  p_project_id uuid default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_appointment_id  uuid;
  v_actor_kind      text;
  v_family          text;
  v_project_id      uuid := p_project_id;
  v_project_created boolean := false;
  v_project         public.projects;
  v_enquiry_artist  uuid;
  v_enquiry_client  uuid;
  v_existing        public.sessions;
  v_resolved        jsonb;
begin
  perform crm_private.require_artist_access(p_artist_id, 'manage_sessions');
  perform crm_private.require_active_artist(p_artist_id);

  if p_appointment_type is null then
    perform crm_private.booking_error(
      'INVALID_APPOINTMENT_TYPE',
      'an appointment type is required'
    );
  end if;

  if p_status not in ('draft', 'proposed', 'confirmed') then
    perform crm_private.booking_error(
      'INVALID_APPOINTMENT_STATUS',
      'an appointment may only be created as draft, proposed or confirmed'
    );
  end if;

  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    perform crm_private.booking_error(
      'INVALID_APPOINTMENT_WINDOW',
      'appointment end must be after its start'
    );
  end if;

  if not exists (select 1 from public.clients c where c.id = p_client_id) then
    perform crm_private.booking_error(
      'CLIENT_NOT_FOUND',
      format('client %s does not exist', p_client_id),
      '23503'
    );
  end if;

  if p_enquiry_id is not null then
    select e.artist_id, e.client_id into v_enquiry_artist, v_enquiry_client
    from public.enquiries e where e.id = p_enquiry_id;

    if not found then
      perform crm_private.booking_error(
        'ENQUIRY_NOT_FOUND',
        format('enquiry %s does not exist', p_enquiry_id),
        '23503'
      );
    end if;

    if v_enquiry_artist is distinct from p_artist_id
       or v_enquiry_client is distinct from p_client_id then
      perform crm_private.booking_error(
        'ENQUIRY_LINK_MISMATCH',
        'this enquiry belongs to a different artist or client'
      );
    end if;
  end if;

  v_family := crm_private.appointment_family(p_appointment_type);

  perform crm_private.lock_artist_schedule(p_artist_id);

  -- A second tap on the same button, or a retried request, must not book the
  -- same appointment twice. Same artist, client, kind and exact window, still
  -- live: that is the booking the caller already has.
  select s.* into v_existing
  from public.sessions s
  where s.artist_id = p_artist_id
    and s.client_id = p_client_id
    and s.appointment_type = p_appointment_type
    and s.start_at = p_start_at
    and s.end_at = p_end_at
    and s.status in ('draft', 'proposed', 'confirmed')
    and (p_enquiry_id is null or s.enquiry_id is not distinct from p_enquiry_id)
    and (p_project_id is null or s.project_id is not distinct from p_project_id)
  order by s.created_at
  limit 1;

  if found then
    return jsonb_build_object(
      'appointment_id', v_existing.id,
      'session_id', v_existing.id,
      'appointment_type', v_existing.appointment_type,
      'artist_id', v_existing.artist_id,
      'client_id', v_existing.client_id,
      'enquiry_id', v_existing.enquiry_id,
      'project_id', v_existing.project_id,
      'status', v_existing.status,
      'project_created', false,
      'replayed', true
    );
  end if;

  if v_family = 'tattoo' then
    if v_project_id is not null then
      select p.* into v_project from public.projects p where p.id = v_project_id;
      if not found then
        perform crm_private.booking_error(
          'PROJECT_NOT_FOUND',
          format('project %s does not exist', v_project_id),
          '23503'
        );
      end if;
      if v_project.artist_id is distinct from p_artist_id
         or v_project.client_id is distinct from p_client_id then
        perform crm_private.booking_error(
          'PROJECT_LINK_MISMATCH',
          'that project belongs to a different artist or client',
          '23514'
        );
      end if;
      if p_enquiry_id is not null
         and v_project.enquiry_id is not null
         and v_project.enquiry_id <> p_enquiry_id then
        perform crm_private.booking_error(
          'PROJECT_LINK_MISMATCH',
          'that project belongs to a different enquiry',
          '23514'
        );
      end if;
    elsif p_enquiry_id is not null then
      v_resolved := crm_private.ensure_enquiry_project(
        p_enquiry_id, p_artist_id, p_client_id, p_appointment_type
      );
      v_project_id := (v_resolved ->> 'project_id')::uuid;
      v_project_created := (v_resolved ->> 'created')::boolean;
    else
      perform crm_private.booking_error(
        'PROJECT_REQUIRED',
        'tattoo work belongs to a project; name the project or the enquiry it came from'
      );
    end if;
  end if;

  if p_status in ('proposed', 'confirmed') then
    perform crm_private.assert_booking_slot_free(
      p_artist_id, p_appointment_type, p_start_at, p_end_at, null
    );
  end if;

  insert into public.sessions (
    artist_id, client_id, enquiry_id, project_id, appointment_type,
    status, start_at, end_at, duration_hours, notes
  ) values (
    p_artist_id, p_client_id, p_enquiry_id, v_project_id, p_appointment_type,
    p_status, p_start_at, p_end_at,
    round(extract(epoch from (p_end_at - p_start_at))::numeric / 3600, 2),
    p_notes
  )
  returning id into v_appointment_id;

  v_actor_kind := case when public.is_owner() then 'owner' else 'staff' end;

  perform crm_private.log_artist_activity(
    p_artist_id,
    'appointment.scheduled',
    v_actor_kind,
    auth.uid(),
    p_client_id,
    p_enquiry_id,
    v_project_id,
    v_appointment_id,
    null,
    jsonb_build_object(
      'appointment_type', p_appointment_type,
      'status', p_status,
      'project_created', v_project_created
    )
  );

  -- Only after the session exists. The outbox row is written in the same
  -- transaction, so a rolled-back booking never leaves a calendar job behind.
  if public.session_is_calendar_eligible(p_status) then
    perform crm_private.enqueue_outbox(
      'calendar_create',
      public.calendar_outbox_dedupe_key('create', v_appointment_id, 0),
      jsonb_build_object(
        'session_id', v_appointment_id,
        'appointment_type', p_appointment_type,
        'calendar_version', 0
      ),
      p_client_id, p_enquiry_id, v_project_id, v_appointment_id, null
    );
  end if;

  return jsonb_build_object(
    'appointment_id', v_appointment_id,
    'session_id', v_appointment_id,
    'appointment_type', p_appointment_type,
    'artist_id', p_artist_id,
    'client_id', p_client_id,
    'enquiry_id', p_enquiry_id,
    'project_id', v_project_id,
    'status', p_status,
    'project_created', v_project_created,
    'replayed', false
  );
end;
$$;

revoke all on function crm_private.schedule_appointment_without_default_price(uuid, uuid, public.appointment_type, timestamptz, timestamptz, public.session_status, uuid, uuid, text)
  from public, anon, authenticated, service_role;

create or replace function public.schedule_appointment(
  p_artist_id uuid,
  p_client_id uuid,
  p_appointment_type public.appointment_type,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_status public.session_status default 'proposed',
  p_enquiry_id uuid default null,
  p_project_id uuid default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_result jsonb;
begin
  v_result := crm_private.schedule_appointment_without_default_price(
    p_artist_id, p_client_id, p_appointment_type, p_start_at, p_end_at,
    p_status, p_enquiry_id, p_project_id, p_notes
  );
  if not coalesce((v_result ->> 'replayed')::boolean, false) then
    perform crm_private.apply_new_session_default_price(
      (v_result ->> 'appointment_id')::uuid, p_artist_id
    );
  end if;
  return v_result;
end;
$$;

create or replace function public.schedule_appointment_with_price(
  p_artist_id uuid,
  p_client_id uuid,
  p_appointment_type public.appointment_type,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_status public.session_status,
  p_enquiry_id uuid,
  p_project_id uuid,
  p_notes text,
  p_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_result jsonb;
  v_appointment_id uuid;
begin
  if p_price is null then
    raise exception 'an explicit session price is required for this booking path'
      using errcode = '22023';
  end if;

  if p_appointment_type in (
    'in_person_consultation'::public.appointment_type,
    'video_consultation'::public.appointment_type
  ) then
    raise exception 'consultations are free and cannot have a session price'
      using errcode = '23514';
  end if;

  v_result := crm_private.schedule_appointment_without_default_price(
    p_artist_id,
    p_client_id,
    p_appointment_type,
    p_start_at,
    p_end_at,
    p_status,
    p_enquiry_id,
    p_project_id,
    p_notes
  );

  -- A replay is an already-existing booking. Do not let a retry become a
  -- hidden price-edit operation.
  if coalesce((v_result ->> 'replayed')::boolean, false) then
    return v_result;
  end if;

  v_appointment_id := nullif(v_result ->> 'appointment_id', '')::uuid;
  if v_appointment_id is null then
    raise exception 'scheduled appointment id is missing'
      using errcode = '23514';
  end if;

  perform public.set_appointment_price(v_appointment_id, p_price);

  return v_result || jsonb_build_object(
    'price', round(p_price, 2),
    'currency', (select s.currency from public.sessions s where s.id = v_appointment_id)
  );
end;
$$;

create or replace function public.schedule_session(
  p_project_id uuid,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_status public.session_status default 'proposed',
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist_id uuid;
  v_result jsonb;
begin
  select p.artist_id into v_artist_id
  from public.projects p where p.id = p_project_id;
  if not found then
    raise exception 'project % does not exist', p_project_id using errcode = '23503';
  end if;

  perform crm_private.require_artist_access(v_artist_id, 'manage_sessions');
  if p_status in ('proposed', 'confirmed') then
    perform crm_private.lock_artist_schedule(v_artist_id);
    -- The legacy project path only ever creates tattoo work.
    perform crm_private.assert_booking_slot_free(
      v_artist_id, 'tattoo_session'::public.appointment_type, p_start_at, p_end_at, null
    );
  end if;

  v_result := crm_private.legacy_schedule_session(
    p_project_id, p_start_at, p_end_at, p_status, p_notes
  );
  perform crm_private.apply_new_session_default_price((v_result ->> 'session_id')::uuid, v_artist_id);
  return v_result;
end;
$$;
