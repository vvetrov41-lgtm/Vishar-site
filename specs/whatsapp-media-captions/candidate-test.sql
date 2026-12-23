-- Synthetic pgTAP candidate. Run ONLY in disposable Supabase after candidate.sql.
-- Does not send messages or touch production data; test rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions, pg_catalog;
select no_plan();

select ok(not has_function_privilege('anon',
  'public.service_record_whatsapp_media_caption(uuid,text,text,text,text,text,text)', 'EXECUTE'),
  'anon cannot set caption');
select ok(not has_function_privilege('authenticated',
  'public.service_record_whatsapp_media_caption(uuid,text,text,text,text,text,text)', 'EXECUTE'),
  'authenticated cannot set caption');
select ok(has_function_privilege('service_role',
  'public.service_record_whatsapp_media_caption(uuid,text,text,text,text,text,text)', 'EXECUTE'),
  'service_role has bounded caption grant');

select set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- Canonical migrations do not provision an enabled WhatsApp integration.
-- Keep this synthetic fixture scoped to the rollback transaction.
insert into public.artist_integrations (
  id, artist_id, integration_type, provider, integration_key,
  external_account_label, configuration, is_enabled
) values (
  'da665000-0000-4000-8000-000000000001',
  'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'meta_cloud_api', 'vladimir-production',
  'Synthetic caption test integration', '{"coexistence":true}'::jsonb, true
);

insert into public.communication_conversations
  (id, artist_id, channel, integration_key, external_contact_id)
values
  ('c6650000-0000-4000-8000-000000000001', 'a1111111-1111-4111-8111-111111111111',
   'whatsapp', 'vladimir-production', '447700900665'),
  ('c6650000-0000-4000-8000-000000000002', 'a2222222-2222-4222-8222-222222222222',
   'whatsapp', 'other-production', '447700900666'),
  -- The signed echo route is current, but this existing conversation retains
  -- the key that was active when the client was first linked.
  ('c6650000-0000-4000-8000-000000000005', 'a1111111-1111-4111-8111-111111111111',
   'whatsapp', 'legacy-production', '447700900667');

insert into public.communication_messages
  (id, conversation_id, artist_id, channel, direction, origin, status,
   message_type, attachments, provider_message_id)
values
  ('e6650000-0000-4000-8000-000000000001', 'c6650000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact',
   'received', 'video', '[]', 'wamid.SYNTHETIC665VIDEO'),
  ('e6650000-0000-4000-8000-000000000002', 'c6650000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact',
   'received', 'document', '[]', 'wamid.SYNTHETIC665DOCUMENT'),
  ('e6650000-0000-4000-8000-000000000003', 'c6650000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'provider_app',
   'sent', 'video', '[]', 'wamid.SYNTHETIC665ECHO'),
  ('e6650000-0000-4000-8000-000000000004', 'c6650000-0000-4000-8000-000000000002',
   'a2222222-2222-4222-8222-222222222222', 'whatsapp', 'inbound', 'contact',
   'received', 'video', '[]', 'wamid.SYNTHETIC665OTHER'),
  ('e6650000-0000-4000-8000-000000000005', 'c6650000-0000-4000-8000-000000000005',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'provider_app',
   'sent', 'video', '[]', 'wamid.SYNTHETIC665STALEROUTE');

select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665VIDEO', '447700900665', 'video', 'inbound', 'Placement details')->>'changed')::boolean,
  true, 'first inbound video caption updates body');
select is((select body from public.communication_messages
  where provider_message_id = 'wamid.SYNTHETIC665VIDEO'),
  'Placement details', 'video caption persisted');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665VIDEO', '447700900665', 'video', 'inbound', 'Placement details')->>'changed')::boolean,
  false, 'identical retry is idempotent');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665DOCUMENT', '447700900665', 'document', 'inbound', 'Drawing notes')->>'recorded')::boolean,
  true, 'document caption persisted');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665ECHO', '447700900665', 'video', 'outbound', 'Artist video note')->>'recorded')::boolean,
  true, 'Business-app echo caption persisted');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665STALEROUTE', '447700900667', 'video',
   'outbound', 'Stale conversation routing retained')->>'recorded')::boolean,
  true, 'outbound echo retains caption on a conversation with a legacy integration key');
select is(
  (select body from public.communication_messages
   where provider_message_id = 'wamid.SYNTHETIC665STALEROUTE'),
  'Stale conversation routing retained', 'stale-route echo caption actually stored');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665OTHER', '447700900665', 'video', 'inbound', 'Wrong artist')->>'recorded')::boolean,
  false, 'artist id cannot read or mutate another artist message');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665ECHO', '447700900665', 'video', 'inbound', 'Wrong direction')->>'recorded')::boolean,
  false, 'inbound receipt cannot mutate outgoing provider-app echo');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665ECHO', '447700900999', 'video', 'outbound',
   'Incorrect recipient')->>'reason'),
  'message_not_found', 'a reused provider ID with a mismatching contact is never ignored');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665MISSING', '447700900999', 'video', 'outbound', 'Unknown')->>'recorded')::boolean,
  false, 'ignored echo cannot create a message');
select is(
  (public.service_record_whatsapp_media_caption(
   'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
   'wamid.SYNTHETIC665MISSING', '447700900999', 'video', 'outbound', 'Unknown')->>'reason'),
  'unknown_contact', 'only an unrecorded unknown contact receives explicit ignore reason');

select throws_ok($$select public.service_record_whatsapp_media_caption(
  'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  'wamid.SYNTHETIC665VIDEO', '447700900665', 'video', 'inbound', 'Changed on replay')$$,
  '23514', null, 'different caption cannot overwrite existing');
select throws_ok($$select public.service_record_whatsapp_media_caption(
  'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  'wamid.SYNTHETIC665VIDEO', '447700900665', 'image', 'inbound', 'Wrong type')$$,
  '22023', null, 'only video/document captions are accepted');
select throws_ok($$select public.service_record_whatsapp_media_caption(
  'a1111111-1111-4111-8111-111111111111', 'wrong-production',
  'wamid.SYNTHETIC665VIDEO', '447700900665', 'video', 'inbound', 'Wrong integration')$$,
  '23503', null, 'inactive or wrong integration cannot mutate message');
select throws_ok($$select public.service_record_whatsapp_media_caption(
  'a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  'wamid.SYNTHETIC665VIDEO', '447700900665', 'video', 'inbound', repeat('x', 4097))$$,
  '22023', null, 'oversized captions are rejected');

select * from finish();
rollback;
