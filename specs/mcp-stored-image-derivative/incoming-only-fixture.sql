-- Future disposable PG17.6 fixture ONLY, after incoming-only.sql is mounted.
-- No actual Storage bytes, real records/provider or production calls. All rows
-- synthetic and rolled back. No Storage DELETE or managed guard workaround.
begin;
select plan(20);
select set_config('request.jwt.claims','{"role":"service_role"}',true);

insert into public.workspaces(id,slug,display_name,workspace_type,is_active) values
 ('f5050000-0000-4000-8000-000000000001','photo-incoming-fixture-a','Synthetic A','solo',true),
 ('f5050000-0000-4000-8000-000000000002','photo-incoming-fixture-b','Synthetic B','solo',true);
insert into public.artists(id,workspace_id,slug,display_name,booking_reference_prefix,is_active) values
 ('a5050000-0000-4000-8000-000000000001','f5050000-0000-4000-8000-000000000001','photo-incoming-fixture-a','Synthetic A','PFA',true),
 ('a5050000-0000-4000-8000-000000000002','f5050000-0000-4000-8000-000000000002','photo-incoming-fixture-b','Synthetic B','PFB',true);
insert into public.clients(id,workspace_id,full_name,email,phone) values
 ('d5050000-0000-4000-8000-000000000001','f5050000-0000-4000-8000-000000000001','Synthetic A','incoming-fixture-a@example.test','+447700900505'),
 ('d5050000-0000-4000-8000-000000000002','f5050000-0000-4000-8000-000000000002','Synthetic B','incoming-fixture-b@example.test','+447700900506');
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id) values
 ('b5050000-0000-4000-8000-000000000001','d5050000-0000-4000-8000-000000000001','b5050000-0000-4000-8000-000000000011',repeat('5',64),'complete','Synthetic A','incoming-fixture-a@example.test','2026-07-29',now(),'a5050000-0000-4000-8000-000000000001'),
 ('b5050000-0000-4000-8000-000000000002','d5050000-0000-4000-8000-000000000001','b5050000-0000-4000-8000-000000000012',repeat('6',64),'complete','Synthetic A','incoming-fixture-a@example.test','2026-07-29',now(),'a5050000-0000-4000-8000-000000000001');
insert into public.enquiry_files(id,enquiry_id,ordinal,storage_path,mime_type,safe_extension,byte_size,upload_state,created_at,uploaded_at) values
 ('e5050000-0000-4000-8000-000000000001','b5050000-0000-4000-8000-000000000001',0,
  'clients/d5050000-0000-4000-8000-000000000001/enquiries/b5050000-0000-4000-8000-000000000001/references/e5050000-0000-4000-8000-000000000001.png',
  'image/png','png',1500000,'ready','2027-01-01T20:06:01Z','2027-01-01T20:06:02Z');
insert into storage.objects(id,bucket_id,name,metadata,version)
select 'c5050000-0000-4000-8000-000000000001','crm-files',f.storage_path,jsonb_build_object('size',f.byte_size,'mimetype',f.mime_type),'incoming-synthetic-v1'
from public.enquiry_files f where f.id='e5050000-0000-4000-8000-000000000001';
insert into public.crm_agent_jobs(id,artist_id,workspace_id,client_id,job_type,enquiry_id,enquiry_file_id,source_event_id,status,attempts,lease_token,lease_until,snapshot_hash)
values('b5050000-0000-4000-8000-000000000021','a5050000-0000-4000-8000-000000000001','f5050000-0000-4000-8000-000000000001','d5050000-0000-4000-8000-000000000001','analyze_reference_image','b5050000-0000-4000-8000-000000000001','e5050000-0000-4000-8000-000000000001','incoming-fixture:exact', 'processing',1,'b5050000-0000-4000-8000-000000000022',clock_timestamp()+interval '5 minutes',repeat('7',64));

create temp table incoming_expected as select public.service_prepare_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022') as original;
-- Actual service-only ACL; no broad user-token write or anonymous execution.
select ok(has_function_privilege('service_role','public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz)','EXECUTE')
  and not has_function_privilege('anon','public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz)','EXECUTE')
  and not has_function_privilege('authenticated','public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz)','EXECUTE'),'service-only execute ACL');
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select throws_ok($$select public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z')$$,'42501',null,'authenticated invocation denied');
reset role;
set local role anon;
select set_config('request.jwt.claims','{"role":"anon"}',true);
select throws_ok($$select public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z')$$,'42501',null,'anonymous invocation denied');
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z')->>'object_id','c5050000-0000-4000-8000-000000000001','exact fresh claimed job under actual service role');
reset role;
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),(select original from incoming_expected),'exact unchanged legacy identity JSON');
select ok(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022',null) is null and
 public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:05:59Z') is null and
 public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022',clock_timestamp()+interval '1 day') is null and
 public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','infinity') is null,'null/backdated/future/infinite cutoff refused');
update public.enquiry_files set created_at='2027-01-01T20:05:59Z' where id='e5050000-0000-4000-8000-000000000001';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'pre-cutoff original manifest rejected despite new upload and lease');
update public.enquiry_files set created_at='2027-01-01T20:06:01Z',uploaded_at='2027-01-01T20:05:59Z' where id='e5050000-0000-4000-8000-000000000001';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'pre-cutoff upload rejected even with fresh manifest timestamp');
update public.enquiry_files set uploaded_at='2027-01-01T20:06:02Z' where id='e5050000-0000-4000-8000-000000000001';
select ok(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000099','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z') is null and
 public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000099','2027-01-01T20:06:00Z') is null,'wrong job or lease refused');
update public.crm_agent_jobs set artist_id='a5050000-0000-4000-8000-000000000002' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'foreign artist job refused');
update public.crm_agent_jobs set artist_id='a5050000-0000-4000-8000-000000000001',client_id='d5050000-0000-4000-8000-000000000002' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'foreign client job refused');
update public.crm_agent_jobs set client_id='d5050000-0000-4000-8000-000000000001',enquiry_id='b5050000-0000-4000-8000-000000000002' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'wrong enquiry on otherwise same artist/client job refused');
update public.crm_agent_jobs set enquiry_id='b5050000-0000-4000-8000-000000000001',workspace_id='f5050000-0000-4000-8000-000000000002' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'wrong workspace on otherwise same artist/client job refused');
update public.crm_agent_jobs set workspace_id='f5050000-0000-4000-8000-000000000001',lease_until=clock_timestamp()-interval '1 second' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'expired lease refused');
update public.crm_agent_jobs set lease_until=clock_timestamp()+interval '5 minutes' where id='b5050000-0000-4000-8000-000000000021';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),(select original from incoming_expected),'restored exact job still returns same original; prepare did not modify it');
-- All prior exact registry states suppress encoding, including reserved/unknown.
insert into crm_private.enquiry_image_derivatives(image_id,original,path,sha256,byte_size,state,algorithm)
select 'e5050000-0000-4000-8000-000000000001',original,'mcp-enquiry-previews/e5050000-0000-4000-8000-000000000001/c5050000-0000-4000-8000-000000000001/jpeg-wasm-v1/'||repeat('a',64)||'.jpg',repeat('a',64),1024,'reserved','jpeg-wasm-v1' from incoming_expected;
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'existing reserved identity refused');
update crm_private.enquiry_image_derivatives set state='ready',derivative_object_id='c5050000-0000-4000-8000-000000000002',derivative_updated_at=clock_timestamp() where image_id='e5050000-0000-4000-8000-000000000001';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'existing ready identity refused');
update crm_private.enquiry_image_derivatives set state='cleanup' where image_id='e5050000-0000-4000-8000-000000000001';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'existing cleanup identity refused');
update crm_private.enquiry_image_derivatives set state='cleaned' where image_id='e5050000-0000-4000-8000-000000000001';
select is(public.service_prepare_new_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022','2027-01-01T20:06:00Z'),null::jsonb,'existing cleaned tombstone refused');
-- Existing reserve/finalize keep the original-version fence; no new read/write
-- authority beyond exact preparation. Simulated original identity change only.
update storage.objects set version='incoming-synthetic-v2' where id='c5050000-0000-4000-8000-000000000001';
select is(public.service_reserve_enquiry_derivative('b5050000-0000-4000-8000-000000000021','b5050000-0000-4000-8000-000000000022',(select original from incoming_expected),repeat('b',64),1024)->>'status','refused','changed original version rejects stale prepared identity before upload');
select * from finish();
rollback;
