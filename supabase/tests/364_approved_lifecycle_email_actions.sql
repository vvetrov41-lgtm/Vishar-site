-- Accepted 72-hour / 24-hour / consultation reminder Email contracts.
-- Synthetic sessions exist only inside this rolled-back pgTAP transaction.
BEGIN;
SELECT no_plan();
SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);

INSERT INTO public.clients(id,full_name,email) VALUES (
  'ff201111-1111-4111-8111-111111111111',
  'Reminder Actions Client',
  'reminder-actions@example.test'
);

INSERT INTO public.projects(id,client_id,artist_id,title) VALUES (
  'ff205555-5555-4555-8555-555555555555',
  'ff201111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'Reminder actions synthetic project'
);

INSERT INTO public.sessions(
  id,client_id,artist_id,project_id,appointment_type,status,
  start_at,end_at,duration_hours,currency
) VALUES
('ff202222-2222-4222-8222-222222222222',
 'ff201111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111',
 'ff205555-5555-4555-8555-555555555555',
 'tattoo_session','confirmed',
 date_trunc('hour',now())+interval '36 days',
 date_trunc('hour',now())+interval '36 days 7 hours',7,'GBP'),
('ff203333-3333-4333-8333-333333333333',
 'ff201111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111',
 NULL,
 'in_person_consultation','confirmed',
 date_trunc('hour',now())+interval '37 days',
 date_trunc('hour',now())+interval '37 days 30 minutes',0.5,'GBP'),
('ff204444-4444-4444-8444-444444444444',
 'ff201111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111',
 NULL,
 'video_consultation','confirmed',
 date_trunc('hour',now())+interval '38 days',
 date_trunc('hour',now())+interval '38 days 30 minutes',0.5,'GBP');

CREATE TEMP TABLE action_links AS
SELECT
  'https://booking.vishartattoo.com/appointments/respond/'||repeat('a',64) AS confirm,
  'https://booking.vishartattoo.com/appointments/respond/'||repeat('b',64) AS reschedule,
  'https://booking.vishartattoo.com/appointments/respond/'||repeat('c',64) AS cancel;

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
   'ff202222-2222-4222-8222-222222222222',
   'session_reminder_72h',
   'Confirm attendance: '||confirm||E'\nNeed another time: '||reschedule
 ) AS html FROM action_links
)
SELECT ok(html LIKE '%Confirm attendance%'
  AND html LIKE '%Need another time%'
  AND html LIKE '%Preparation guide%'
  AND html NOT LIKE '%Cancel appointment%'
  AND html NOT LIKE '%I&#39;ll be there%', '72h Email has exactly the approved two actions') FROM payload;

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
   'ff202222-2222-4222-8222-222222222222',
   'session_reminder_24h',
   'Need another time: '||reschedule
 ) AS html FROM action_links
)
SELECT ok(html LIKE '%Need another time%'
  AND html LIKE '%arrival instructions%'
  AND html NOT LIKE '%Confirm attendance%'
  AND html NOT LIKE '%Cancel appointment%', '24h Email has only reschedule control') FROM payload;

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
   'ff203333-3333-4333-8333-333333333333',
   'consultation_reminder',
   'Confirm consultation: '||confirm||E'\nNeed another time: '||reschedule
 ) AS html FROM action_links
)
SELECT ok(html LIKE '%Confirm consultation%'
  AND html LIKE '%Need another time%'
  AND html LIKE '%York House%'
  AND html LIKE '%Get directions%'
  AND html LIKE '%https://maps.app.goo.gl/zfTRAJ4MXEHcHf3S6?g_st=ic%'
  AND html NOT LIKE '%16 Exhibition House%'
  AND html NOT LIKE '%Cancel appointment%', 'in-person consultation reminder has correct studio and only two actions') FROM payload;

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
   'ff204444-4444-4444-8444-444444444444',
   'consultation_reminder',
   'Confirm consultation: '||confirm||E'\nNeed another time: '||reschedule
 ) AS html FROM action_links
)
SELECT ok(html LIKE '%video call you on WhatsApp%'
  AND html NOT LIKE '%16 Exhibition House%'
  AND html NOT LIKE '%York House%'
  AND html NOT LIKE '%Get directions%'
  AND html LIKE '%Confirm consultation%', 'video consultation reminder has WhatsApp call and no street address') FROM payload;

SELECT is(
 crm_private.render_approved_lifecycle_email_html(
   'ff202222-2222-4222-8222-222222222222',
   'session_reminder_72h',
   'Confirm: https://attacker.example/a Reschedule: https://attacker.example/b'
 ),
 NULL::text,'untrusted action URLs cannot become HTML buttons'
);

SELECT is(
 crm_private.render_approved_lifecycle_email_html(
   'ff202222-2222-4222-8222-222222222222',
   'session_reminder_72h',
   (SELECT confirm||E'\n'||confirm FROM action_links)
 ),
 NULL::text,'duplicate action capabilities are refused'
);

SELECT is(
 crm_private.render_approved_lifecycle_email_html(
   'ff202222-2222-4222-8222-222222222222',
   'session_reminder_24h',
   (SELECT confirm||E'\n'||reschedule FROM action_links)
 ),
 NULL::text,'24h reminder refuses unexpected two-action shape'
);

SELECT is(
 (SELECT count(*)::integer FROM public.message_templates t
  WHERE t.artist_id IN (
    'a1111111-1111-4111-8111-111111111111',
    'a2222222-2222-4222-8222-222222222222'
  ) AND t.channel='email' AND t.locale='en'
    AND t.status='active' AND t.purpose IN (
      'session_reminder_72h','session_reminder_24h','consultation_reminder')),
 6,'all six artist-scoped reviewed Email templates are active'
);

SELECT ok(
 (SELECT count(*)=2 FROM public.message_templates t
  WHERE t.artist_id IN (
    'a1111111-1111-4111-8111-111111111111',
    'a2222222-2222-4222-8222-222222222222')
    AND t.channel='email' AND t.locale='en' AND t.status='active'
    AND t.purpose='session_reminder_24h'
    AND position('{{reschedule_link}}' in t.body)>0
    AND position('{{confirm_link}}' in t.body)=0
    AND position('{{cancel_link}}' in t.body)=0
 ),'both 24h approved Email templates omit unnecessary actions'
);

SELECT ok(
 NOT has_function_privilege('authenticated',
   'crm_private.render_approved_lifecycle_email_html(uuid,text,text)','EXECUTE')
 AND NOT has_function_privilege('anon',
   'crm_private.render_approved_lifecycle_email_html(uuid,text,text)','EXECUTE'),
 'HTML renderer is not callable by public browser roles'
);

SELECT ok(
 EXISTS (
   SELECT 1 FROM pg_trigger
   WHERE tgrelid='public.email_messages'::regclass
     AND tgname='email_messages_approved_tattoo_reminder_html'
     AND NOT tgisinternal
 ),'Tattoo reminder Email HTML decorator is installed'
);

-- Kristina's fixtures are confined to this test transaction.
UPDATE crm_private.booking_card_artist_settings
 SET email_enabled=true, appointment_start_from=null
 WHERE artist_id='a2222222-2222-4222-8222-222222222222';
INSERT INTO public.clients(id,full_name,email,workspace_id)
SELECT 'ff208888-8888-4888-8888-888888888888','Private Venue Fixture',
 'private-venue-fixture@example.test',workspace_id
 FROM public.artists WHERE id='a2222222-2222-4222-8222-222222222222';
INSERT INTO public.sessions(id,client_id,artist_id,appointment_type,status,start_at,end_at,duration_hours,currency)
VALUES
 ('ff206666-6666-4666-8666-666666666666','ff208888-8888-4888-8888-888888888888',
 'a2222222-2222-4222-8222-222222222222','in_person_consultation','confirmed',
 date_trunc('hour',now())+interval '39 days',date_trunc('hour',now())+interval '39 days 30 minutes',0.5,'GBP'),
 ('ff207777-7777-4777-8777-777777777777','ff208888-8888-4888-8888-888888888888',
 'a2222222-2222-4222-8222-222222222222','video_consultation','confirmed',
 date_trunc('hour',now())+interval '40 days',date_trunc('hour',now())+interval '40 days 30 minutes',0.5,'GBP');

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
 'ff206666-6666-4666-8666-666666666666','consultation_reminder',
 'Confirm consultation: '||confirm||E'\nNeed another time: '||reschedule) AS html FROM action_links
)
SELECT ok(html LIKE '%16 Exhibition House%' AND html NOT LIKE '%York House%'
 AND html LIKE '%Confirm consultation%' AND html LIKE '%Need another time%'
 AND position(crm_private.booking_card_html_escape(
 (SELECT arrival_guide_url FROM crm_private.booking_card_artist_settings
 WHERE artist_id='a2222222-2222-4222-8222-222222222222')) IN html)>0,
 'Kristina reminder HTML uses Private and its own arrival link') FROM payload;

WITH payload AS (
 SELECT crm_private.render_consultation_reminder_html(
 'ff206666-6666-4666-8666-666666666666', ARRAY[confirm,reschedule,cancel]) AS html FROM action_links
)
SELECT ok(html LIKE '%16 Exhibition House%' AND html NOT LIKE '%York House%'
 AND position(crm_private.booking_card_html_escape(
 (SELECT studio_map_url FROM crm_private.booking_card_artist_settings
 WHERE artist_id='a2222222-2222-4222-8222-222222222222')) IN html)>0,
 'Kristina standalone reminder HTML links to Private map') FROM payload;

WITH payload AS (
 SELECT crm_private.render_approved_lifecycle_email_html(
 'ff207777-7777-4777-8777-777777777777','consultation_reminder',
 'Confirm consultation: '||confirm||E'\nNeed another time: '||reschedule) AS html FROM action_links
)
SELECT ok(html LIKE '%video call you on WhatsApp%' AND html NOT LIKE '%Exhibition House%'
 AND html NOT LIKE '%York House%' AND html NOT LIKE '%Get directions%',
 'Kristina video reminder remains remote') FROM payload;

-- Read actual confirmation renderer without invoking a delivery.
WITH payload AS (
 SELECT r.* FROM crm_private.booking_cards b
 CROSS JOIN LATERAL crm_private.render_booking_card_email(b.id,repeat('a',64),repeat('b',64)) r
 WHERE b.session_id='ff206666-6666-4666-8666-666666666666' AND b.superseded_at IS NULL
)
SELECT ok((SELECT count(*)=1 AND coalesce(bool_and(body LIKE '%16 Exhibition House%'
 AND html_body LIKE '%16 Exhibition House%' AND body NOT LIKE '%York House%'
 AND html_body NOT LIKE '%York House%'),false) FROM payload),
 'Kristina booking confirmation text and HTML both use Private');

WITH payload AS (
 SELECT r.* FROM crm_private.booking_cards b
 CROSS JOIN LATERAL crm_private.render_booking_card_email(b.id,repeat('a',64),repeat('b',64)) r
 WHERE b.session_id='ff207777-7777-4777-8777-777777777777' AND b.superseded_at IS NULL
)
SELECT ok((SELECT count(*)=1 AND coalesce(bool_and(body NOT LIKE '%Exhibition House%'
 AND html_body NOT LIKE '%Exhibition House%' AND body NOT LIKE '%York House%'
 AND html_body NOT LIKE '%York House%'),false) FROM payload),
 'Kristina video booking confirmation has no physical studio');

SELECT * FROM finish(true);
ROLLBACK;
