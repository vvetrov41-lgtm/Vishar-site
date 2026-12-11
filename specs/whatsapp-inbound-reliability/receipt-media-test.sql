\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
-- Local helper only, no production or provider access.
create function pg_temp.ingest(item jsonb) returns text language plpgsql as $$
declare r uuid:='77777777-7777-4777-8777-777777777777'; p record; c record;
begin
 perform wa_candidate.gateway_capture(r,1,repeat('2',64),'200000000002','100000000002',
 jsonb_build_array(jsonb_build_object('kind','signed_change_v1','change',jsonb_build_object('field','messages',
 'value',jsonb_build_object('metadata',jsonb_build_object('phone_number_id','100000000002'),'messages',jsonb_build_array(item))))));
 select * into strict p from wa_candidate.gateway_claim(r,1,repeat('2',64));
 if wa_candidate.gateway_process(r,1,repeat('2',64),p.receipt_id,p.fence)<>'transferred' then raise exception 'parent transfer failed'; end if;
 select * into strict c from wa_candidate.gateway_claim(r,1,repeat('2',64));
 return wa_candidate.gateway_process(r,1,repeat('2',64),c.receipt_id,c.fence);
end $$;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAPIC01","timestamp":"1786778700","type":"image","image":{"id":"123456789021","caption":"synthetic caption"}}')='committed','image accepted via real CRM media RPC');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAVOICE1","timestamp":"1786778700","type":"audio","audio":{"id":"123456789022"}}')='committed','audio identity recorded via real queue');
select pg_temp.check_ok((select count(*)=2 from wa_candidate.media_identity),'two keyed media identities');
select pg_temp.check_ok((select body='synthetic caption' and media_state='pending' from public.communication_messages where provider_message_id='wamid.SYNTHETICMEDIAPIC01'),'actual image caption and pending state');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAPIC01","timestamp":"1786778700","type":"image","image":{"id":"123456789023","caption":"synthetic caption"}}')='quarantine','conflicting pending photo source quarantined');
-- Simulate completion using actual completion RPCs, with synthetic leases.
update crm_private.communication_media_jobs set state='processing',lease_owner='proof-media',lease_expires_at=now()+interval '2 minutes'
where communication_message_id=(select id from public.communication_messages where provider_message_id='wamid.SYNTHETICMEDIAPIC01');
select public.service_complete_communication_media(j.id,'proof-media','artists/'||j.artist_id||'/messages/'||j.communication_message_id||'.jpg',null,null,true)
from crm_private.communication_media_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAPIC01';
update crm_private.whatsapp_audio_transcription_jobs set state='processing',lease_owner='proof-media',lease_expires_at=now()+interval '2 minutes'
where communication_message_id=(select id from public.communication_messages where provider_message_id='wamid.SYNTHETICMEDIAVOICE1');
select public.service_complete_whatsapp_audio_transcription(j.id,'proof-media','synthetic transcript',null)
from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAVOICE1';
select pg_temp.check_ok((select state='done' and media_id is null from crm_private.communication_media_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAPIC01'),'completed image source erased');
select pg_temp.check_ok((select j.state='done' and j.media_id='00000' from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAVOICE1'),'completed audio source erased');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAPIC01","timestamp":"1786778700","type":"image","image":{"id":"123456789021","caption":"synthetic caption"},"context":{"synthetic":1}}')='committed','image duplicate after source erasure accepted');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAVOICE1","timestamp":"1786778700","type":"audio","audio":{"id":"123456789022"},"context":{"synthetic":1}}')='committed','audio duplicate after source erasure accepted');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAPIC01","timestamp":"1786778700","type":"image","image":{"id":"123456789021","caption":"different caption"}}')='quarantine','conflicting caption after completion rejected');
select pg_temp.check_ok(pg_temp.ingest('{"from":"447700910060","id":"wamid.SYNTHETICMEDIAVOICE1","timestamp":"1786778700","type":"audio","audio":{"id":"123456789099"}}')='quarantine','conflicting audio after completion rejected');
select pg_temp.check_ok((select count(*)=1 from crm_private.communication_media_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAPIC01' and j.state='done'),'no second image download job');
select pg_temp.check_ok((select count(*)=1 from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMEDIAVOICE1' and j.state='done'),'no second transcription job');
select pg_temp.check_ok((select body='synthetic transcript' from public.communication_messages where provider_message_id='wamid.SYNTHETICMEDIAVOICE1'),'transcript survives duplicate');
select pg_temp.check_ok(not has_table_privilege('service_role','wa_candidate.media_identity','SELECT'),'service role cannot read media identity table');
