-- Canonical pgTAP regression. All synthetic records and metadata roll back.
-- Runs after 1835_gpt_foundation_restore.sql, which restores the migrated
-- authenticated GPT grants revoked by 045_legacy_gpt_fixture_compat.sql.
-- The migration grants these two functions to no role; assert that first. The
-- grant further down exists only inside this rolled-back transaction.
begin;
-- DISPOSABLE LOCAL DATABASE ONLY. All IDs, names and image data are synthetic.

select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values
 ('f1636000-0000-4000-8000-000000000001','image-dual@example.test'),
 ('f1636000-0000-4000-8000-000000000002','image-readonly@example.test'),
 ('f1636000-0000-4000-8000-000000000003','image-other@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f1636000-0000-4000-8000-000000000001','image-dual@example.test','Synthetic dual manager','booking_manager',true),
 ('f1636000-0000-4000-8000-000000000002','image-readonly@example.test','Synthetic reader','booking_manager',true),
 ('f1636000-0000-4000-8000-000000000003','image-other@example.test','Synthetic other manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,is_active) values
 ('f1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true,true),
 ('f1636000-0000-4000-8000-000000000001','a2222222-2222-4222-8222-222222222222','manager',true,true),
 ('f1636000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','read_only',false,true),
 ('f1636000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','manager',true,true);
update crm_private.gpt_action_clients set oauth_client_id='oauth-image-synthetic',is_active=true,can_manage_crm=true,can_manage_communications=true where integration_key='vishar-unified-gpt';

insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled) values
 ('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}',true),
 ('a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production','{}',true),
 ('a1111111-1111-4111-8111-111111111111','instagram','meta_cloud_api','vladimir-instagram','{"instagram_user_id":"17840000000001636"}',true)
on conflict do nothing;
insert into public.communication_conversations(id,artist_id,channel,integration_key,external_contact_id) values
 ('c1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700961361'),
 ('c1636000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','instagram','vladimir-instagram','17840000000001637'),
 ('c1636000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','whatsapp','kristina-production','447700961363');
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,attachments,provider_message_id,media_state,media_path) values
 ('e1636000-0000-4000-8000-000000000001','c1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC163601','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1636000-0000-4000-8000-000000000001.png'),
 ('e1636000-0000-4000-8000-000000000002','c1636000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','instagram','inbound','contact','received','image','[{"type":"image"}]','aWdfSYNTHETIC163602','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1636000-0000-4000-8000-000000000002.png'),
 ('e1636000-0000-4000-8000-000000000003','c1636000-0000-4000-8000-000000000003','a2222222-2222-4222-8222-222222222222','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC163603','stored','artists/a2222222-2222-4222-8222-222222222222/messages/e1636000-0000-4000-8000-000000000003.png'),
 ('e1636000-0000-4000-8000-000000000004','c1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC163604','unavailable',null),
 ('e1636000-0000-4000-8000-000000000005','c1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','image','[{"type":"image"}]','wamid.SYNTHETIC163605','stored','artists/a1111111-1111-4111-8111-111111111111/messages/e1636000-0000-4000-8000-000000000005.png');
insert into public.clients(id,full_name,email,phone) values ('d1636000-0000-4000-8000-000000000001','Synthetic image client','image-client@example.test','+447700961364');
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id) values
 ('b1636000-0000-4000-8000-000000000001','d1636000-0000-4000-8000-000000000001','b1636000-0000-4000-8000-000000000002',repeat('c',64),'complete','Synthetic image client','image-client@example.test','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
insert into public.projects(id,client_id,enquiry_id,artist_id,title) values
 ('b1636000-0000-4000-8000-000000000003','d1636000-0000-4000-8000-000000000001','b1636000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','Synthetic image project');
insert into public.enquiry_files(id,enquiry_id,ordinal,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at) values
 ('e1636000-0000-4000-8000-000000000006','b1636000-0000-4000-8000-000000000001',0,'clients/d1636000-0000-4000-8000-000000000001/enquiries/b1636000-0000-4000-8000-000000000001/references/e1636000-0000-4000-8000-000000000006.png','image/png','png',70,'ready',now()),
 ('e1636000-0000-4000-8000-000000000007','b1636000-0000-4000-8000-000000000001',1,'clients/d1636000-0000-4000-8000-000000000001/enquiries/b1636000-0000-4000-8000-000000000001/references/e1636000-0000-4000-8000-000000000007.png','image/png','png',70,'pending',null);
insert into public.project_files(id,project_id,category,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at) values
 ('e1636000-0000-4000-8000-000000000008','b1636000-0000-4000-8000-000000000003','design','clients/d1636000-0000-4000-8000-000000000001/projects/b1636000-0000-4000-8000-000000000003/designs/e1636000-0000-4000-8000-000000000008.png','image/png','png',70,'ready',now());

-- Run inside the cloud preflight's outer transaction after its synthetic
-- fixtures and the candidate functions. Object rows here are metadata fixtures,
-- NOT real Storage byte uploads. The previous local HTTP probe proves bytes.
select no_plan();
insert into storage.objects(bucket_id,name,metadata)
select 'communication-media',m.media_path,jsonb_build_object('size',70,'mimetype','image/png')
from public.communication_messages m
where m.id in ('e1636000-0000-4000-8000-000000000001','e1636000-0000-4000-8000-000000000002','e1636000-0000-4000-8000-000000000003');
insert into storage.objects(bucket_id,name,metadata)
select 'crm-files',f.storage_path,jsonb_build_object('size',70,'mimetype','image/png')
from public.enquiry_files f where f.id in ('e1636000-0000-4000-8000-000000000006','e1636000-0000-4000-8000-000000000007');
insert into storage.objects(bucket_id,name,metadata)
select 'crm-files',f.storage_path,jsonb_build_object('size',70,'mimetype','image/png')
from public.project_files f where f.id='e1636000-0000-4000-8000-000000000008';

select ok(not has_function_privilege('anon','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE'),'resolver denies anon');
select ok(not has_function_privilege('service_role','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE'),'resolver denies service role');
select ok(not has_function_privilege('anon','public.gpt_list_conversation_images(uuid,integer)','EXECUTE'),'discovery denies anon');
select ok(not has_function_privilege('service_role','public.gpt_list_conversation_images(uuid,integer)','EXECUTE'),'discovery denies service role');
select ok(not has_function_privilege('authenticated','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE'),'resolver is dormant for actors');
select ok(not has_function_privilege('authenticated','public.gpt_list_conversation_images(uuid,integer)','EXECUTE'),'discovery is dormant for actors');
-- Behaviour is proven with a grant that only this rolled-back test holds.
grant execute on function public.gpt_resolve_private_image(text,uuid,uuid) to authenticated;
grant execute on function public.gpt_list_conversation_images(uuid,integer) to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1636000-0000-4000-8000-000000000001","client_id":"oauth-image-synthetic"}',true);
select is(public.gpt_artist_context('a1111111-1111-4111-8111-111111111111')->>'active_artist_id','a1111111-1111-4111-8111-111111111111','actor selects artist A');
select is(public.gpt_resolve_private_image('message','c1636000-0000-4000-8000-000000000001','e1636000-0000-4000-8000-000000000001')->>'mime_type','image/png','WhatsApp resolver');
select is(public.gpt_resolve_private_image('message','c1636000-0000-4000-8000-000000000002','e1636000-0000-4000-8000-000000000002')->>'bucket','communication-media','Instagram resolver');
select is(public.gpt_resolve_private_image('enquiry','b1636000-0000-4000-8000-000000000001','e1636000-0000-4000-8000-000000000006')->>'byte_size','70','enquiry resolver');
select is(public.gpt_resolve_private_image('project','b1636000-0000-4000-8000-000000000003','e1636000-0000-4000-8000-000000000008')->>'bucket','crm-files','project resolver');
select is(jsonb_array_length(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)->'images'),3,'only the three conversation image messages');
select is((select r->>'availability' from jsonb_array_elements(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)->'images') r where r->>'message_id'='e1636000-0000-4000-8000-000000000001'),'stored','stored metadata is discoverable');
select is((select r->>'availability' from jsonb_array_elements(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)->'images') r where r->>'message_id'='e1636000-0000-4000-8000-000000000005'),'unavailable','missing object is unavailable');
select is((select r->>'availability' from jsonb_array_elements(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)->'images') r where r->>'message_id'='e1636000-0000-4000-8000-000000000004'),'unavailable','unavailable source is not presented as stored');
select ok((public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',1)->>'has_more')::boolean,'limit honestly reports additional images');
select is(jsonb_array_length(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',1)->'images'),1,'limit bounds image list');
select ok((select bool_and((select array_agg(k order by k) from jsonb_object_keys(r) k)=array['availability','created_at','message_id']::text[]) from jsonb_array_elements(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)->'images') r),'no path, URL or provider internals');
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000003',20)$$,'42501',null,'cross-artist list denied even with dual membership');
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',21)$$,'22023',null,'oversized list denied');
select throws_ok($$select public.gpt_resolve_private_image('message','c1636000-0000-4000-8000-000000000002','e1636000-0000-4000-8000-000000000001')$$,'42501',null,'wrong conversation denied');
select throws_ok($$select public.gpt_resolve_private_image('enquiry','b1636000-0000-4000-8000-000000000001','e1636000-0000-4000-8000-000000000007')$$,'42501',null,'pending manifest denied');
select is(public.gpt_artist_context('a2222222-2222-4222-8222-222222222222')->>'active_artist_id','a2222222-2222-4222-8222-222222222222','actor selects artist B');
select is(jsonb_array_length(public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000003',20)->'images'),1,'second artist list works');
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)$$,'42501',null,'prior artist list denied after switch');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1636000-0000-4000-8000-000000000002","client_id":"oauth-image-synthetic"}',true);
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)$$,'42501',null,'read-only actor denied');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1636000-0000-4000-8000-000000000003","client_id":"oauth-image-synthetic"}',true);
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000001',20)$$,'42501',null,'other artist actor denied');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update crm_private.gpt_action_clients set can_manage_communications=false where integration_key='vishar-unified-gpt';
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1636000-0000-4000-8000-000000000003","client_id":"oauth-image-synthetic"}',true);
select throws_ok($$select public.gpt_list_conversation_images('c1636000-0000-4000-8000-000000000003',20)$$,'42501',null,'communication capability ceiling applies');
reset role;
select * from finish(true);

rollback;
