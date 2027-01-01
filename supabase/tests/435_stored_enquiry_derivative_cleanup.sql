-- Disposable local DB only, after exact draft.sql. Simulates Storage metadata;
-- no Storage API or real client data. Roll back every synthetic record.
begin;
select plan(8);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $$
declare
  i uuid:='f1870000-0000-4000-8000-000000000001';
  o uuid:='f1870000-0000-4000-8000-000000000002';
  late uuid:='f1870000-0000-4000-8000-000000000003';
  unknown uuid:='f1870000-0000-4000-8000-000000000004';
  digest text:=repeat('a',64);
  p text:='mcp-enquiry-previews/'||i||'/'||o||'/jpeg-wasm-v1/'||digest||'.jpg';
  c jsonb;
begin
  insert into crm_private.enquiry_image_derivatives(image_id,original,path,sha256,byte_size,state,algorithm,created_at)
  values(i,jsonb_build_object('object_id',o),p,digest,1024,'reserved','jpeg-wasm-v1',clock_timestamp()-interval '20 minutes');
  c:=public.service_claim_enquiry_derivative_cleanup(p,digest);
  assert c->>'status'='claimed' and c->'object_id'='null'::jsonb;
  assert public.service_confirm_enquiry_derivative_cleanup(p,digest)->>'status'='cleaned';
  assert public.service_pick_enquiry_derivative_cleanup() is null; -- stable absence
  insert into storage.objects(id,bucket_id,name,metadata,version)
  values(late,'crm-files',p,'{"size":1024,"mimetype":"image/jpeg"}','late-synthetic');
  assert public.service_pick_enquiry_derivative_cleanup()->>'path'=p;
  c:=public.service_claim_enquiry_derivative_cleanup(p,digest);
  assert c->>'status'='claimed' and c->>'object_id'=late::text;
  assert public.service_verify_enquiry_derivative_cleanup(p,digest,late,(c->>'updated_at')::timestamptz);
  assert public.service_claim_enquiry_derivative_cleanup(p,digest)->>'status'='refused';
  -- Model exact-path absence without deleting a managed Storage row or
  -- weakening protect_delete(): keep the synthetic row under a fixture-only
  -- different key. This is not a Storage API deletion test (060 pattern).
  update storage.objects set name=p||'.fixture-absent-late' where id=late and name=p;
  assert exists(select 1 from storage.objects where id=late and name=p||'.fixture-absent-late');
  assert public.service_confirm_enquiry_derivative_cleanup(p,digest)->>'status'='cleaned';
  assert public.service_pick_enquiry_derivative_cleanup() is null;
  insert into storage.objects(id,bucket_id,name,metadata,version)
  values(unknown,'crm-files',p,'{"size":1024,"mimetype":"image/jpeg"}','unknown-synthetic');
  c:=public.service_claim_enquiry_derivative_cleanup(p,digest);
  assert c->>'status'='claimed' and c->>'object_id'=unknown::text;
  -- A lost DELETE response cannot cause a second DELETE of the same ID.
  update crm_private.enquiry_image_derivatives set cleanup_claimed_at=clock_timestamp()-interval '20 minutes' where path=p;
  assert public.service_pick_enquiry_derivative_cleanup() is null;
  assert public.service_claim_enquiry_derivative_cleanup(p,digest)->>'status'='refused';
  assert public.service_confirm_enquiry_derivative_cleanup(p,digest)->>'status'='refused';
  update storage.objects set name=p||'.fixture-absent-unknown' where id=unknown and name=p;
  assert exists(select 1 from storage.objects where id=unknown and name=p||'.fixture-absent-unknown');
  assert public.service_pick_enquiry_derivative_cleanup()->>'path'=p;
  c:=public.service_claim_enquiry_derivative_cleanup(p,digest);
  assert c->>'status'='claimed' and c->'object_id'='null'::jsonb;
  assert public.service_confirm_enquiry_derivative_cleanup(p,digest)->>'status'='cleaned';
  assert public.service_pick_enquiry_derivative_cleanup() is null;
  assert (select cleanup_seen_ids=array[late,unknown] from crm_private.enquiry_image_derivatives where path=p);
end $$;
select pass('late upload exact identity and unknown cleanup custody');

-- Same exact original actor authorization; separate Storage SELECT policy.
insert into auth.users(id,email) values
 ('f5030000-0000-4000-8000-000000000001','stored-a@example.test'),
 ('f5030000-0000-4000-8000-000000000002','stored-b@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f5030000-0000-4000-8000-000000000001','stored-a@example.test','Synthetic A','booking_manager',true),
 ('f5030000-0000-4000-8000-000000000002','stored-b@example.test','Synthetic B','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,is_active) values
 ('f5030000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true,true),
 ('f5030000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','manager',true,true);
update crm_private.gpt_action_clients set oauth_client_id='oauth-stored-synthetic',is_active=true,can_manage_crm=true where integration_key='vishar-unified-gpt';
insert into public.clients(id,full_name,email,phone) values
 ('d5030000-0000-4000-8000-000000000001','Synthetic only','stored-client@example.test','+447700900503');
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id) values
 ('b5030000-0000-4000-8000-000000000001','d5030000-0000-4000-8000-000000000001','b5030000-0000-4000-8000-000000000002',repeat('5',64),'complete','Synthetic only','stored-client@example.test','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
insert into public.enquiry_files(id,enquiry_id,ordinal,storage_path,mime_type,safe_extension,byte_size,upload_state,uploaded_at) values
 ('e5030000-0000-4000-8000-000000000001','b5030000-0000-4000-8000-000000000001',0,'clients/d5030000-0000-4000-8000-000000000001/enquiries/b5030000-0000-4000-8000-000000000001/references/e5030000-0000-4000-8000-000000000001.png','image/png','png',1500000,'ready',now());
insert into storage.objects(id,bucket_id,name,metadata,version)
select 'c5030000-0000-4000-8000-000000000001','crm-files',f.storage_path,jsonb_build_object('size',f.byte_size,'mimetype',f.mime_type),'synthetic-v1'
from public.enquiry_files f where f.id='e5030000-0000-4000-8000-000000000001';
insert into storage.objects(id,bucket_id,name,metadata,version)
values('c5030000-0000-4000-8000-000000000002','crm-files','mcp-enquiry-previews/e5030000-0000-4000-8000-000000000001/c5030000-0000-4000-8000-000000000001/jpeg-wasm-v1/'||repeat('b',64)||'.jpg','{"size":1024,"mimetype":"image/jpeg"}','synthetic-d1');
insert into crm_private.enquiry_image_derivatives(image_id,original,path,sha256,byte_size,state,algorithm,derivative_object_id,derivative_updated_at)
select f.id,jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,'object_id',o.id,'version',o.version,'updated_at',o.updated_at,'byte_size',f.byte_size,'mime_type',f.mime_type),
 d.name,repeat('b',64),1024,'ready','jpeg-wasm-v1',d.id,d.updated_at
from public.enquiry_files f join storage.objects o on o.name=f.storage_path
join storage.objects d on d.id='c5030000-0000-4000-8000-000000000002' where f.id='e5030000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f5030000-0000-4000-8000-000000000001","client_id":"oauth-stored-synthetic"}',true);
select is(public.gpt_artist_context('a1111111-1111-4111-8111-111111111111')->>'active_artist_id','a1111111-1111-4111-8111-111111111111','actor A selected');
select is(public.gpt_resolve_stored_enquiry_derivative('enquiry','b5030000-0000-4000-8000-000000000001','e5030000-0000-4000-8000-000000000001')->>'algorithm','jpeg-wasm-v1','same actor stored derivative');
select is((select count(*)::integer from storage.objects where id='c5030000-0000-4000-8000-000000000002'),1,'same actor derivative storage visible');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f5030000-0000-4000-8000-000000000002","client_id":"oauth-stored-synthetic"}',true);
select throws_ok($$select public.gpt_resolve_stored_enquiry_derivative('enquiry','b5030000-0000-4000-8000-000000000001','e5030000-0000-4000-8000-000000000001')$$,'42501',null,'foreign actor denied');
select is((select count(*)::integer from storage.objects where id='c5030000-0000-4000-8000-000000000002'),0,'foreign actor storage denied');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update storage.objects set version='synthetic-v2' where id='c5030000-0000-4000-8000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f5030000-0000-4000-8000-000000000001","client_id":"oauth-stored-synthetic"}',true);
select throws_ok($$select public.gpt_resolve_stored_enquiry_derivative('enquiry','b5030000-0000-4000-8000-000000000001','e5030000-0000-4000-8000-000000000001')$$,'42501',null,'stale revision denied');
select is((select count(*)::integer from storage.objects where id='c5030000-0000-4000-8000-000000000002'),0,'stale derivative storage denied');
reset role;

select * from finish();
rollback;
