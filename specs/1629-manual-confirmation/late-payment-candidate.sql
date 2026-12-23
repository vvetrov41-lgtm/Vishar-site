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

-- Existing manual receipt sync deliberately excludes all existing cards.
-- A current manual confirmation is the precise exception, so settled
-- actual ledger facts can supersede stale zero-deposit snapshots.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('public.record_session_receipt(uuid,uuid,text,numeric,text,timestamptz)'::regprocedure);
  v_before text:=$old$  if v_fresh_deposit_card
     and v_request.policy_snapshot->>'origin' = 'manual_session_receipt'$old$;
  v_after text:=$new$  if (v_fresh_deposit_card OR (
       p_purpose='deposit' AND v_session.status='confirmed'
       AND v_session.appointment_type='tattoo_session' AND v_session.start_at>clock_timestamp()
       AND EXISTS (SELECT 1 FROM crm_private.booking_cards b
         WHERE b.session_id=p_session_id AND b.card_kind='tattoo_manual_confirmed' AND b.superseded_at IS NULL)))
     and v_request.policy_snapshot->>'origin' = 'manual_session_receipt'$new$;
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
