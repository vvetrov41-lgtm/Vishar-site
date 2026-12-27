-- #1608 owner's unified en_GB UTILITY proposal. Candidate only.
-- Run in an isolated PostgreSQL session, NEVER in production.
-- This is the paid-booking parameter formatter only, NOT a complete delivery
-- integration and NOT authorization for unpaid/manual confirmations or 72h/24h.
-- Default-off authority, provider approval, route binding, intent admission,
-- legacy payload preservation, and late-booking window tests are still required.
-- Meta name: vishar_tattoo_booking_confirmation_v1 (unregistered).
CREATE OR REPLACE FUNCTION pg_temp.readable_booking_parameters(
  p_card_id uuid, p_first_name text
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog, crm_private
AS $$
DECLARE
  a crm_private.booking_cards%ROWTYPE;
  g crm_private.booking_card_groups%ROWTYPE;
  ids uuid[];
  n integer;
  r crm_private.booking_cards%ROWTYPE;
  total numeric := 0; paid numeric := 0; due numeric := 0;
  first_due numeric; equal_due boolean := true;
  params text[];
  dates text[] := ARRAY[]::text[];
  dues numeric[] := ARRAY[]::numeric[];
  line text; balance text; rendered text; identity text;
  i integer;
  start_offset integer; end_offset integer;
  start_suffix text; end_suffix text;
BEGIN
  IF p_first_name IS NULL OR btrim(p_first_name) = ''
     OR p_first_name ~ E'[\\r\\n\\t]| {5}' THEN RETURN NULL; END IF;
  SELECT * INTO a FROM crm_private.booking_cards WHERE id=p_card_id;
  IF NOT FOUND OR a.artist_id IS DISTINCT FROM 'a1111111-1111-4111-8111-111111111111'::uuid
     OR a.superseded_at IS NOT NULL OR a.card_kind IS DISTINCT FROM 'tattoo_deposit_paid'
     OR a.currency IS NULL OR a.currency !~ '^[A-Z]{3}$' THEN RETURN NULL; END IF;

  SELECT * INTO g FROM crm_private.booking_card_groups WHERE anchor_card_id=p_card_id;
  IF FOUND THEN
    IF NOT crm_private.booking_group_card_valid(p_card_id) THEN RETURN NULL; END IF;
    SELECT array_agg(m.card_id) INTO ids
    FROM jsonb_to_recordset(g.member_snapshot) AS m(card_id uuid);
    IF cardinality(ids) NOT BETWEEN 2 AND 12 OR NOT (p_card_id=ANY(ids))
       OR (SELECT count(DISTINCT x) FROM unnest(ids) x)<>cardinality(ids) THEN RETURN NULL; END IF;
  ELSE
    ids:=ARRAY[p_card_id];
  END IF;
  n:=cardinality(ids);
  FOR r IN SELECT * FROM crm_private.booking_cards WHERE id=ANY(ids) ORDER BY start_at,id LOOP
    IF r.artist_id IS DISTINCT FROM a.artist_id OR r.client_id IS DISTINCT FROM a.client_id
       OR r.currency IS DISTINCT FROM a.currency OR r.card_kind IS DISTINCT FROM 'tattoo_deposit_paid'
       OR r.superseded_at IS NOT NULL OR r.start_at IS NULL OR r.end_at IS NULL
       OR r.start_at<=now() OR r.end_at<=r.start_at
       OR r.timezone IS NULL OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=r.timezone)
       OR r.session_price IS NULL OR r.deposit_paid IS NULL OR r.remaining_balance IS NULL
       OR r.session_price<=0 OR r.deposit_paid<=0 OR r.remaining_balance<0
       OR r.session_price<>r.deposit_paid+r.remaining_balance
       OR r.session_price<>round(r.session_price,2) OR r.deposit_paid<>round(r.deposit_paid,2)
       OR r.remaining_balance<>round(r.remaining_balance,2)
    THEN RETURN NULL; END IF;
    total:=total+r.session_price; paid:=paid+r.deposit_paid; due:=due+r.remaining_balance;
    IF first_due IS NULL THEN first_due:=r.remaining_balance;
    ELSE equal_due:=equal_due AND first_due=r.remaining_balance; END IF;
    -- A real interval can appear reversed or zero-length when the clock
    -- changes. Label both endpoints if their local UTC offsets differ.
    start_offset:=extract(epoch from ((r.start_at AT TIME ZONE r.timezone)-(r.start_at AT TIME ZONE 'UTC')))::integer;
    end_offset:=extract(epoch from ((r.end_at AT TIME ZONE r.timezone)-(r.end_at AT TIME ZONE 'UTC')))::integer;
    start_suffix:=''; end_suffix:='';
    IF start_offset<>end_offset THEN
      IF start_offset%60<>0 OR end_offset%60<>0 THEN RETURN NULL; END IF;
      start_suffix:=' (UTC'||CASE WHEN start_offset<0 THEN '-' ELSE '+' END
        ||lpad((abs(start_offset)/3600)::text,2,'0')||':'||lpad(((abs(start_offset)%3600)/60)::text,2,'0')||')';
      end_suffix:=' (UTC'||CASE WHEN end_offset<0 THEN '-' ELSE '+' END
        ||lpad((abs(end_offset)/3600)::text,2,'0')||':'||lpad(((abs(end_offset)%3600)/60)::text,2,'0')||')';
    END IF;
    line:=to_char(r.start_at AT TIME ZONE r.timezone,
      CASE WHEN n<=2 THEN 'FMDay, FMDD FMMonth YYYY, HH24:MI' ELSE 'FMDD Mon YYYY, HH24:MI' END)
      ||start_suffix|| '–' || CASE WHEN (r.end_at AT TIME ZONE r.timezone)::date<>(r.start_at AT TIME ZONE r.timezone)::date
         THEN to_char(r.end_at AT TIME ZONE r.timezone,'FMDD Mon YYYY, HH24:MI')
         ELSE to_char(r.end_at AT TIME ZONE r.timezone,'HH24:MI') END||end_suffix;
    dates:=array_append(dates,line);
    dues:=array_append(dues,r.remaining_balance);
  END LOOP;
  IF cardinality(dates)<>n OR total>999999999.99 OR paid>999999999.99 OR due>999999999.99
     THEN RETURN NULL; END IF;

  -- The provider body has exactly two variables, regardless of session count.
  -- Payment data was checked above for the paid-only card authority and is
  -- deliberately excluded from client-facing copy.
  IF n NOT BETWEEN 1 AND 12 THEN RETURN NULL; END IF;
  line:=array_to_string(dates,'; ');
  params:=ARRAY[p_first_name,line];
  rendered:='Hi '||p_first_name||E',\n\nYour tattoo booking is confirmed for:\n\n'
    ||line||E'\n\nPlease check the arrival instructions before coming.\n\nLooking forward to seeing you!';
  IF octet_length(rendered)>1024 OR
     EXISTS(SELECT 1 FROM unnest(params) x
       WHERE x IS NULL OR btrim(x)='' OR x ~ E'[\\r\\n\\t]| {5}') THEN RETURN NULL; END IF;
  identity:='vishar_tattoo_booking_confirmation_v1';
  RETURN jsonb_build_object('template_name',identity,'body_parameters',to_jsonb(params),'rendered_text',rendered);
END
$$;
