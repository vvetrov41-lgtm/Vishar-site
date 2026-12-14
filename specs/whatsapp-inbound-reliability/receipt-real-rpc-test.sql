\set ON_ERROR_STOP on
select set_config('request.jwt.claims','{"role":"service_role"}',false);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,is_enabled)
values ('da111111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production',true),
       ('da222222-2222-4222-8222-222222222222','a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production',true);
insert into wa_candidate.routes values
 ('66666666-6666-4666-8666-666666666666','a1111111-1111-4111-8111-111111111111',true),
 ('77777777-7777-4777-8777-777777777777','a2222222-2222-4222-8222-222222222222',true);
insert into wa_candidate.real_routes values
 ('66666666-6666-4666-8666-666666666666','da111111-1111-4111-8111-111111111111'),
 ('77777777-7777-4777-8777-777777777777','da222222-2222-4222-8222-222222222222');
create function pg_temp.check_ok(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
select pg_temp.check_ok(not has_function_privilege('authenticated','wa_candidate.process_real(uuid,bigint,bigint)','EXECUTE'),'authenticated cannot process real adapter');
select wa_candidate.capture('66666666-6666-4666-8666-666666666666','[{"from":"447700910010","id":"wamid.SYNTHETICREAL0001","timestamp":"1786777200","type":"text","text":{"body":"synthetic receipt"}}]');
select * from wa_candidate.claim('66666666-6666-4666-8666-666666666666') \gset r_
set role wa_candidate_backend;
select wa_candidate.process_real('66666666-6666-4666-8666-666666666666',:r_receipt_id,:r_fence) as result \gset
reset role;
select pg_temp.check_ok(:'result'='committed','real inbound RPC committed');
select pg_temp.check_ok((select count(*)=1 from public.communication_messages where provider_message_id='wamid.SYNTHETICREAL0001' and artist_id='a1111111-1111-4111-8111-111111111111'),'real canonical inbound exists');
select pg_temp.check_ok((select count(*)=1 from public.whatsapp_messages where provider_message_id='wamid.SYNTHETICREAL0001'),'legacy readback exists');
select pg_temp.check_ok((select payload is null and state='committed' from wa_candidate.receipts where id=:r_receipt_id),'receipt payload erased only after canonical write');
select wa_candidate.capture('66666666-6666-4666-8666-666666666666','[{"from":"447700910010","id":"wamid.SYNTHETICREAL0001","timestamp":"1786777200","type":"text","text":{"body":"synthetic receipt"},"metadata":1}]');
select * from wa_candidate.claim('66666666-6666-4666-8666-666666666666') \gset d_
select pg_temp.check_ok(wa_candidate.process_real('66666666-6666-4666-8666-666666666666',:d_receipt_id,:d_fence)='committed','real duplicate metadata accepted');
select pg_temp.check_ok((select count(*)=1 from public.communication_messages where provider_message_id='wamid.SYNTHETICREAL0001'),'real duplicate did not insert');
select wa_candidate.capture('66666666-6666-4666-8666-666666666666','[{"from":"447700910010","id":"wamid.SYNTHETICREAL0001","timestamp":"1786777300","type":"text","text":{"body":"conflict"}}]');
select * from wa_candidate.claim('66666666-6666-4666-8666-666666666666') \gset c_
select pg_temp.check_ok(wa_candidate.process_real('66666666-6666-4666-8666-666666666666',:c_receipt_id,:c_fence)='quarantine','real conflicting content quarantined');
select pg_temp.check_ok((select body='synthetic receipt' from public.communication_messages where provider_message_id='wamid.SYNTHETICREAL0001'),'real original body preserved');
select pg_temp.check_ok((select last_inbound_at=to_timestamp(1786777200) from public.communication_conversations where external_contact_id='447700910010'),'conflicting replay did not advance conversation timestamp');
select wa_candidate.capture('77777777-7777-4777-8777-777777777777','[{"from":"447700910010","id":"wamid.SYNTHETICREAL0001","timestamp":"1786777200","type":"text","text":{"body":"other artist"}}]');
select * from wa_candidate.claim('77777777-7777-4777-8777-777777777777') \gset k_
select pg_temp.check_ok(wa_candidate.process_real('77777777-7777-4777-8777-777777777777',:k_receipt_id,:k_fence)='committed','same provider ID independent artist');
select pg_temp.check_ok((select count(*)=2 from public.communication_messages where provider_message_id='wamid.SYNTHETICREAL0001'),'provider identity artist scoped');
select wa_candidate.capture('66666666-6666-4666-8666-666666666666','[{"from":"447700910010","id":"wamid.SYNTHETICREALAUDIO1","timestamp":"1786777400","type":"audio","audio":{"id":"123456789012"}}]');
select * from wa_candidate.claim('66666666-6666-4666-8666-666666666666') \gset a_
select pg_temp.check_ok(wa_candidate.process_real('66666666-6666-4666-8666-666666666666',:a_receipt_id,:a_fence)='committed','real audio and queue commit');
select pg_temp.check_ok((select count(*)=1 from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICREALAUDIO1'),'one actual audio job');
-- Force an actual downstream queue failure; trigger only on isolated DB.
create function wa_candidate.test_audio_failure() returns trigger language plpgsql as $$
begin raise exception 'synthetic downstream failure' using errcode='40001'; end $$;
create trigger wa_proof_audio_failure before insert on crm_private.whatsapp_audio_transcription_jobs
for each row execute function wa_candidate.test_audio_failure();
select wa_candidate.capture('66666666-6666-4666-8666-666666666666','[{"from":"447700910010","id":"wamid.SYNTHETICREALAUDIO2","timestamp":"1786777500","type":"audio","audio":{"id":"123456789013"}}]');
select * from wa_candidate.claim('66666666-6666-4666-8666-666666666666') \gset x_
select set_config('wa.test_id',:'x_receipt_id',false),set_config('wa.test_fence',:'x_fence',false);
do $$ begin
  perform wa_candidate.process_real('66666666-6666-4666-8666-666666666666',current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
  raise exception 'FAIL downstream failure ignored';
exception when serialization_failure then raise notice 'PASS: real audio queue failure rolled back'; end $$;
select pg_temp.check_ok((select count(*)=0 from public.communication_messages where provider_message_id='wamid.SYNTHETICREALAUDIO2'),'real message rolled back with queue failure');
select pg_temp.check_ok((select state='leased' and payload is not null from wa_candidate.receipts where id=:x_receipt_id),'failed real event preserved');
drop trigger wa_proof_audio_failure on crm_private.whatsapp_audio_transcription_jobs;
select pg_temp.check_ok(wa_candidate.process_real('66666666-6666-4666-8666-666666666666',:x_receipt_id,:x_fence)='committed','real replay succeeds after queue recovery');
select pg_temp.check_ok((select count(*)=1 from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICREALAUDIO2'),'recovered audio creates exactly one job');
