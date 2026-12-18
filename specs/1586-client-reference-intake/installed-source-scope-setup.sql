\set ON_ERROR_STOP on
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values
 ('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}',true),
 ('a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production','{}',true),
 ('a1111111-1111-4111-8111-111111111111','instagram','meta_cloud_api','vladimir-instagram','{"instagram_user_id":"17840000000001590"}',true);
insert into public.communication_conversations (id,artist_id,channel,integration_key,external_contact_id)
values
 ('c1591000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700959101'),
 ('c1591000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700959102'),
 ('c1591000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','whatsapp','kristina-production','447700959103'),
 ('c1591000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','instagram','vladimir-instagram','17840000000001591'),
 ('c1591000-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700959105');
insert into auth.users(id,email) values
 ('f1591000-0000-4000-8000-000000000001','probe-dual-1591@example.test'),
 ('f1591000-0000-4000-8000-000000000002','probe-read-1591@example.test'),
 ('f1591000-0000-4000-8000-000000000003','probe-other-1591@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f1591000-0000-4000-8000-000000000001','probe-dual-1591@example.test','Synthetic Dual Manager','booking_manager',true),
 ('f1591000-0000-4000-8000-000000000002','probe-read-1591@example.test','Synthetic Read Only','booking_manager',true),
 ('f1591000-0000-4000-8000-000000000003','probe-other-1591@example.test','Synthetic Other Manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,is_active)
values
 ('f1591000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true,true),
 ('f1591000-0000-4000-8000-000000000001','a2222222-2222-4222-8222-222222222222','manager',true,true),
 ('f1591000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','read_only',false,true),
 ('f1591000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','manager',true,true);
create temporary table probe_ids(k text primary key,id uuid not null);
grant select,insert on probe_ids to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000001","role":"authenticated"}',true);
insert into probe_ids select 'client1',(public.create_client_from_communication('c1591000-0000-4000-8000-000000000001','Synthetic Reference Client One')->>'client_id')::uuid;
insert into probe_ids select 'client2',(public.create_client_from_communication('c1591000-0000-4000-8000-000000000002','Synthetic Reference Client Two')->>'client_id')::uuid;
insert into probe_ids select 'client3',(public.create_client_from_communication('c1591000-0000-4000-8000-000000000003','Synthetic Reference Client Three')->>'client_id')::uuid;
select public.link_communication_conversation_client('c1591000-0000-4000-8000-000000000004',(select id from probe_ids where k='client1'));
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,attachments,provider_message_id,media_state,media_path)
values
 ('e1591000-0000-4000-8000-000000000001','c1591000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC159101','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1591000-0000-4000-8000-000000000001.png'),
 ('e1591000-0000-4000-8000-000000000002','c1591000-0000-4000-8000-000000000004','a1111111-1111-4111-8111-111111111111','instagram','inbound','contact','received','image','[{"type":"image"}]','aWdfSYNTHETIC159102','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1591000-0000-4000-8000-000000000002.png'),
 ('e1591000-0000-4000-8000-000000000003','c1591000-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC159103','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1591000-0000-4000-8000-000000000003.png'),
 ('e1591000-0000-4000-8000-000000000004','c1591000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC159104','unavailable',null),
 ('e1591000-0000-4000-8000-000000000005','c1591000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC159105','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1591000-0000-4000-8000-000000000005.png');
insert into storage.objects(bucket_id,name) select 'communication-media',media_path from public.communication_messages where id in ('e1591000-0000-4000-8000-000000000001','e1591000-0000-4000-8000-000000000002','e1591000-0000-4000-8000-000000000003');
