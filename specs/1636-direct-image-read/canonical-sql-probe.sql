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
select ok(has_function_privilege('authenticated','public.gpt_list_conversation_images(uuid,integer)','EXECUTE'),'discovery allows actor role');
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
