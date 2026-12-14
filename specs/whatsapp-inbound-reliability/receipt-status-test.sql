\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
-- Restore the synthetic route revoked by earlier gateway assertion.
update wa_candidate.gateway_capabilities set enabled=true where route_id='77777777-7777-4777-8777-777777777777' and route_version=1;
select set_config('request.jwt.claims','{"role":"service_role"}',false);
set role service_role;
select wa_candidate.gateway_capture('77777777-7777-4777-8777-777777777777',1,repeat('2',64),'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000002"},"statuses":[{"id":"wamid.SYNTHETICSTATUS01","status":"read","timestamp":"1786778500"},{"id":"wamid.SYNTHETICGATEWAY1","status":"read","timestamp":"1786778500"},{"id":"wamid.SYNTHETICSTATUSBAD","status":"unknown","timestamp":"1786778500"}]}}}]') as parent_ids \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset p_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:p_receipt_id,:p_fence) as parent_result \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset a_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:a_receipt_id,:a_fence) as missing \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset b_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:b_receipt_id,:b_fence) as wrong_dir \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset c_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:c_receipt_id,:c_fence) as invalid \gset
reset role;
select pg_temp.check_ok(:'parent_result'='transferred' and :'missing'='retry' and :'wrong_dir'='quarantine' and :'invalid'='quarantine','status outcomes distinguish missing, wrong direction and malformed');
select pg_temp.check_ok((select state='pending' and payload is not null and available_at>clock_timestamp() from wa_candidate.receipts where id=:a_receipt_id),'pre-ACK status retained with backoff');
select pg_temp.check_ok((select status='received' from public.communication_messages where provider_message_id='wamid.SYNTHETICGATEWAY1'),'status never mutates inbound message');
-- Synthetic outbound appears after status was received; no real send.
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,attachments,provider_message_id,provider_timestamp,sent_at)
select c.id,c.artist_id,'whatsapp','outbound','provider_app','sent','text','synthetic outbound','[]','wamid.SYNTHETICSTATUS01',to_timestamp(1786778400),to_timestamp(1786778400)
from public.communication_conversations c where c.artist_id='a2222222-2222-4222-8222-222222222222' and c.external_contact_id='447700910050';
update wa_candidate.receipts set available_at=clock_timestamp()-interval '1 second' where id=:a_receipt_id;
set role service_role;
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset r_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:r_receipt_id,:r_fence) as recovered \gset
reset role;
select pg_temp.check_ok(:'recovered'='committed' and :r_receipt_id=:a_receipt_id,'pre-ACK status recovered after target appears');
select pg_temp.check_ok((select status='read' and read_at=to_timestamp(1786778500) from public.communication_messages where provider_message_id='wamid.SYNTHETICSTATUS01'),'real installed status RPC sets read state');
set role service_role;
select wa_candidate.gateway_capture('77777777-7777-4777-8777-777777777777',1,repeat('2',64),'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000002"},"statuses":[{"id":"wamid.SYNTHETICSTATUS01","status":"delivered","timestamp":"1786778450"},{"id":"wamid.SYNTHETICSTATUS01","status":"failed","timestamp":"1786778600"}]}}}]');
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset d_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:d_receipt_id,:d_fence);
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset e_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:e_receipt_id,:e_fence) as earlier \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset f_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:f_receipt_id,:f_fence) as failed \gset
reset role;
select pg_temp.check_ok(:'earlier'='committed' and :'failed'='committed','documented monotonic status no-op accepted');
select pg_temp.check_ok((select status='read' and provider_timestamp=to_timestamp(1786778500) from public.communication_messages where provider_message_id='wamid.SYNTHETICSTATUS01'),'older and failed statuses cannot downgrade read');
select pg_temp.check_ok(not has_function_privilege('service_role','wa_candidate.process_status(uuid,bigint,bigint,bigint)','EXECUTE'),'status adapter cannot bypass gateway');
