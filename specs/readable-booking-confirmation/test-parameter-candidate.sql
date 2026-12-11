CREATE FUNCTION pg_temp.make_group(n int, uneven boolean DEFAULT false) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  a uuid:='a1111111-1111-4111-8111-111111111111';
  c uuid:=md5('client')::uuid;
  g uuid:=md5('group')::uuid;
  pay uuid:=md5('payment')::uuid;
BEGIN
  TRUNCATE crm_private.booking_card_groups,crm_private.booking_cards,public.sessions,public.session_deposit_group_members,public.session_deposit_groups,public.payment_requests;
  INSERT INTO crm_private.booking_cards
  SELECT md5('card-'||i)::uuid,md5('session-'||i)::uuid,a,c,'tattoo_deposit_paid',NULL,1,
     timestamptz '2030-07-01 09:00+00'+(i-1)*interval '1 day',
     timestamptz '2030-07-01 16:00+00'+(i-1)*interval '1 day',
     'Europe/London','GBP',900,CASE WHEN uneven THEN 200+i ELSE 200 END,
     CASE WHEN uneven THEN 700-i ELSE 700 END
  FROM generate_series(1,n) i;
  INSERT INTO public.sessions SELECT session_id,artist_id,client_id,'confirmed',start_at,end_at,calendar_version FROM crm_private.booking_cards;
  IF n>1 THEN
    INSERT INTO public.payment_requests VALUES(pay,'paid');
    INSERT INTO public.session_deposit_groups VALUES(g,pay,n,a,c);
    INSERT INTO public.session_deposit_group_members SELECT g,session_id,NULL FROM crm_private.booking_cards;
    INSERT INTO crm_private.booking_card_groups
      SELECT g,md5('card-1')::uuid,jsonb_agg(jsonb_build_object(
        'session_id',session_id,'card_id',id,'calendar_version',calendar_version,
        'start_at',start_at,'end_at',end_at) ORDER BY start_at DESC)
      FROM crm_private.booking_cards;
  END IF;
  RETURN md5('card-1')::uuid;
END $$;
CREATE TEMP TABLE candidate_previews(scenario text PRIMARY KEY,payload jsonb NOT NULL);
DO $$
DECLARE n int; a uuid; p jsonb; uneven boolean; checks int:=0;
BEGIN
  FOR n IN 1..12 LOOP
    FOREACH uneven IN ARRAY ARRAY[false,true] LOOP
      a:=pg_temp.make_group(n,uneven);
      p:=pg_temp.readable_booking_parameters(a,'Alex');
      IF p IS NULL OR jsonb_array_length(p->'body_parameters')<>n+4
        OR p->'body_parameters'->>(n+1) IS DISTINCT FROM crm_private.booking_card_money(900*n,'GBP')
        OR p->'body_parameters'->>(n+2) IS DISTINCT FROM crm_private.booking_card_money(200*n+CASE WHEN uneven THEN n*(n+1)/2 ELSE 0 END,'GBP')
        OR p->'body_parameters'->>1 NOT LIKE '%10:00–17:00%'
        OR p->'body_parameters'->>1 NOT LIKE '%1 Jul%' AND n>2
        OR octet_length(p->>'rendered_text')>1024
      THEN RAISE EXCEPTION 'invalid cardinality/totals/time n=% unequal=% payload=%',n,uneven,p; END IF;
      IF n>1 AND uneven THEN
        IF p->'body_parameters'->>1 NOT LIKE '%£699 due)%'
          OR p->'body_parameters'->>(n) NOT LIKE '%£'||(700-n)||' due)%'
          OR p->'body_parameters'->>(n+3) IS DISTINCT FROM crm_private.booking_card_money(700*n-n*(n+1)/2,'GBP')
        THEN RAISE EXCEPTION 'unequal balance not preserved n=%',n; END IF;
      ELSIF n>1 THEN
        IF p->'body_parameters'->>(n+3) IS DISTINCT FROM crm_private.booking_card_money(700*n,'GBP')||' (£700 per session)'
        THEN RAISE EXCEPTION 'equal balance not preserved n=%',n; END IF;
      END IF;
      INSERT INTO candidate_previews VALUES(n||'-'||uneven,p);
      checks:=checks+1;
    END LOOP;
  END LOOP;
  a:=pg_temp.make_group(1);
  UPDATE crm_private.booking_cards SET deposit_paid=900,remaining_balance=0;
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>4 IS DISTINCT FROM '£0' THEN RAISE EXCEPTION 'zero due'; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET session_price=900.50,deposit_paid=200.25,remaining_balance=700.25;
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>2 IS DISTINCT FROM '£900.50' OR p->'body_parameters'->>4 IS DISTINCT FROM '£700.25' THEN RAISE EXCEPTION 'decimal money'; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET currency='EUR';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>4 IS DISTINCT FROM '700.25 EUR' THEN RAISE EXCEPTION 'currency'; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET start_at='2030-01-05 10:00+00',end_at='2030-01-05 17:00+00';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>1 IS DISTINCT FROM 'Saturday, 5 January 2030, 10:00–17:00' THEN RAISE EXCEPTION 'winter timezone: %',p; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET end_at='2030-01-06 01:00+00';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>1 NOT LIKE '%–6 Jan 2030, 01:00' THEN RAISE EXCEPTION 'overnight date'; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET start_at='2030-10-27 00:45+00',end_at='2030-10-27 01:15+00';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>1 IS DISTINCT FROM 'Sunday, 27 October 2030, 01:45 (UTC+01:00)–01:15 (UTC+00:00)' THEN RAISE EXCEPTION 'repeated autumn hour: %',p; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET start_at='2030-10-27 00:30+00',end_at='2030-10-27 01:30+00';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>1 IS DISTINCT FROM 'Sunday, 27 October 2030, 01:30 (UTC+01:00)–01:30 (UTC+00:00)' THEN RAISE EXCEPTION 'equal autumn wall times: %',p; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET start_at='2030-03-31 00:30+00',end_at='2030-03-31 01:30+00';
  p:=pg_temp.readable_booking_parameters(a,'Alex');
  IF p->'body_parameters'->>1 IS DISTINCT FROM 'Sunday, 31 March 2030, 00:30 (UTC+00:00)–02:30 (UTC+01:00)' THEN RAISE EXCEPTION 'spring offset: %',p; END IF; checks:=checks+1;
  IF pg_temp.readable_booking_parameters(a,E'Alex\nSmith') IS NOT NULL THEN RAISE EXCEPTION 'invalid newline'; END IF; checks:=checks+1;
  IF pg_temp.readable_booking_parameters(a,'Alex     Smith') IS NOT NULL THEN RAISE EXCEPTION 'invalid spaces'; END IF; checks:=checks+1;
  IF pg_temp.readable_booking_parameters(a,repeat('A',1024)) IS NOT NULL THEN RAISE EXCEPTION 'overlong rendering'; END IF; checks:=checks+1;
  UPDATE crm_private.booking_cards SET remaining_balance=1;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'inconsistent money'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(2);
  UPDATE crm_private.booking_cards SET currency='USD' WHERE id<>a;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'mixed currencies'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(2);
  UPDATE public.sessions SET calendar_version=2 WHERE id=md5('session-2')::uuid;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'stale group'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(2);
  UPDATE crm_private.booking_cards SET artist_id=md5('other-artist')::uuid WHERE id<>a;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'cross-artist member'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(2);
  UPDATE crm_private.booking_cards SET client_id=md5('other-client')::uuid WHERE id<>a;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'cross-client member'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(2);
  UPDATE crm_private.booking_card_groups SET member_snapshot=jsonb_build_array(member_snapshot->0,member_snapshot->0);
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'duplicate snapshot'; END IF; checks:=checks+1;
  a:=pg_temp.make_group(1);
  UPDATE crm_private.booking_cards SET artist_id=md5('other-artist')::uuid;
  IF pg_temp.readable_booking_parameters(a,'Alex') IS NOT NULL THEN RAISE EXCEPTION 'wrong artist'; END IF; checks:=checks+1;
  RAISE NOTICE '% SQL scenarios passed',checks;
END $$;
SELECT jsonb_build_object('scenario',scenario,'payload',payload) FROM candidate_previews ORDER BY scenario;
