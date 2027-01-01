-- Disposable local DB only, after exact draft.sql. Simulates Storage metadata;
-- no Storage API or real client data. Roll back every synthetic record.
begin;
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
  -- Simulate only Storage API metadata removal after digest verification.
  delete from storage.objects where id=late and name=p;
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
  delete from storage.objects where id=unknown and name=p;
  assert public.service_pick_enquiry_derivative_cleanup()->>'path'=p;
  c:=public.service_claim_enquiry_derivative_cleanup(p,digest);
  assert c->>'status'='claimed' and c->'object_id'='null'::jsonb;
  assert public.service_confirm_enquiry_derivative_cleanup(p,digest)->>'status'='cleaned';
  assert public.service_pick_enquiry_derivative_cleanup() is null;
  assert (select cleanup_seen_ids=array[late,unknown] from crm_private.enquiry_image_derivatives where path=p);
end $$;
rollback;
