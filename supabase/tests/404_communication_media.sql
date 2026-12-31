-- Synthetic pgTAP regression for client photos and voice transcripts in
-- Messages; no live provider or production records.
begin;
select no_plan();

-- ---------------------------------------------------------------- grants
select ok(not has_table_privilege('authenticated', 'crm_private.communication_media_jobs', 'SELECT'),
  'artists cannot read provider media ids or CDN URLs from the queue');
select ok(not has_table_privilege('service_role', 'crm_private.communication_media_jobs', 'SELECT'),
  'even the service role goes through the bounded RPCs');
select ok(not has_function_privilege('authenticated',
  'public.service_queue_communication_media(uuid,text,text,text,text,text,text,text)', 'EXECUTE'),
  'browsers cannot queue media');
select ok(not has_function_privilege('anon',
  'public.service_claim_communication_media(text,integer,integer)', 'EXECUTE'),
  'anonymous callers cannot claim media sources');
select ok(not has_function_privilege('authenticated',
  'public.service_complete_communication_media(uuid,text,text,text,text,boolean)', 'EXECUTE'),
  'browsers cannot mark media stored or write transcripts');
select ok(has_function_privilege('service_role',
  'public.service_complete_communication_media(uuid,text,text,text,text,boolean)', 'EXECUTE'),
  'the service backend completes jobs');
select is((select public from storage.buckets where id = 'communication-media'), false,
  'the media bucket is private');
select ok(not exists (
  select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and policyname like 'communication_media%' and cmd <> 'SELECT'),
  'no browser write policy exists for the media bucket');

-- -------------------------------------------------------------- fixtures
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.communication_conversations
  (id, artist_id, channel, integration_key, external_contact_id)
values
  ('c4040000-0000-4000-8000-000000000001', 'a1111111-1111-4111-8111-111111111111',
   'whatsapp', 'vladimir-production', '447700900404'),
  ('c4040000-0000-4000-8000-000000000002', 'a1111111-1111-4111-8111-111111111111',
   'instagram', 'vladimir-instagram', '17840000000000404'),
  ('c4040000-0000-4000-8000-000000000003', 'a2222222-2222-4222-8222-222222222222',
   'whatsapp', 'other-production', '447700900405');

insert into public.communication_messages
  (id, conversation_id, artist_id, channel, direction, origin, status, message_type, attachments, provider_message_id, body)
values
  ('e4040000-0000-4000-8000-000000000001', 'c4040000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'image', '[{"type":"image"}]', 'wamid.SYNTHETIC404IMAGE01', null),
  ('e4040000-0000-4000-8000-000000000002', 'c4040000-0000-4000-8000-000000000002',
   'a1111111-1111-4111-8111-111111111111', 'instagram', 'inbound', 'contact', 'received',
   'audio', '[{"type":"audio"}]', 'aWdfZAG404SYNTHETICAUDIO01', null),
  ('e4040000-0000-4000-8000-000000000003', 'c4040000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'audio', '[]', 'wamid.SYNTHETIC404AUDIO01', null),
  ('e4040000-0000-4000-8000-000000000004', 'c4040000-0000-4000-8000-000000000003',
   'a2222222-2222-4222-8222-222222222222', 'whatsapp', 'inbound', 'contact', 'received',
   'image', '[{"type":"image"}]', 'wamid.SYNTHETIC404OTHER01', null),
  ('e4040000-0000-4000-8000-000000000005', 'c4040000-0000-4000-8000-000000000002',
   'a1111111-1111-4111-8111-111111111111', 'instagram', 'outbound', 'provider_app', 'sent',
   'image', '[{"type":"image"}]', 'aWdfZAG404SYNTHETICIMAGE02', null);

-- ---------------------------------------------------------------- queue
select throws_ok($$
  select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
    'instagram', 'vladimir-instagram', 'aWdfZAG404SYNTHETICIMAGE02', 'image', null,
    'https://evil.example.com/x.jpg')$$,
  '23514', null, 'an Instagram source outside the Meta CDN hosts is refused');
select throws_ok($$
  select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
    'instagram', 'vladimir-instagram', 'aWdfZAG404SYNTHETICIMAGE02', 'image', null,
    'https://x.fbcdn.net@evil.example.com/x.jpg')$$,
  '23514', null, 'userinfo tricks do not pass the host check');
select throws_ok($$
  select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
    'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404IMAGE01', 'image', null,
    'https://lookaside.fbsbx.com/x')$$,
  '22023', null, 'a WhatsApp job needs a Graph media id, not a URL');
select throws_ok($$
  select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
    'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404OTHER01', 'image', '123456789', null)$$,
  '22023', null, 'another artist''s message cannot be queued under this artist');

select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404IMAGE01', 'image', '1234567890', null)->>'queued')::boolean,
  true, 'a WhatsApp image is queued with its media id');
select is((select media_state from public.communication_messages where id = 'e4040000-0000-4000-8000-000000000001'),
  'pending', 'a queued image is pending');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404IMAGE01', 'image', '1234567890', null,
  '  Forearm, about this size  ')->>'queued')::boolean, true, 'a retry may carry the caption');
select is((select body from public.communication_messages where id = 'e4040000-0000-4000-8000-000000000001'),
  'Forearm, about this size', 'the photo caption becomes the body');
select throws_ok($$
  select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
    'instagram', 'vladimir-instagram', 'aWdfZAG404SYNTHETICAUDIO01', 'audio', null,
    'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=404', 'not a caption')$$,
  '22023', null, 'only a photo carries a caption');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404IMAGE01', 'image', '1234567890', null)->>'queued')::boolean,
  true, 'a webhook retry is idempotent');
select is((select count(*)::int from crm_private.communication_media_jobs
  where communication_message_id = 'e4040000-0000-4000-8000-000000000001'), 1, 'one job per message');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404AUDIO01', 'audio', '1234567891', null)->>'queued')::boolean,
  true, 'new WhatsApp inbound voice uses the shared queue');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'instagram', 'vladimir-instagram', 'aWdfZAG404SYNTHETICAUDIO01', 'audio', null,
  'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=404')->>'queued')::boolean,
  true, 'an Instagram voice note is queued with its CDN URL');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'instagram', 'vladimir-instagram', 'aWdfZAG404SYNTHETICIMAGE02', 'image', null,
  'https://scontent-lhr8-1.cdninstagram.com/v/t51/404.jpg?stp=dst')->>'queued')::boolean,
  true, 'an outbound Instagram image is queued');

-- Old and new webhook revisions may overlap for one provider delivery.
select is((public.service_queue_whatsapp_audio_transcription(
 'a1111111-1111-4111-8111-111111111111','vladimir-production','wamid.SYNTHETIC404AUDIO01','1234567891')->>'reason'),
 'shared_audio_queue','old webhook replay cannot create a duplicate legacy job');
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,provider_message_id)
values ('e4040000-0000-4000-8000-000000000008','c4040000-0000-4000-8000-000000000001',
 'a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','audio','wamid.SYNTHETIC404AUDIO08');
select public.service_queue_whatsapp_audio_transcription('a1111111-1111-4111-8111-111111111111',
 'vladimir-production','wamid.SYNTHETIC404AUDIO08','1234567898');
select is((public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111','whatsapp',
 'vladimir-production','wamid.SYNTHETIC404AUDIO08','audio','1234567898',null)->>'reason'),
 'legacy_whatsapp_audio_queue','new webhook replay preserves legacy job ownership');
-- ---------------------------------------------------------------- claim
create temporary table claimed on commit drop as
  select * from public.service_claim_communication_media('media-test-worker', 5, 120);
select is((select count(*)::int from claimed), 4, 'four open jobs are leased');
select ok((select media_id = '1234567890' and media_url is null from claimed
  where message_id = 'e4040000-0000-4000-8000-000000000001'), 'the worker receives the WhatsApp media id');

-- ------------------------------------------------------------- complete
select throws_ok(format($$select public.service_complete_communication_media(%L, 'other-worker',
  'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000001.jpg')$$,
  (select job_id from claimed where message_id = 'e4040000-0000-4000-8000-000000000001')),
  '23514', null, 'only the lease owner completes');
select throws_ok(format($$select public.service_complete_communication_media(%L, 'media-test-worker',
  'artists/a2222222-2222-4222-8222-222222222222/messages/e4040000-0000-4000-8000-000000000001.jpg')$$,
  (select job_id from claimed where message_id = 'e4040000-0000-4000-8000-000000000001')),
  '22023', null, 'a path under another artist is refused');
select is((public.service_complete_communication_media(
  (select job_id from claimed where message_id = 'e4040000-0000-4000-8000-000000000001'), 'media-test-worker',
  'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000001.jpg')->>'completed')::boolean,
  true, 'a stored image completes');
select ok((select media_state = 'stored'
  and media_path = 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000001.jpg'
  from public.communication_messages where id = 'e4040000-0000-4000-8000-000000000001'), 'the message names its object');
select ok((select state = 'done' and media_id is null and media_url is null
  from crm_private.communication_media_jobs where communication_message_id = 'e4040000-0000-4000-8000-000000000001'),
  'the media id is wiped when the job ends');

-- Raw voice is stored before inference; the same existing private policy
-- covers both channels and another artist's path remains unreadable.
insert into storage.objects(bucket_id,name) values
 ('communication-media','artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000002.m4a'),
 ('communication-media','artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000003.ogg');
select throws_ok(format($$select public.service_stage_communication_audio(%L,'other-worker',null)$$,
 (select job_id from claimed where message_id='e4040000-0000-4000-8000-000000000002')),'23514',null,'only the owning lease reads the audio checkpoint');
select throws_ok(format($$select public.service_stage_communication_audio(%L,'media-test-worker',
 'artists/a2222222-2222-4222-8222-222222222222/messages/e4040000-0000-4000-8000-000000000002.m4a')$$,
 (select job_id from claimed where message_id='e4040000-0000-4000-8000-000000000002')),'22023',null,'cross-artist audio path refused');
select is((public.service_stage_communication_audio(
 (select job_id from claimed where message_id='e4040000-0000-4000-8000-000000000002'),'media-test-worker',
 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000002.m4a')->>'media_path'),
 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000002.m4a','IG original durable checkpoint');
select is((public.service_stage_communication_audio(
 (select job_id from claimed where message_id='e4040000-0000-4000-8000-000000000003'),'media-test-worker',
 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000003.ogg')->>'media_path'),
 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000003.ogg','WA original durable checkpoint');
select is((public.service_complete_communication_media(
 (select job_id from claimed where message_id='e4040000-0000-4000-8000-000000000003'),'media-test-worker',
 null,'Да, спасибо')->>'completed')::boolean,true,'WA completes using the shared queue');
select ok((select media_state='stored' and body='Да, спасибо' from public.communication_messages where id='e4040000-0000-4000-8000-000000000003'),'Russian transcript and playable original are both saved');

select is((public.service_complete_communication_media(
  (select job_id from claimed where message_id = 'e4040000-0000-4000-8000-000000000002'), 'media-test-worker',
  null, '  Can we move to Friday?  ')->>'completed')::boolean, true, 'a voice transcript completes');
select is((select body from public.communication_messages where id = 'e4040000-0000-4000-8000-000000000002'),
  'Can we move to Friday?', 'the transcript becomes the body');

select is((public.service_complete_communication_media(
  (select job_id from claimed where message_id = 'e4040000-0000-4000-8000-000000000005'), 'media-test-worker',
  null, null, 'media_too_large', false)->>'final')::boolean, true, 'a non-retryable error ends the job');
select ok((select media_state = 'unavailable' and media_path is null
  from public.communication_messages where id = 'e4040000-0000-4000-8000-000000000005'),
  'a failed image becomes unavailable and keeps its chip');

select throws_ok($$update public.communication_messages set media_state = 'stored'
  where id = 'e4040000-0000-4000-8000-000000000005'$$,
  '23514', null, 'stored without a path breaks the row constraint');

-- --------------------------------------------------------------- expiry
insert into public.communication_messages
  (id, conversation_id, artist_id, channel, direction, origin, status, message_type, attachments, provider_message_id)
values ('e4040000-0000-4000-8000-000000000006', 'c4040000-0000-4000-8000-000000000001',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'image', '[{"type":"image"}]', 'wamid.SYNTHETIC404IMAGE06');
select public.service_queue_communication_media('a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'vladimir-production', 'wamid.SYNTHETIC404IMAGE06', 'image', '1234567896', null);
update crm_private.communication_media_jobs set created_at = now() - interval '8 days'
  where communication_message_id = 'e4040000-0000-4000-8000-000000000006';
select is((select count(*)::int from public.service_claim_communication_media('media-test-worker', 5, 120)), 0,
  'an expired job is not leased');
select ok((select j.state = 'failed' and j.media_id is null and m.media_state = 'unavailable'
  from crm_private.communication_media_jobs j join public.communication_messages m on m.id = j.communication_message_id
  where j.communication_message_id = 'e4040000-0000-4000-8000-000000000006'),
  'an expired job is wiped and its image marked unavailable');

-- ---------------------------------------------------------- storage read
insert into storage.objects (bucket_id, name) values
  ('communication-media', 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000001.jpg'),
  ('communication-media', 'artists/a1111111-1111-4111-8111-111111111111/messages/e4040000-0000-4000-8000-000000000099.jpg');

insert into auth.users(id, email) values
  ('f4040000-0000-4000-8000-000000000001', 'media-manager-404@example.test'),
  ('f4040000-0000-4000-8000-000000000002', 'media-other-404@example.test');
insert into public.profiles(id, email, role, is_active) values
  ('f4040000-0000-4000-8000-000000000001', 'media-manager-404@example.test', 'booking_manager', true),
  ('f4040000-0000-4000-8000-000000000002', 'media-other-404@example.test', 'booking_manager', true);
insert into public.artist_memberships(profile_id, artist_id, access_level, can_manage_sessions, can_manage_integrations, is_active)
values
  ('f4040000-0000-4000-8000-000000000001', 'a1111111-1111-4111-8111-111111111111', 'manager', true, false, true),
  ('f4040000-0000-4000-8000-000000000002', 'a2222222-2222-4222-8222-222222222222', 'manager', true, false, true);

select set_config('request.jwt.claims',
  '{"sub":"f4040000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from storage.objects where bucket_id = 'communication-media'), 3,
  'the artist''s manager reads only the stored photo and both voice messages');
select throws_ok($$insert into storage.objects (bucket_id, name) values
  ('communication-media', 'artists/a1111111-1111-4111-8111-111111111111/messages/x.jpg')$$,
  '42501', null, 'a browser cannot upload into the media bucket');
reset role;

select set_config('request.jwt.claims',
  '{"sub":"f4040000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from storage.objects where bucket_id = 'communication-media'), 0,
  'another artist''s manager cannot read the photo');
reset role;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
select is((select count(*)::int from storage.objects where bucket_id = 'communication-media'), 0,
  'anonymous callers read nothing');
reset role;

select * from finish(true);
rollback;
