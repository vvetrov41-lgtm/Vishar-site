-- Isolated disposable database, synthetic messages and existing scoped GPT reader.
\set ON_ERROR_STOP on
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}',true),
('a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production','{}',true);
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICREADER001','2026-08-15 07:00:00+00','text','ordinary synthetic message');
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICREADER002','2026-08-15 07:01:00+00','text',repeat('x',65536));
select public.record_whatsapp_inbound_message('a2222222-2222-4222-8222-222222222222','kristina-production','447700910081','wamid.SYNTHETICREADER003','2026-08-15 07:00:00+00','text',repeat('k',8192));
update public.communication_messages set created_at='2026-08-15 07:00:00+00' where provider_message_id='wamid.SYNTHETICREADER001';
update public.communication_messages set created_at='2026-08-15 07:01:00+00' where provider_message_id='wamid.SYNTHETICREADER002';
select conversation_id as long_conversation from public.communication_messages where provider_message_id='wamid.SYNTHETICREADER002' \gset
select conversation_id as foreign_conversation from public.communication_messages where provider_message_id='wamid.SYNTHETICREADER003' \gset
insert into auth.users(id,email) values ('f6011111-1111-4111-8111-111111111111','synthetic-long-reader@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values ('f6011111-1111-4111-8111-111111111111','synthetic-long-reader@example.test','Synthetic Long Reader','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
values ('f6011111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','manager',false,false,true,false,true),
('f6011111-1111-4111-8111-111111111111','a2222222-2222-4222-8222-222222222222','manager',false,false,true,false,true);
update crm_private.gpt_action_clients set oauth_client_id='oauth-gpt-inbox-test',can_manage_communications=true,can_manage_crm=true,is_active=true where integration_key='vishar-unified-gpt';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f6011111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-gpt-inbox-test"}',true);
select is(public.gpt_artist_context('a1111111-1111-4111-8111-111111111111')->>'active_artist_id','a1111111-1111-4111-8111-111111111111','active artist unchanged');
select is((select count(*) from public.gpt_list_communication_messages(:'long_conversation'::uuid,30)),1::bigint,'newest large body gets its own page');
select is((select body from public.gpt_list_communication_messages(:'long_conversation'::uuid,30)),repeat('x',65536),'65536-character body read whole');
select ok((select octet_length(jsonb_agg(to_jsonb(m))::text)<131072 from public.gpt_list_communication_messages(:'long_conversation'::uuid,30) m),'serialized whole message page below 128KiB');
select throws_ok(format('select * from public.gpt_list_communication_messages(%L::uuid,30)',:'foreign_conversation'),'42501',null,'foreign artist remains inaccessible');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICREADER004','2026-08-15 07:02:00+00','text',repeat(chr(1),16383));
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f6011111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-gpt-inbox-test"}',true);
select is((select body from public.gpt_list_communication_messages(:'long_conversation'::uuid,30)),repeat(chr(1),16383),'heavily escaped 96KiB body read whole');
select ok((select octet_length(jsonb_agg(to_jsonb(m))::text)<131072 from public.gpt_list_communication_messages(:'long_conversation'::uuid,30) m),'escaped message page below 128KiB');
reset role;
select * from finish();
rollback;
