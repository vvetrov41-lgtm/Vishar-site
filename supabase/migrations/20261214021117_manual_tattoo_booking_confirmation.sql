-- #1629: artist-scoped manual booking confirmation. No production backfill or provider approval changes.
ALTER TABLE crm_private.booking_card_artist_settings ADD COLUMN manual_confirmation_enabled_from timestamptz;
-- Evidence of possible Gmail handoff, not evidence that a message was sent.
-- Only the canonical claim path sets this for manual booking email jobs.
ALTER TABLE public.integration_outbox ADD COLUMN manual_confirmation_email_authorized_at timestamptz;
COMMENT ON COLUMN public.integration_outbox.manual_confirmation_email_authorized_at IS
 'First positive manual booking email claim authorization; retains possible handoff across lease expiry, denial and supersession.';

COMMENT ON COLUMN crm_private.booking_card_artist_settings.manual_confirmation_enabled_from IS 'Explicit activation; NULL disables manual no-deposit confirmations. No historical backfill.';
CREATE TABLE crm_private.manual_tattoo_booking_confirmations (
  session_id uuid PRIMARY KEY REFERENCES public.sessions(id) ON DELETE RESTRICT,
  artist_id uuid NOT NULL REFERENCES public.artists(id) ON DELETE RESTRICT,
  confirmed_by uuid NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE crm_private.manual_tattoo_booking_confirmations ENABLE ROW LEVEL SECURITY;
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
  IF NOT EXISTS (SELECT 1 FROM crm_private.booking_card_artist_settings cfg
    WHERE cfg.artist_id=v_session.artist_id AND cfg.manual_confirmation_enabled_from<=clock_timestamp()) THEN RETURN; END IF;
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
  v_manual_finance jsonb;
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
                 JOIN crm_private.booking_card_artist_settings cfg ON cfg.artist_id=s.artist_id
                 WHERE m.session_id=p_session_id AND cfg.manual_confirmation_enabled_from<=m.confirmed_at
                   AND s.payment_status='unpaid') THEN
        v_manual_finance:=crm_private.visit_session_finance(p_session_id);
        IF COALESCE(v_manual_finance->'warnings','[]'::jsonb)<>'[]'::jsonb
           OR COALESCE((v_manual_finance->>'deposit_paid')::numeric,0)<>0
           OR COALESCE((v_manual_finance->>'invoiced_paid')::numeric,0)<>0
           OR (v_manual_finance->>'due')::numeric IS DISTINCT FROM v_session.price THEN
          reason := 'manual_confirmation_finance_needs_review';
          RETURN NEXT; RETURN;
        END IF;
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
    v_money_text := 'Session price: ' || v_remaining || E'\nNo deposit was recorded when this booking was confirmed.';
    v_money_html := '<p style="color:#f5f5f7;"><strong>Session price:</strong> '
      || crm_private.booking_card_html_escape(v_remaining)
      || '<br>No deposit was recorded when this booking was confirmed.</p>';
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


-- #1629: paid facts must update after manual confirmation without duplicate email.
-- Apply only to the disposable database after email-candidate.sql.
CREATE FUNCTION crm_private.prior_manual_email_confirmation(
  p_session_id uuid, p_calendar_version integer, p_artist_id uuid,
  p_client_id uuid, p_session_price numeric
) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,crm_private
AS $$
  SELECT CASE
    WHEN bool_or(d.status='sent' OR m.status='sent' OR o.status='succeeded')
      THEN 'prior_manual_confirmation_sent'
    WHEN bool_or(o.status='leased' OR o.attempt_count>0 OR EXISTS (
      SELECT 1 FROM crm_private.resend_correspondence_attempts a WHERE a.outbox_id=o.id))
      THEN 'prior_manual_confirmation_uncertain'
    ELSE null END
  FROM crm_private.booking_cards b
  JOIN crm_private.booking_card_deliveries d ON d.booking_card_id=b.id AND d.channel='email'
  LEFT JOIN public.email_messages m ON m.id=d.email_message_id AND m.booking_card_id=b.id
  LEFT JOIN public.integration_outbox o ON o.email_message_id=m.id
    AND o.dedupe_key='email:booking_card:'||b.id::text
  WHERE b.session_id=p_session_id AND b.calendar_version=p_calendar_version
    AND b.artist_id=p_artist_id AND b.client_id=p_client_id
    AND b.session_price=p_session_price AND b.card_kind='tattoo_manual_confirmed';
$$;
REVOKE ALL ON FUNCTION crm_private.prior_manual_email_confirmation(uuid,integer,uuid,uuid,numeric)
 FROM PUBLIC,anon,authenticated,service_role;

-- Before any new paid-card transport, durably suppress only the same booking
-- version/price after an earlier manual email was accepted or might be in flight.
-- Never claim uncertain delivery was successful. Skipped is terminal for this
-- snapshot; a changed appointment version can create a fresh confirmation.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.dispatch_booking_card_once(uuid)'::regprocedure);
  v_before text:=$old$  -- Dispatch exactly the anchor when a complete paid multi-session group is ready.$old$;
  v_after text:=$new$  IF v_card.card_kind='tattoo_deposit_paid' THEN
    DECLARE v_prior_reason text;
    BEGIN
      v_prior_reason:=crm_private.prior_manual_email_confirmation(
        v_card.session_id,v_card.calendar_version,v_card.artist_id,v_card.client_id,v_card.session_price);
      IF v_prior_reason IS NOT NULL THEN
        INSERT INTO crm_private.booking_card_deliveries(booking_card_id,channel,status,skip_reason)
          VALUES(v_card.id,'email','skipped',v_prior_reason)
          ON CONFLICT (booking_card_id,channel) DO NOTHING;
        RETURN;
      END IF;
    END;
  END IF;

$new$||v_before;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual duplicate dispatch patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

-- Do not regroup an already notified member into another booking notice.
-- Other members still get their own paid confirmation.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.booking_group_card_anchor(uuid)'::regprocedure);
  v_before text:=$old$  select anchor_card_id into v_anchor from crm_private.booking_card_groups where group_id=v_group.id;$old$;
  v_after text:=$new$  IF EXISTS (
    SELECT 1 FROM public.session_deposit_group_members m
    JOIN public.sessions s ON s.id=m.session_id
    WHERE m.group_id=v_group.id AND m.released_at IS NULL
      AND crm_private.prior_manual_email_confirmation(s.id,s.calendar_version,s.artist_id,s.client_id,s.price) IS NOT NULL
  ) THEN RETURN p_card_id; END IF;
$new$||v_before;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual duplicate group patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

-- Extend the original first-live-deposit rule only for matching manual
-- history, including cards superseded while the mode was disabled.
-- Keep every existing fresh-receipt, zero-payment, finance and paid-request
-- guard. Do not reissue an existing paid card or revive an old manual card.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('public.record_session_receipt(uuid,uuid,text,numeric,text,timestamptz)'::regprocedure);
  v_before text:=$old$    and not exists (
      select 1 from crm_private.booking_cards b where b.session_id = p_session_id
    );$old$;
  v_after text:=$new$    and not exists (
      select 1 from crm_private.booking_cards b where b.session_id = p_session_id
        and b.card_kind <> 'tattoo_manual_confirmed'
    )
    and (
      not exists (select 1 from crm_private.booking_cards b where b.session_id = p_session_id)
      or exists (
        select 1 from crm_private.booking_cards b
        where b.session_id=p_session_id and b.card_kind='tattoo_manual_confirmed'
          and b.artist_id=v_session.artist_id and b.client_id=v_session.client_id
          and b.project_id is not distinct from v_session.project_id
          and b.enquiry_id is not distinct from v_session.enquiry_id
      )
    );$new$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual receipt sync patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

-- A zero-deposit manual confirmation does not cover a session financially.
-- Keep every ledger, group, ownership, price and payment-status check.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)'::regprocedure);
  v_before text:=$old$       OR EXISTS (SELECT 1 FROM crm_private.booking_cards b WHERE b.session_id=v_session.id) THEN$old$;
  v_after text:=$new$       OR EXISTS (SELECT 1 FROM crm_private.booking_cards b WHERE b.session_id=v_session.id
         AND b.card_kind<>'tattoo_manual_confirmed') THEN$new$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual group receipt eligibility patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;


-- #1629: 72-hour jobs may run after the nominal three-day window.
-- The actual appointment date/time is authoritative, not the job name.
-- Only newly rendered email copy changes; historical messages and approved
-- provider templates are untouched.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.execute_client_lifecycle_job(uuid)'::regprocedure);
  v_before text:=$old$      insert into public.email_messages (
        status, artist_id, client_id, enquiry_id, project_id,$old$;
  v_after text:=$new$      if v_job.message_purpose='session_reminder_72h' then
        v_subject := replace(replace(v_subject,'Your tattoo session in three days','Your upcoming tattoo session'),
          'Our tattoo session in three days','Our upcoming tattoo session');
        v_body := replace(replace(v_body,'is coming up in three days.','is coming up.'),
          'is in 72 hours, on','is scheduled for');
        v_body := replace(v_body,
          'Please remember that your deposit is non-refundable if you cancel within 72 hours of your appointment.',
          'If you have paid a deposit, it is non-refundable if you cancel within 72 hours of your appointment.');
      end if;

$new$||v_before;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'short notice email materialization patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.render_approved_lifecycle_email_html(uuid,text,text)'::regprocedure);
  v_title text:=$old$    v_title := 'Your tattoo session is coming up in three days';$old$;
  v_description text:=$old$    v_description := 'Please remember that your deposit is non-refundable if you cancel within 72 hours of your appointment.';$old$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_title,''))<>length(v_title)
     OR length(v_source)-length(replace(v_source,v_description,''))<>length(v_description) THEN
    RAISE EXCEPTION 'short notice HTML rendering patch drift';
  END IF;
  EXECUTE replace(replace(v_source,v_title,
    $new$    v_title := 'Your upcoming tattoo session';$new$),v_description,
    $new$    v_description := 'If you have paid a deposit, it is non-refundable if you cancel within 72 hours of your appointment.';$new$);
END;
$patch$;


-- Manual confirmations use the existing Instagram messaging-window guard,
-- single-channel decision, private payload and signed quick replies.
DO $patch$
DECLARE
  v_signature text;
  v_source text;
  v_before text:=$old$  elsif v_card.card_kind = 'consultation_booked' then$old$;
  v_after text:=$new$  elsif v_card.card_kind = 'tattoo_manual_confirmed' then
    v_headline := 'your tattoo session with me is booked';
    v_money := E'\n\nSession price: ' || crm_private.booking_card_money(v_card.session_price,v_card.currency)
      || E'\nNo deposit was recorded when this booking was confirmed.';
    v_body := 'Your tattoo session is booked. No deposit was recorded when this booking was confirmed.';
$new$||v_before;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'crm_private.create_booking_card_instagram(uuid,text,text)',
    'crm_private.create_booking_card_instagram(uuid,text,text,text)'
  ] LOOP
    v_source:=pg_get_functiondef(v_signature::regprocedure);
    IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
      RAISE EXCEPTION 'Instagram manual confirmation renderer drift: %',v_signature;
    END IF;
    EXECUTE replace(v_source,v_before,v_after);
  END LOOP;
END;
$patch$;

-- Return the actual previous channel and distinguish acknowledged vs uncertain
-- provider delivery. No fallback or fake approval for WhatsApp.
CREATE FUNCTION crm_private.prior_manual_confirmation(
  p_session_id uuid,p_calendar_version integer,p_artist_id uuid,
  p_client_id uuid,p_session_price numeric
) RETURNS TABLE(channel public.message_template_channel,reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,crm_private
AS $$
  SELECT d.channel, CASE WHEN d.status='sent' OR m.status='sent' OR o.status='succeeded'
      OR cm.status::text IN ('sent','delivered','read') THEN 'prior_manual_confirmation_sent'
    ELSE 'prior_manual_confirmation_uncertain' END
  FROM crm_private.booking_cards b
  JOIN crm_private.booking_card_deliveries d ON d.booking_card_id=b.id
  LEFT JOIN public.email_messages m ON m.id=d.email_message_id AND m.booking_card_id=b.id
  LEFT JOIN public.communication_messages cm ON cm.id=d.communication_message_id AND cm.artist_id=b.artist_id
  LEFT JOIN public.integration_outbox o ON o.dedupe_key=d.channel::text||':booking_card:'||b.id::text
    AND (o.email_message_id=m.id OR o.communication_message_id=cm.id)
  WHERE b.session_id=p_session_id AND b.calendar_version=p_calendar_version
    AND b.artist_id=p_artist_id AND b.client_id=p_client_id
    AND b.session_price=p_session_price AND b.card_kind='tattoo_manual_confirmed'
    AND (d.status='sent' OR m.status='sent' OR o.status='succeeded'
      OR cm.status::text IN ('sent','delivered','read')
      OR (d.channel='email' AND o.manual_confirmation_email_authorized_at IS NOT NULL)
      OR (d.channel<>'email' AND (o.status='leased' OR o.attempt_count>0))
      OR EXISTS (
        SELECT 1 FROM crm_private.resend_correspondence_attempts a WHERE a.outbox_id=o.id))
  ORDER BY (d.status='sent' OR m.status='sent' OR o.status='succeeded'
      OR cm.status::text IN ('sent','delivered','read')) DESC NULLS LAST,b.created_at DESC
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION crm_private.prior_manual_confirmation(uuid,integer,uuid,uuid,numeric)
 FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE
 v_source text:=pg_get_functiondef('crm_private.dispatch_booking_card_once(uuid)'::regprocedure);
 v_before text:=$old$    DECLARE v_prior_reason text;
    BEGIN
      v_prior_reason:=crm_private.prior_manual_email_confirmation(
        v_card.session_id,v_card.calendar_version,v_card.artist_id,v_card.client_id,v_card.session_price);
      IF v_prior_reason IS NOT NULL THEN
        INSERT INTO crm_private.booking_card_deliveries(booking_card_id,channel,status,skip_reason)
          VALUES(v_card.id,'email','skipped',v_prior_reason)$old$;
 v_after text:=$new$    DECLARE v_prior record;
    BEGIN
      SELECT * INTO v_prior FROM crm_private.prior_manual_confirmation(
        v_card.session_id,v_card.calendar_version,v_card.artist_id,v_card.client_id,v_card.session_price);
      IF FOUND THEN
        INSERT INTO crm_private.booking_card_deliveries(booking_card_id,channel,status,skip_reason)
          VALUES(v_card.id,v_prior.channel,'skipped',v_prior.reason)$new$;
BEGIN
 IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN RAISE EXCEPTION 'cross-channel suppression drift'; END IF;
 EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE
 v_source text:=pg_get_functiondef('crm_private.booking_group_card_anchor(uuid)'::regprocedure);
 v_before text:=$old$      AND crm_private.prior_manual_email_confirmation(s.id,s.calendar_version,s.artist_id,s.client_id,s.price) IS NOT NULL$old$;
 v_after text:=$new$      AND EXISTS (SELECT 1 FROM crm_private.prior_manual_confirmation(s.id,s.calendar_version,s.artist_id,s.client_id,s.price))$new$;
BEGIN
 IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN RAISE EXCEPTION 'cross-channel group drift'; END IF;
 EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;
DROP FUNCTION crm_private.prior_manual_email_confirmation(uuid,integer,uuid,uuid,numeric);

-- Preserve an already exposed appointment action ONLY on the zero-to-paid
-- transition with identical session identity, time, version and agreed price.
-- A later actual booking edit permanently revokes the old action.
DO $patch$
DECLARE
 v_source text:=pg_get_functiondef('crm_private.supersede_booking_card_delivery()'::regprocedure);
 v_before text:=$old$    update crm_private.appointment_client_action_tokens t
    set invalidated_at = now()
    where t.booking_card_id = new.id
      and t.consumed_at is null
      and t.invalidated_at is null;$old$;
 v_after text:=$new$    IF NOT (
      old.card_kind='tattoo_manual_confirmed'
      AND EXISTS (
        SELECT 1 FROM public.sessions s
        CROSS JOIN LATERAL crm_private.booking_card_eligibility(s.id) f
        WHERE s.id=old.session_id AND s.artist_id=old.artist_id
          AND s.client_id=old.client_id AND s.calendar_version=old.calendar_version
          AND s.start_at=old.start_at AND s.end_at=old.end_at
          AND s.price=old.session_price AND s.currency=old.currency
          AND f.eligible AND f.card_kind='tattoo_deposit_paid')
      AND EXISTS (SELECT 1 FROM crm_private.prior_manual_confirmation(
        old.session_id,old.calendar_version,old.artist_id,old.client_id,old.session_price))
    ) THEN
$new$||v_before||E'\n    END IF;';
BEGIN
 IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN RAISE EXCEPTION 'manual token supersession drift'; END IF;
 EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

CREATE FUNCTION crm_private.revoke_historical_manual_card_actions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,crm_private
AS $$
BEGIN
  IF ROW(old.artist_id,old.client_id,old.appointment_type,old.status,old.start_at,old.end_at,
         old.calendar_version,old.price,old.currency,old.project_id,old.enquiry_id)
      IS DISTINCT FROM
     ROW(new.artist_id,new.client_id,new.appointment_type,new.status,new.start_at,new.end_at,
         new.calendar_version,new.price,new.currency,new.project_id,new.enquiry_id) THEN
    UPDATE crm_private.appointment_client_action_tokens t SET invalidated_at=now()
    FROM crm_private.booking_cards b
    WHERE b.id=t.booking_card_id AND b.session_id=new.id AND b.card_kind='tattoo_manual_confirmed'
      AND b.superseded_at IS NOT NULL AND t.invalidated_at IS NULL AND t.consumed_at IS NULL;
  END IF;
  RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION crm_private.revoke_historical_manual_card_actions() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER sessions_revoke_historical_manual_card_actions AFTER UPDATE ON public.sessions
FOR EACH ROW EXECUTE FUNCTION crm_private.revoke_historical_manual_card_actions();

-- The explicit manual authority is tied to a continuous confirmed booking.
CREATE FUNCTION crm_private.clear_manual_confirmation_on_scope_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,crm_private
AS $$
BEGIN
 IF new.status<>'confirmed' OR new.appointment_type<>'tattoo_session'
    OR old.artist_id IS DISTINCT FROM new.artist_id OR old.client_id IS DISTINCT FROM new.client_id
    OR old.project_id IS DISTINCT FROM new.project_id OR old.enquiry_id IS DISTINCT FROM new.enquiry_id THEN
   DELETE FROM crm_private.manual_tattoo_booking_confirmations WHERE session_id=new.id;
 END IF;
 RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION crm_private.clear_manual_confirmation_on_scope_change() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER sessions_clear_manual_confirmation_on_scope_change BEFORE UPDATE ON public.sessions
FOR EACH ROW EXECUTE FUNCTION crm_private.clear_manual_confirmation_on_scope_change();

-- A new activation epoch authorizes only newly confirmed bookings. Existing
-- paid and consultation cards retain their previous gates. This is an outbound
-- send gate, deliberately not a revocation of client actions on delivered cards.
CREATE FUNCTION crm_private.manual_booking_card_send_allowed(p_card_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,crm_private
AS $$
DECLARE v_card crm_private.booking_cards%rowtype;
BEGIN
 SELECT * INTO v_card FROM crm_private.booking_cards WHERE id=p_card_id;
 IF NOT FOUND THEN RETURN false; END IF;
 IF v_card.card_kind<>'tattoo_manual_confirmed' THEN RETURN true; END IF;
 RETURN v_card.superseded_at IS NULL AND EXISTS (
   SELECT 1 FROM crm_private.manual_tattoo_booking_confirmations m
   JOIN crm_private.booking_card_artist_settings cfg ON cfg.artist_id=m.artist_id
   JOIN public.sessions s ON s.id=m.session_id AND s.artist_id=m.artist_id
   CROSS JOIN LATERAL crm_private.booking_card_eligibility(s.id) f
   WHERE m.session_id=v_card.session_id AND m.artist_id=v_card.artist_id
     AND cfg.manual_confirmation_enabled_from<=m.confirmed_at
     AND s.client_id=v_card.client_id
     AND s.calendar_version=v_card.calendar_version
     AND s.start_at=v_card.start_at AND s.end_at=v_card.end_at
     AND s.price=v_card.session_price AND s.currency=v_card.currency
     AND f.eligible AND f.card_kind='tattoo_manual_confirmed'
 );
END;
$$;
REVOKE ALL ON FUNCTION crm_private.manual_booking_card_send_allowed(uuid)
 FROM PUBLIC,anon,authenticated,service_role;

-- Enforce the stop switch before preparing a new transport and at the existing
-- lease and final provider-target gates. Resend reservation already requires
-- a fresh successful Gmail target resolution.
DO $patch$
DECLARE
 v_signature text;
 v_before text;
 v_after text;
 v_source text;
 v_entry record;
BEGIN
 FOR v_entry IN SELECT * FROM (VALUES
 ('crm_private.dispatch_booking_card_once(uuid)',
  '  -- Dispatch exactly the anchor when a complete paid multi-session group is ready.',
  E'  IF NOT crm_private.manual_booking_card_send_allowed(v_card.id) THEN RETURN; END IF;\n\n  -- Dispatch exactly the anchor when a complete paid multi-session group is ready.'),
 ('public.claim_email_outbox(text,integer,integer)',
  'and crm_private.booking_group_card_valid(bc.id)',
  'and crm_private.booking_group_card_valid(bc.id) and crm_private.manual_booking_card_send_allowed(bc.id)'),
 ('public.service_resolve_gmail_outbox_target(uuid,text)',
  'crm_private.booking_group_card_valid(b.id)) into v_card_current',
  'crm_private.booking_group_card_valid(b.id) and crm_private.manual_booking_card_send_allowed(b.id)) into v_card_current'),
 ('public.service_resolve_instagram_booking_card_payload(uuid,text)',
  'and crm_private.booking_group_card_valid(b.id)',
  'and crm_private.booking_group_card_valid(b.id) and crm_private.manual_booking_card_send_allowed(b.id)')
 ) AS patches(signature,before_text,after_text)
 LOOP
  v_signature:=v_entry.signature;v_before:=v_entry.before_text;v_after:=v_entry.after_text;
  v_source:=pg_get_functiondef(v_signature::regprocedure);
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
   RAISE EXCEPTION 'manual confirmation stop gate drift: %',v_signature;
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
 END LOOP;
END;
$patch$;

-- Unpaid WhatsApp transport is not supported until the separate approved
-- provider template contract exists. Fail explicitly before action issuance.
DO $patch$
DECLARE
 v_source text:=pg_get_functiondef('crm_private.dispatch_booking_card_once(uuid)'::regprocedure);
 v_before text:=$old$  if v_choice.outcome <> 'selected' then
    return;
  end if;$old$;
 v_after text:=$new$  if v_choice.outcome <> 'selected' then
    return;
  end if;

  IF v_card.card_kind='tattoo_manual_confirmed' AND v_choice.channel='whatsapp' THEN
    UPDATE crm_private.booking_card_channel_decisions
    SET outcome='delivery_unavailable',decided_at=now()
    WHERE booking_card_id=v_card.id;
    RETURN;
  END IF;$new$;
BEGIN
 IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
  RAISE EXCEPTION 'manual WhatsApp transport guard drift';
 END IF;
 EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;


-- In the same UPDATE which grants the Gmail lease, remember whether a manual
-- card was eligible at the claim boundary. An invalid first claim after stop
-- must not be confused with a possible provider handoff; an earlier valid
-- claim (even if its lease expired without acknowledgement) remains uncertain.
-- The old Worker uses this unchanged RPC and needs no new response fields.
DO $patch$
DECLARE
 v_source text:=pg_get_functiondef('public.claim_email_outbox(text,integer,integer)'::regprocedure);
 v_before text:=$old$        leased_by = p_worker_id,
        leased_at = now(),$old$;
 v_after text:=$new$        manual_confirmation_email_authorized_at = CASE
          WHEN o.manual_confirmation_email_authorized_at IS NULL AND EXISTS (
            SELECT 1 FROM public.email_messages m
            JOIN crm_private.booking_cards b ON b.id=m.booking_card_id
            WHERE m.id=o.email_message_id AND m.artist_id=o.artist_id
              AND b.artist_id=o.artist_id AND b.card_kind='tattoo_manual_confirmed'
              AND crm_private.manual_booking_card_send_allowed(b.id)
          ) THEN clock_timestamp()
          ELSE o.manual_confirmation_email_authorized_at END,
        leased_by = p_worker_id,
        leased_at = now(),$new$;
BEGIN
 IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
  RAISE EXCEPTION 'manual email claim evidence patch drift';
 END IF;
 EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;
