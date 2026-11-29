-- Meta reviews happen asynchronously; this test only inspects the staged contract.
-- It never creates a production booking, sends WhatsApp or calls Meta.
BEGIN;
SELECT no_plan();
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
SET LOCAL ROLE service_role;
SELECT lives_ok(
 $$SELECT * FROM public.service_claim_whatsapp_template_proposals(8)$$,
 'Backend claim registers the 12 approved-design proposals without Meta sends'
);
SELECT lives_ok(
 $$SELECT * FROM public.service_claim_whatsapp_template_proposals(8)$$,
 'Periodic Meta proposal maintenance is idempotent and cannot create duplicate rows'
);
RESET ROLE;

SELECT is(
 (SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
  WHERE artist_id IN (
    'a1111111-1111-4111-8111-111111111111',
    'a2222222-2222-4222-8222-222222222222'
  ) AND kind NOT IN ('booking_tattoo_cash','reminder_24h_clean','reminder_72h_cash','booking_tattoo_cash_clean','booking_consultation_clean','reminder_consultation_clean','reminder_consultation_video_clean')),18,
 'Twelve original proposals, four reviewed buttons, and two York House proposals'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
  WHERE approval_status='UNKNOWN' AND provider_template_id IS NULL
    AND kind NOT IN ('booking_tattoo_cash','reminder_24h_clean','reminder_72h_cash','booking_tattoo_cash_clean','booking_consultation_clean','reminder_consultation_clean','reminder_consultation_video_clean')),18,
 'All original eighteen proposals begin without invented Meta approval'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
   WHERE artist_id='a1111111-1111-4111-8111-111111111111'
     AND kind='reminder_24h_clean'
     AND template_name='vishar_lifecycle_reminder_24h_v5'
     AND template_language='en_GB'
     AND approval_status='UNKNOWN'
     AND provider_template_id IS NULL),1,
 'New Vladimir 24h copy remains an unapproved Meta candidate, not an active send'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
   WHERE kind IN ('reminder_72h','reminder_24h','reminder_consultation')),6,
 'Both artists have three reminder proposals'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.booking_card_artist_settings
   WHERE whatsapp_tattoo_template_name='booking_card_tattoo_v2'
      OR whatsapp_consultation_template_name='booking_card_consultation_v2'
      OR whatsapp_video_template_name='booking_card_video_consultation_v2'),0,
 'The migration does not promote reviewed booking templates to the live send settings'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.booking_card_artist_settings
   WHERE artist_id='a2222222-2222-4222-8222-222222222222'
     AND NOT whatsapp_enabled),1,
 'Kristina remains disabled until provider-approved coexistence'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.lifecycle_whatsapp_template_registry
   WHERE template_name IN (
     'vishar_lifecycle_reminder_72h_v3',
     'vishar_lifecycle_reminder_24h_v3',
     'vishar_lifecycle_consultation_v4'
   )),0,
 'No new WhatsApp reminder template is promoted to the live registry before Meta approval'
);

SET LOCAL ROLE authenticated;
SELECT throws_ok(
 $$SELECT * FROM public.service_claim_whatsapp_template_proposals(6)$$,
 '42501',NULL,
 'Unprivileged clients cannot claim outbound Meta template provisioning'
);
SELECT throws_ok(
 $$SELECT public.service_record_whatsapp_template_proposal(
   'a1111111-1111-4111-8111-111111111111','booking_tattoo',
   'booking_card_tattoo_v2','APPROVED','12345678901234',NULL)$$,
 '42501',NULL,
 'Clients cannot forge Meta approval status'
);
RESET ROLE;

SELECT ok(
 NOT has_function_privilege('anon',
   'public.service_claim_whatsapp_template_proposals(integer)','EXECUTE')
 AND NOT has_function_privilege('authenticated',
   'public.service_record_whatsapp_template_proposal(uuid,text,text,text,text,text)','EXECUTE'),
 'Meta proposal maintenance RPCs are unavailable to browser roles'
);

SELECT is(
 (SELECT count(*)::integer FROM crm_private.whatsapp_template_proposals
  WHERE artist_id='a1111111-1111-4111-8111-111111111111'
    AND (kind,template_name) IN (
      ('booking_tattoo_cash_clean','booking_card_tattoo_cash_v4'),
      ('booking_consultation_clean','booking_card_consultation_v4'),
      ('reminder_consultation_clean','vishar_lifecycle_consultation_v7'),
      ('reminder_consultation_video_clean','vishar_lifecycle_consultation_video_v2'))
    AND template_language='en_GB' AND approval_status='UNKNOWN'
    AND provider_template_id IS NULL AND verified_at IS NULL),4,
 'Four clean client-facing copy proposals start without Meta approval'
);
SELECT is(
 (SELECT count(*)::integer FROM crm_private.booking_card_artist_settings
   WHERE whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4'
      OR whatsapp_consultation_template_name='booking_card_consultation_v4'),0,
 'Clean booking proposals are not active'
);
SELECT is(
 (SELECT count(*)::integer FROM crm_private.lifecycle_whatsapp_template_registry
   WHERE template_name IN ('vishar_lifecycle_consultation_v7','vishar_lifecycle_consultation_video_v2')),0,
 'Clean consultation reminder proposals are not active'
);
SELECT * FROM finish(true);
ROLLBACK;
