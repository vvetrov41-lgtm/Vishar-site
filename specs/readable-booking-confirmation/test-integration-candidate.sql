CREATE FUNCTION pg_temp.setup_delivery(n int) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE a uuid:='a1111111-1111-4111-8111-111111111111'; c uuid:=md5('client')::uuid; card uuid;
BEGIN
 TRUNCATE public.integration_outbox,crm_private.booking_card_whatsapp_payloads,
   public.communication_messages,public.communication_conversations,public.clients,
   public.artists,public.artist_integrations,crm_private.booking_card_artist_settings,
   crm_private.whatsapp_template_proposals,pg_temp.readable_booking_opt_ins;
 card:=pg_temp.make_group(n,true);
 INSERT INTO public.clients VALUES(c,NULL,'+447700900001','Alex Synthetic');
 INSERT INTO public.artists VALUES(a,true,'Synthetic Artist');
 INSERT INTO public.artist_integrations VALUES(a,'whatsapp','meta_cloud_api','synthetic-route',true);
 INSERT INTO crm_private.booking_card_artist_settings VALUES(a,true,'booking_card_tattoo_cash_v4','en_GB',
   'booking_card_consultation_v4','booking_card_video_consultation_v2','APPROVED',
   'Synthetic Studio','Synthetic Address',51.5,-0.1);
 INSERT INTO crm_private.whatsapp_template_proposals VALUES
   (a,'booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','en_GB','APPROVED','10001',now(),NULL);
 RETURN card;
END $$;
CREATE FUNCTION pg_temp.opt_in(card uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE a uuid:='a1111111-1111-4111-8111-111111111111'; name text;
BEGIN
 name:=pg_temp.readable_booking_parameters(card,'Alex')->>'template_name';
 INSERT INTO crm_private.whatsapp_template_proposals VALUES
 (a,replace(name,'booking_card_tattoo','booking_tattoo'),name,'en_GB','APPROVED','10002',now(),NULL);
 INSERT INTO pg_temp.readable_booking_opt_ins VALUES(a,name,'synthetic-route','10002',true);
 RETURN name;
END $$;
CREATE FUNCTION pg_temp.enqueue(card uuid) RETURNS uuid LANGUAGE sql AS $$
 SELECT crm_private.create_booking_card_whatsapp(card,repeat('a',64),repeat('b',64))
$$;
CREATE FUNCTION pg_temp.lease(message uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE o uuid:=gen_random_uuid();
BEGIN
 INSERT INTO public.integration_outbox VALUES(o,message,'a1111111-1111-4111-8111-111111111111',md5('client')::uuid,
   'whatsapp_message','leased','test-worker',now()+interval '5 minutes');
 RETURN o;
END $$;
CREATE FUNCTION pg_temp.allowed(o uuid) RETURNS boolean LANGUAGE sql AS $$
 SELECT coalesce((SELECT delivery_allowed FROM public.service_resolve_whatsapp_booking_card_payload(o,'test-worker')),false)
$$;
DO $$
DECLARE card uuid; msg uuid; o uuid; expected text; n int; checks int:=0;
  payload jsonb; old_body text; old_params jsonb; proposal_name text; test_case text;
BEGIN
 PERFORM set_config('test.backend','yes',true);
 FOR n IN 1..12 LOOP
   card:=pg_temp.setup_delivery(n);
   expected:=pg_temp.opt_in(card);
   msg:=pg_temp.enqueue(card);
   payload:=pg_temp.readable_booking_parameters(card,'Alex');
   IF msg IS NULL OR (SELECT template_name FROM crm_private.booking_card_whatsapp_payloads WHERE booking_card_id=card) IS DISTINCT FROM expected
      OR (SELECT body_parameters FROM crm_private.booking_card_whatsapp_payloads WHERE booking_card_id=card) IS DISTINCT FROM payload->'body_parameters'
      OR (SELECT body FROM public.communication_messages WHERE id=msg) IS DISTINCT FROM payload->>'rendered_text'
      THEN RAISE EXCEPTION 'v5 enqueue mismatch %',n; END IF;
   IF pg_temp.enqueue(card) IS DISTINCT FROM msg OR (SELECT count(*) FROM public.communication_messages)<>1
      THEN RAISE EXCEPTION 'duplicate on replay %',n; END IF;
   o:=pg_temp.lease(msg);
   IF NOT pg_temp.allowed(o) THEN RAISE EXCEPTION 'approved v5 denied %',n; END IF;
   checks:=checks+1;
 END LOOP;
 -- A pre-existing v4 payload remains immutable and eligible when opting in.
 card:=pg_temp.setup_delivery(2);
 msg:=pg_temp.enqueue(card);
 IF msg IS NULL OR (SELECT template_name FROM crm_private.booking_card_whatsapp_payloads) IS DISTINCT FROM 'booking_card_tattoo_cash_v4'
 THEN RAISE EXCEPTION 'default is not v4'; END IF;
 SELECT body INTO old_body FROM public.communication_messages WHERE id=msg;
 SELECT body_parameters INTO old_params FROM crm_private.booking_card_whatsapp_payloads;
 o:=pg_temp.lease(msg);
 PERFORM pg_temp.opt_in(card);
 IF NOT pg_temp.allowed(o) OR pg_temp.enqueue(card) IS DISTINCT FROM msg OR
   (SELECT body FROM public.communication_messages WHERE id=msg) IS DISTINCT FROM old_body OR
   (SELECT body_parameters FROM crm_private.booking_card_whatsapp_payloads) IS DISTINCT FROM old_params
 THEN RAISE EXCEPTION 'queued v4 changed on opt in'; END IF; checks:=checks+1;
 -- Same predicate at enqueue: invalid approval or opt-in must preserve v4.
 FOREACH test_case IN ARRAY ARRAY['disabled','pending','rejected','paused','stale','future','wrong-id','wrong-kind','wrong-language','wrong-route','failed-readback','duplicate-route','different-arity'] LOOP
   card:=pg_temp.setup_delivery(2); proposal_name:=pg_temp.opt_in(card);
   CASE test_case
     WHEN 'disabled' THEN UPDATE pg_temp.readable_booking_opt_ins SET enabled=false;
     WHEN 'pending' THEN UPDATE crm_private.whatsapp_template_proposals SET approval_status='PENDING' WHERE template_name=proposal_name;
     WHEN 'rejected' THEN UPDATE crm_private.whatsapp_template_proposals SET approval_status='REJECTED' WHERE template_name=proposal_name;
     WHEN 'paused' THEN UPDATE crm_private.whatsapp_template_proposals SET approval_status='PAUSED' WHERE template_name=proposal_name;
     WHEN 'stale' THEN UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()-interval '24 hours' WHERE template_name=proposal_name;
     WHEN 'future' THEN UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()+interval '1 minute' WHERE template_name=proposal_name;
     WHEN 'wrong-id' THEN UPDATE crm_private.whatsapp_template_proposals SET provider_template_id='10003' WHERE template_name=proposal_name;
     WHEN 'wrong-kind' THEN UPDATE crm_private.whatsapp_template_proposals SET kind='booking_tattoo_cash_group_3_v5' WHERE template_name=proposal_name;
     WHEN 'wrong-language' THEN UPDATE crm_private.whatsapp_template_proposals SET template_language='en_US' WHERE template_name=proposal_name;
     WHEN 'wrong-route' THEN UPDATE pg_temp.readable_booking_opt_ins SET integration_key='other-route';
     WHEN 'failed-readback' THEN UPDATE crm_private.whatsapp_template_proposals SET last_failure_code='synthetic_readback_failed' WHERE template_name=proposal_name;
     WHEN 'duplicate-route' THEN INSERT INTO public.artist_integrations SELECT artist_id,integration_type,provider,'other-route',true FROM public.artist_integrations;
     WHEN 'different-arity' THEN UPDATE pg_temp.readable_booking_opt_ins SET template_name='booking_card_tattoo_cash_group_3_v5';
   END CASE;
   msg:=pg_temp.enqueue(card);
   IF test_case='duplicate-route' THEN
     IF msg IS NOT NULL THEN RAISE EXCEPTION 'ambiguous route admitted'; END IF;
   ELSIF msg IS NULL OR (SELECT template_name FROM crm_private.booking_card_whatsapp_payloads) IS DISTINCT FROM 'booking_card_tattoo_cash_v4'
   THEN RAISE EXCEPTION 'fallback failed %',test_case; END IF;
   checks:=checks+1;
 END LOOP;
 -- Revocation/tamper at send time: hold the existing queued message, never
 -- regenerate v4 or insert another communication.
 FOREACH test_case IN ARRAY ARRAY['disabled','paused','stale','future','wrong-id','wrong-route','closed-conversation','wrong-conversation-artist','wrong-conversation-client','failed-readback','settings-off','template-setting-drift','wrong-language','changed-params','changed-body','stale-session','wrong-client','expired-lease','duplicate-route','wrong-worker','sent','wrong-artist','superseded'] LOOP
   card:=pg_temp.setup_delivery(2); proposal_name:=pg_temp.opt_in(card);
   msg:=pg_temp.enqueue(card); o:=pg_temp.lease(msg);
   IF NOT pg_temp.allowed(o) THEN RAISE EXCEPTION 'setup failed %',test_case; END IF;
   CASE test_case
     WHEN 'disabled' THEN UPDATE pg_temp.readable_booking_opt_ins SET enabled=false;
     WHEN 'paused' THEN UPDATE crm_private.whatsapp_template_proposals SET approval_status='PAUSED' WHERE template_name=proposal_name;
     WHEN 'stale' THEN UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()-interval '24 hours' WHERE template_name=proposal_name;
     WHEN 'future' THEN UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()+interval '1 minute' WHERE template_name=proposal_name;
     WHEN 'wrong-id' THEN UPDATE crm_private.whatsapp_template_proposals SET provider_template_id='10003' WHERE template_name=proposal_name;
     WHEN 'wrong-route' THEN UPDATE public.communication_conversations SET integration_key='other-route';
     WHEN 'closed-conversation' THEN UPDATE public.communication_conversations SET state='closed';
     WHEN 'wrong-conversation-artist' THEN UPDATE public.communication_conversations SET artist_id=md5('other')::uuid;
     WHEN 'wrong-conversation-client' THEN UPDATE public.communication_conversations SET client_id=md5('other')::uuid;
     WHEN 'failed-readback' THEN UPDATE crm_private.whatsapp_template_proposals SET last_failure_code='synthetic_readback_failed' WHERE template_name=proposal_name;
     WHEN 'settings-off' THEN UPDATE crm_private.booking_card_artist_settings SET whatsapp_enabled=false;
     WHEN 'template-setting-drift' THEN UPDATE crm_private.booking_card_artist_settings SET whatsapp_tattoo_template_name='booking_card_tattoo_cash_v3';
     WHEN 'wrong-language' THEN UPDATE crm_private.booking_card_whatsapp_payloads SET template_language='en_US';
     WHEN 'changed-params' THEN UPDATE crm_private.booking_card_whatsapp_payloads SET body_parameters=jsonb_set(body_parameters,'{2}','"different date"');
     WHEN 'changed-body' THEN UPDATE public.communication_messages SET body='different body';
     WHEN 'stale-session' THEN UPDATE public.sessions SET calendar_version=2 WHERE id=md5('session-2')::uuid;
     WHEN 'wrong-client' THEN UPDATE public.integration_outbox SET client_id=md5('other')::uuid;
     WHEN 'expired-lease' THEN UPDATE public.integration_outbox SET lease_expires_at=now()-interval '1 second';
     WHEN 'duplicate-route' THEN INSERT INTO public.artist_integrations SELECT artist_id,integration_type,provider,'other-route',true FROM public.artist_integrations;
     WHEN 'wrong-worker' THEN UPDATE public.integration_outbox SET leased_by='other-worker';
     WHEN 'sent' THEN UPDATE public.communication_messages SET status='sent';
     WHEN 'wrong-artist' THEN UPDATE public.integration_outbox SET artist_id=md5('other-artist')::uuid;
     WHEN 'superseded' THEN UPDATE crm_private.booking_cards SET superseded_at=now() WHERE id=card;
   END CASE;
   IF pg_temp.allowed(o) OR pg_temp.enqueue(card) IS DISTINCT FROM msg OR (SELECT count(*) FROM public.communication_messages)<>1
     THEN RAISE EXCEPTION 'send-time refusal/replay failed %',test_case; END IF;
   checks:=checks+1;
 END LOOP;
 PERFORM set_config('test.backend','no',true);
 BEGIN
  PERFORM public.service_resolve_whatsapp_booking_card_payload(o,'test-worker');
  RAISE EXCEPTION 'nonbackend was admitted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 checks:=checks+1;
 RAISE NOTICE '% isolated canonical creator/resolver integration scenarios passed',checks;
END $$;
