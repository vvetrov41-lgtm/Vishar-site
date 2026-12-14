-- #1629 email-only candidate; no data backfill or provider approval changes.
CREATE TABLE crm_private.manual_tattoo_booking_confirmations (
  session_id uuid PRIMARY KEY REFERENCES public.sessions(id) ON DELETE RESTRICT,
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE RESTRICT,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON crm_private.manual_tattoo_booking_confirmations FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION crm_private.mark_manual_tattoo_booking_confirmation(p_session_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,crm_private
AS $$
DECLARE v_session public.sessions%rowtype;
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  SELECT * INTO v_session FROM public.sessions WHERE id=p_session_id;
  IF NOT FOUND OR v_session.appointment_type<>'tattoo_session' OR v_session.status<>'confirmed' THEN RETURN; END IF;
  PERFORM crm_private.require_artist_access(v_session.artist_id,'manage_sessions');
  INSERT INTO crm_private.manual_tattoo_booking_confirmations(session_id,artist_id,confirmed_by)
  VALUES (p_session_id,v_session.artist_id,auth.uid()) ON CONFLICT(session_id) DO NOTHING;
  BEGIN
    PERFORM crm_private.sync_booking_card(p_session_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'manual booking card sync failed, sqlstate=%', SQLSTATE;
  END;
END;
$$;
REVOKE ALL ON FUNCTION crm_private.mark_manual_tattoo_booking_confirmation(uuid) FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE crm_private.booking_cards DROP CONSTRAINT booking_cards_card_kind_check;
ALTER TABLE crm_private.booking_cards ADD CONSTRAINT booking_cards_card_kind_check
  CHECK (card_kind IN ('tattoo_deposit_paid','consultation_booked','tattoo_manual_confirmed'));
ALTER TABLE crm_private.booking_cards DROP CONSTRAINT booking_cards_financial_shape;
ALTER TABLE crm_private.booking_cards ADD CONSTRAINT booking_cards_financial_shape CHECK (
  (card_kind='consultation_booked' AND appointment_type IN ('in_person_consultation','video_consultation')
     AND session_price IS NULL AND deposit_paid IS NULL AND remaining_balance IS NULL)
  OR (card_kind='tattoo_deposit_paid' AND appointment_type='tattoo_session'
     AND session_price>0 AND deposit_paid>0 AND deposit_paid<=session_price AND remaining_balance=session_price-deposit_paid)
  OR (card_kind='tattoo_manual_confirmed' AND appointment_type='tattoo_session'
     AND session_price IS NOT NULL AND session_price>0 AND deposit_paid IS NOT NULL AND deposit_paid=0
     AND remaining_balance IS NOT NULL AND remaining_balance=session_price)
);
CREATE OR REPLACE FUNCTION crm_private.booking_card_eligibility(p_session_id uuid)
 RETURNS TABLE(eligible boolean, reason text, card_kind text, session_price numeric, deposit_paid numeric, remaining_balance numeric, currency text, deposit_source text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_session record;
  v_deposit numeric;
  v_deposit_currency text;
  v_deposit_source text;
begin
  select s.appointment_type, s.status, s.start_at, s.price, s.currency, s.created_at,
         a.is_active as artist_active, a.timezone, c.archived_at as client_archived_at,
         bs.appointment_created_from
    into v_session
  from public.sessions s
  join public.artists a on a.id = s.artist_id
  join public.clients c on c.id = s.client_id
  left join crm_private.booking_card_artist_settings bs on bs.artist_id = s.artist_id
  where s.id = p_session_id;

  if not found then
    return query select false, 'session_not_found', null::text, null::numeric,
      null::numeric, null::numeric, null::text, null::text;
    return;
  end if;

  currency := v_session.currency;
  eligible := false;

  if not v_session.artist_active then
    reason := 'artist_inactive';
  elsif v_session.client_archived_at is not null then
    reason := 'client_archived';
  elsif v_session.status <> 'confirmed'::public.session_status then
    reason := 'not_confirmed';
  elsif v_session.start_at <= clock_timestamp() then
    reason := 'appointment_in_past';
  elsif v_session.appointment_created_from is not null
     and v_session.created_at < v_session.appointment_created_from then
    reason := 'appointment_before_activation';
  elsif nullif(btrim(coalesce(v_session.timezone, '')), '') is null then
    reason := 'artist_timezone_missing';
  elsif v_session.appointment_type in ('in_person_consultation'::public.appointment_type, 'video_consultation'::public.appointment_type) then
    eligible := true;
    reason := 'ready';
    card_kind := 'consultation_booked';
  elsif v_session.appointment_type <> 'tattoo_session'::public.appointment_type then
    reason := 'appointment_type_without_card';
  elsif v_session.price is null or v_session.price <= 0 then
    reason := 'session_price_missing';
  else
    session_price := v_session.price;

    select d.amount, d.currency, d.source_kind
      into v_deposit, v_deposit_currency, v_deposit_source
    from crm_private.booking_card_deposit_for_session(p_session_id) d;

    if not found or v_deposit is null or v_deposit <= 0 then
      IF EXISTS (SELECT 1 FROM crm_private.manual_tattoo_booking_confirmations m
                 JOIN public.sessions s ON s.id=m.session_id AND s.artist_id=m.artist_id
                 WHERE m.session_id=p_session_id) THEN
        eligible := true;
        reason := 'ready';
        card_kind := 'tattoo_manual_confirmed';
        deposit_paid := 0;
        remaining_balance := v_session.price;
        deposit_source := null;
      ELSE
        reason := 'deposit_not_paid_for_session';
      END IF;
    elsif v_deposit_currency is distinct from v_session.currency then
      reason := 'deposit_currency_mismatch';
    elsif v_deposit > v_session.price then
      reason := 'deposit_exceeds_price';
      deposit_paid := v_deposit;
    else
      eligible := true;
      reason := 'ready';
      card_kind := 'tattoo_deposit_paid';
      deposit_paid := v_deposit;
      remaining_balance := v_session.price - v_deposit;
      deposit_source := v_deposit_source;
    end if;
  end if;

  return next;
end;
$function$;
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

  IF p_status='confirmed' AND p_appointment_type='tattoo_session' THEN
    PERFORM crm_private.mark_manual_tattoo_booking_confirmation(v_appointment_id);
  END IF;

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

DO $patch$
DECLARE v_source text := pg_get_functiondef('public.set_appointment_status(uuid,public.session_status)'::regprocedure);
        v_before text := '  if public.session_is_calendar_eligible(p_status) and v_event_id is null then';
        v_after text := $new$  IF p_status='confirmed' AND v_type='tattoo_session' THEN
    PERFORM crm_private.mark_manual_tattoo_booking_confirmation(p_appointment_id);
  END IF;

$new$ || v_before;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual status patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE v_source text := pg_get_functiondef('crm_private.render_booking_card_email(uuid,text,text)'::regprocedure);
        v_before text := $$  ELSIF v_card.card_kind='consultation_booked' THEN$$;
        v_after text := $new$  ELSIF v_card.card_kind='tattoo_manual_confirmed' THEN
    v_title := 'Your tattoo session is booked';
    v_remaining := crm_private.booking_card_money(v_card.remaining_balance,v_card.currency);
    IF v_remaining IS NULL THEN RETURN; END IF;
    v_money_text := 'Session price: ' || v_remaining || E'\nNo deposit has been recorded for this session.';
    v_money_html := '<p style="color:#f5f5f7;"><strong>Session price:</strong> '
      || crm_private.booking_card_html_escape(v_remaining)
      || '<br>No deposit has been recorded for this session.</p>';
    v_msg := E'Everything is confirmed. See you then!\n\nIf you have any questions, just message me here.';
$new$ || v_before;
        v_prep_before text := $$    IF v_card.card_kind='tattoo_deposit_paid' THEN$$;
        v_prep_after text := $$    IF v_card.card_kind IN ('tattoo_deposit_paid','tattoo_manual_confirmed') THEN$$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before)
     OR length(v_source)-length(replace(v_source,v_prep_before,''))<>length(v_prep_before) THEN
    RAISE EXCEPTION 'manual card renderer patch drift';
  END IF;
  EXECUTE replace(replace(v_source,v_before,v_after),v_prep_before,v_prep_after);
END;
$patch$;

DO $patch$
DECLARE v_source text := pg_get_functiondef('crm_private.create_booking_card_email(uuid,text,text)'::regprocedure);
        v_before text := $$    when 'tattoo_deposit_paid' then 'booking_card_tattoo'$$;
        v_after text := v_before || E'\n' || $$    when 'tattoo_manual_confirmed' then 'booking_card_tattoo'$$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual card email classification patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE v_source text := pg_get_functiondef('crm_private.guard_booking_card_email()'::regprocedure);
        v_before text := $$    when 'tattoo_deposit_paid' then 'booking_card_tattoo'$$;
        v_after text := v_before || E'\n' || $$    when 'tattoo_manual_confirmed' then 'booking_card_tattoo'$$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual card email classification patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;
