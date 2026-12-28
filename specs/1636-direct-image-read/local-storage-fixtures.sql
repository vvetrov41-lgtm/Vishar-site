-- DISPOSABLE LOCAL DATABASE ONLY. All IDs, names and image data are synthetic.
begin;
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
 ('e1636000-0000-4000-8000-000000000006','b1636000-0000-4000-8000-000000000001',0,'clients/d1636000-0000-4000-8000-000000000001/enquiries/b1636000-0000-4000-8000-000000000001/references/e1636000-0000-4000-8000-000000000006.png','image/png','png',:image_size,'ready',now()),
 ('e1636000-0000-4000-8000-000000000007','b1636000-0000-4000-8000-000000000001',1,'clients/d1636000-0000-4000-8000-000000000001/enquiries/b1636000-0000-4000-8000-000000000001/references/e1636000-0000-4000-8000-000000000007.png','image/png','png',:image_size,'pending',null);
insert into public.project_files(id,project_id,category,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at) values
 ('e1636000-0000-4000-8000-000000000008','b1636000-0000-4000-8000-000000000003','design','clients/d1636000-0000-4000-8000-000000000001/projects/b1636000-0000-4000-8000-000000000003/designs/e1636000-0000-4000-8000-000000000008.png','image/png','png',:image_size,'ready',now());
commit;
