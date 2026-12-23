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
      OR o.status='leased' OR o.attempt_count>0 OR EXISTS (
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
