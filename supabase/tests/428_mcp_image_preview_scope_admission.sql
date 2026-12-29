-- Only disposable normal Supabase CI; no actual customer or provider.
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values ('f4280000-0000-4000-8000-000000000001','photo-receipt-owner@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values ('f4280000-0000-4000-8000-000000000001','photo-receipt-owner@example.test','Synthetic Owner','owner',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,is_active) values
 ('f4280000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true,true) on conflict do nothing;
update crm_private.gpt_action_clients set oauth_client_id='oauth-receipt-synthetic',is_active=true,can_manage_crm=true,can_manage_communications=true where integration_key='vishar-unified-gpt';
insert into public.clients(id,full_name,email,phone) values ('d4280000-0000-4000-8000-000000000001','Synthetic receipt client','photo-receipt@example.test','+447700900428');
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id) values
 ('b4280000-0000-4000-8000-000000000001','d4280000-0000-4000-8000-000000000001','b4280000-0000-4000-8000-000000000002',repeat('4',64),'complete','Synthetic receipt client','photo-receipt@example.test','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
insert into public.enquiry_files(id,enquiry_id,ordinal,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at) values
 ('e4280000-0000-4000-8000-000000000001','b4280000-0000-4000-8000-000000000001',0,'clients/d4280000-0000-4000-8000-000000000001/enquiries/b4280000-0000-4000-8000-000000000001/references/e4280000-0000-4000-8000-000000000001.png','image/png','png',1365301,'ready',now());
insert into storage.objects(bucket_id,name,metadata,version)
 select 'crm-files',storage_path,jsonb_build_object('size',byte_size,'mimetype',mime_type),'receipt-v1' from public.enquiry_files where id='e4280000-0000-4000-8000-000000000001';
create temporary table expected_receipt_test(expected_text text, on_digest text, expiry timestamptz);
do $$
declare x jsonb; t jsonb; r jsonb; raw text; expected text; target_sha text; token text; subject text; issued bigint; expires bigint; d text; source text:=repeat('b',40); marker text:=repeat('c',40);
begin
 select jsonb_build_object('user_id','f4280000-0000-4000-8000-000000000001','actor_profile_id','f4280000-0000-4000-8000-000000000001','oauth_client_id','oauth-receipt-synthetic','source','enquiry','parent_id',f.enquiry_id,'image_id',f.id,'object_id',o.id,'object_version',o.version,'object_updated_at',to_char(o.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'byte_size',f.byte_size,'mime_type',f.mime_type,'owner_selection_verified',true,'owner_acl_verified',true,'oauth_session_verified',true,'existing_synthetic_proved',false)
 into x from public.enquiry_files f join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path where f.id='e4280000-0000-4000-8000-000000000001';
 expected:=crm_private.image_switch_receipt_canonical(x);
 target_sha:=encode(extensions.digest(convert_to(expected,'UTF8'),'sha256'),'hex');
 issued:=floor(extract(epoch from clock_timestamp())*1000)::bigint;expires:=issued+600000;
 t:=jsonb_build_object('user_id',x->'user_id','actor_profile_id',x->'actor_profile_id','oauth_client_id',x->'oauth_client_id','source',x->'source','parent_id',x->'parent_id','image_id',x->'image_id','issuedMs',issued,'expiresMs',expires,'target_mode','owner_selected_existing','target_receipt',target_sha);
 subject:=encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(jsonb_build_array('vishar-photo-canary-scope-v1',t->>'user_id',t->>'oauth_client_id',t->>'source',t->>'parent_id',t->>'image_id')),'UTF8'),'sha256'),'hex');
 token:='{"v":1,"issuedMs":'||issued||',"expiresMs":'||expires||',"subjects":["'||subject||'"]}';
 r:=jsonb_build_object('version','00000000-0000-4000-8000-000000000004','deployment','00000000-0000-4000-8000-000000000005','annotations',jsonb_build_object('workers/tag',source,'workers/message','MCP photo owner scope on '||source||' marker '||marker,'workers/triggered_by','version_upload'),'approvalSource',source,'approvalMarker',marker,'payloadSha',encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(t),'UTF8'),'sha256'),'hex'),'token',token,'tuple',t,'priorOnReceipt',null,'sourceVersion','1b056d96-1645-47a1-b75f-618f061b5562','sourceDeployment','b2284e01-f53e-44aa-afb0-951d38d7016b');
 raw:=crm_private.image_switch_receipt_canonical(r);d:=encode(extensions.digest(convert_to(raw,'UTF8'),'sha256'),'hex');
 perform public.service_store_image_preview_switch_receipt('on',d,raw);
 insert into expected_receipt_test values(expected,d,to_timestamp((issued+500000)/1000.0));
end $$;
-- Replace version at same object/file identity after selection, before actual
-- atomic admission. Existing RPC may insert replacement but wrapper must raise.
update storage.objects set version='receipt-replaced' where bucket_id='crm-files' and name=(select storage_path from public.enquiry_files where id='e4280000-0000-4000-8000-000000000001');
grant select on expected_receipt_test to service_role;
create function pg_temp.admit_exact() returns jsonb language sql as $$
 select public.service_admit_image_preview_canary_exact(on_digest,expected_text,expiry,'review-replacement-race') from expected_receipt_test
$$;
grant execute on function pg_temp.admit_exact() to service_role;
select ok(not has_function_privilege('authenticated','public.service_admit_image_preview_canary_exact(text,text,timestamptz,text)','EXECUTE'),'browser cannot admit');
set local role service_role;
select throws_ok($$select pg_temp.admit_exact()$$,'55000','scoped admission object replaced','replacement at same file id refuses atomically');
reset role;
select is((select count(*)::int from crm_private.mcp_image_preview_canary_permit),0,'zero permits after mismatch');
select is((select count(*)::int from crm_private.mcp_image_preview_canary_event),0,'zero events after mismatch');
select is((select state from crm_private.mcp_image_preview_canary_gate),'CLOSED','gate remains CLOSED after rollback');
select * from finish();
rollback;
