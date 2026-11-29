-- Isolated rollback-only fixtures. No real bookings, messages or Meta calls.
BEGIN;
SELECT no_plan();
SELECT is((SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
 WHERE kind IN ('booking_tattoo_cash_clean','booking_consultation_clean',
 'reminder_consultation_clean','reminder_consultation_video_clean')
 AND approval_status='UNKNOWN' AND provider_template_id IS NULL),4,
 'Clean CI never fabricates provider approvals');
SELECT ok(NOT has_function_privilege('anon','crm_private.activate_clean_whatsapp_client_copy(uuid)','EXECUTE')
 AND NOT has_function_privilege('authenticated','crm_private.activate_clean_whatsapp_client_copy(uuid)','EXECUTE')
 AND NOT has_function_privilege('service_role','crm_private.activate_clean_whatsapp_client_copy(uuid)','EXECUTE'),
 'Only the guarded database release may promote clean templates');
SELECT throws_ok($$SELECT crm_private.activate_clean_whatsapp_client_copy('a2222222-2222-4222-8222-222222222222')$$,
 '42501',NULL,'Kristina is outside the activation scope');
UPDATE crm_private.booking_card_artist_settings
 SET whatsapp_enabled=true,whatsapp_template_language='en_GB',
     whatsapp_tattoo_template_name='booking_card_tattoo_cash_v3',
     whatsapp_consultation_template_name='booking_card_consultation_v3',
     whatsapp_tattoo_template_status='APPROVED',whatsapp_consultation_template_status='APPROVED'
 WHERE artist_id='a1111111-1111-4111-8111-111111111111';
UPDATE crm_private.lifecycle_whatsapp_template_registry
 SET template_name='vishar_lifecycle_consultation_v6',template_language='en_GB',
 approval_status='APPROVED',provider_template_id='123456789123456',verified_at=now()
 WHERE artist_id='a1111111-1111-4111-8111-111111111111' AND purpose='consultation_reminder';
SELECT throws_ok($$SELECT crm_private.activate_clean_whatsapp_client_copy('a1111111-1111-4111-8111-111111111111')$$,
 'P0001','All four clean templates require fresh genuine Meta approval','No promotion before all Meta approvals');
UPDATE crm_private.whatsapp_template_proposals SET approval_status='APPROVED',
 provider_template_id=CASE kind
 WHEN 'booking_tattoo_cash_clean' THEN '123456789123461'
 WHEN 'booking_consultation_clean' THEN '123456789123462'
 WHEN 'reminder_consultation_clean' THEN '123456789123463'
 ELSE '123456789123464' END, verified_at=now(),last_failure_code=NULL
 WHERE artist_id='a1111111-1111-4111-8111-111111111111'
 AND kind IN ('booking_tattoo_cash_clean','booking_consultation_clean',
 'reminder_consultation_clean','reminder_consultation_video_clean');
UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()-interval '25 hours'
 WHERE artist_id='a1111111-1111-4111-8111-111111111111' AND kind='reminder_consultation_video_clean';
SELECT throws_ok($$SELECT crm_private.activate_clean_whatsapp_client_copy('a1111111-1111-4111-8111-111111111111')$$,
 'P0001','All four clean templates require fresh genuine Meta approval','Stale video approval blocks all promotion');
UPDATE crm_private.whatsapp_template_proposals SET verified_at=now()
 WHERE artist_id='a1111111-1111-4111-8111-111111111111' AND kind='reminder_consultation_video_clean';
SELECT is(crm_private.activate_clean_whatsapp_client_copy('a1111111-1111-4111-8111-111111111111'),
 'activated','Four fresh approvals permit atomic promotion');
SELECT is((SELECT whatsapp_tattoo_template_name FROM crm_private.booking_card_artist_settings
 WHERE artist_id='a1111111-1111-4111-8111-111111111111'),'booking_card_tattoo_cash_v4','Tattoo booking uses clean version');
SELECT is((SELECT whatsapp_consultation_template_name FROM crm_private.booking_card_artist_settings
 WHERE artist_id='a1111111-1111-4111-8111-111111111111'),'booking_card_consultation_v4','Consultation booking uses clean version');
SELECT is((SELECT template_name FROM crm_private.lifecycle_whatsapp_template_registry
 WHERE artist_id='a1111111-1111-4111-8111-111111111111' AND purpose='consultation_reminder'),
 'vishar_lifecycle_consultation_v7','In-person consultation reminder uses clean version');
SELECT is(crm_private.activate_clean_whatsapp_client_copy('a1111111-1111-4111-8111-111111111111'),
 'already_active','Repeated promotion is idempotent');
SELECT ok(strpos(pg_get_functiondef('crm_private.queue_lifecycle_whatsapp_job(uuid)'::regprocedure),
 'then ''vishar_lifecycle_consultation_video_v2'' else ''vishar_lifecycle_consultation_video_v1'' end')>0,
 'Video queue selects separate no-directions clean identity');
SELECT ok(strpos(pg_get_functiondef('public.service_resolve_whatsapp_lifecycle_payload(uuid,text)'::regprocedure),
 'reminder_consultation_video_clean')>0,'Video resolver verifies exact new proposal');
SELECT ok(strpos(pg_get_functiondef('public.service_resolve_whatsapp_booking_card_payload(uuid,text)'::regprocedure),
 'booking_consultation_clean')>0,'Booking resolver verifies new provider identity');
SELECT is((SELECT whatsapp_consultation_template_name FROM crm_private.booking_card_artist_settings
 WHERE artist_id='a2222222-2222-4222-8222-222222222222'),'booking_card_consultation_v1',
 'Kristina settings unchanged');
SELECT * FROM finish();
ROLLBACK;
