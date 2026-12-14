from pathlib import Path

root = Path('supabase/migrations')
def function(file, name):
    s=(root/file).read_text()
    start=s.lower().index('create or replace function '+name.lower()+'(')
    # Repository definitions use either $$ or $function$.
    body=s[start:]
    import re
    m=re.search(r'\bas\s+(\$[A-Za-z_]*\$)',body,re.I)
    end=body.index(m[1],m.end())+len(m[1])
    return body[:end]+';\n'
def replace_once(s,a,b):
    assert s.count(a)==1, a
    return s.replace(a,b)

sql="""-- #1629 email-only candidate; no data backfill or provider approval changes.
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
"""
# Exact existing definitions, minimal additions. No new public RPC.
s=function('20261103200000_video_consultation_booking_cards.sql','crm_private.booking_card_eligibility')
s=replace_once(s,"      reason := 'deposit_not_paid_for_session';","""      IF EXISTS (SELECT 1 FROM crm_private.manual_tattoo_booking_confirmations m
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
      END IF;""")
sql+=s
s=function('20261206141000_default_session_price_on_booking.sql','crm_private.schedule_appointment_without_default_price')
s=replace_once(s,'  -- Only after the session exists.',"""  IF p_status='confirmed' AND p_appointment_type='tattoo_session' THEN
    PERFORM crm_private.mark_manual_tattoo_booking_confirmation(v_appointment_id);
  END IF;

  -- Only after the session exists.""")
sql+=s
# Use a guarded definition patch for the status RPC to preserve any current changes.
sql+="""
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
"""
# Patch only the new renderer branch against the effective installed definition.
# Later migrations have artist-specific studio/consultation changes.
sql+="""
DO $patch$
DECLARE v_source text := pg_get_functiondef('crm_private.render_booking_card_email(uuid,text,text)'::regprocedure);
        v_before text := $$  ELSIF v_card.card_kind='consultation_booked' THEN$$;
        v_after text := $new$  ELSIF v_card.card_kind='tattoo_manual_confirmed' THEN
    v_title := 'Your tattoo session is booked';
    v_remaining := crm_private.booking_card_money(v_card.remaining_balance,v_card.currency);
    IF v_remaining IS NULL THEN RETURN; END IF;
    v_money_text := 'Session price: ' || v_remaining || E'\\nNo deposit has been recorded for this session.';
    v_money_html := '<p style="color:#f5f5f7;"><strong>Session price:</strong> '
      || crm_private.booking_card_html_escape(v_remaining)
      || '<br>No deposit has been recorded for this session.</p>';
    v_msg := E'Everything is confirmed. See you then!\\n\\nIf you have any questions, just message me here.';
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
"""
# The existing email template key is a routing/provenance classification, not a renderer.
# Reuse it so the immutable message + Gmail lease/route checks remain unchanged.
for signature in ['crm_private.create_booking_card_email(uuid,text,text)','crm_private.guard_booking_card_email()']:
    sql+="""
DO $patch$
DECLARE v_source text := pg_get_functiondef('SIGNATURE'::regprocedure);
        v_before text := $$    when 'tattoo_deposit_paid' then 'booking_card_tattoo'$$;
        v_after text := v_before || E'\\n' || $$    when 'tattoo_manual_confirmed' then 'booking_card_tattoo'$$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'manual card email classification patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;
""".replace('SIGNATURE',signature)
Path('specs/1629-manual-confirmation/email-candidate.sql').write_text(sql)
