\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
insert into wa_candidate.provider_bindings values
 ('66666666-6666-4666-8666-666666666666',2,'200000000001','100000000001'),
 ('77777777-7777-4777-8777-777777777777',1,'200000000002','100000000002');
select pg_temp.check_ok(not has_function_privilege('wa_proof_route_k','wa_candidate.sealed_capture(uuid,bigint,jsonb)','EXECUTE'),'raw child admission denied');
select pg_temp.check_ok(not has_function_privilege('wa_proof_route_k','wa_candidate.sealed_process(uuid,bigint,bigint,bigint)','EXECUTE'),'direct processor bypass denied');
set session authorization wa_proof_route_k;
do $$ begin
 perform wa_candidate.capture_changes('77777777-7777-4777-8777-777777777777',1,'200000000001','100000000002','[]');
 raise exception 'FAIL mismatched WABA accepted';
exception when insufficient_privilege then raise notice 'PASS: WABA scope checked'; end $$;
do $$ begin
 perform wa_candidate.capture_changes('77777777-7777-4777-8777-777777777777',1,'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000001"}}}}]');
 raise exception 'FAIL wrong phone accepted';
exception when insufficient_privilege then raise notice 'PASS: signed change phone checked'; end $$;
select wa_candidate.capture_changes('77777777-7777-4777-8777-777777777777',1,'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000002"},"contacts":[{"user_id":"synthetic"}],"messages":[{"from":"447700910030","id":"wamid.SYNTHETICMIXED0001","timestamp":"1786778100","type":"text","text":{"body":"valid"}},{"from":"opaque-non-phone","id":"wamid.SYNTHETICMIXED0002","timestamp":"1786778100","type":"text","text":{"body":"unresolved identity"}},{"from":"447700910030","id":"wamid.SYNTHETICMIXED0003","timestamp":"1786778100","type":"audio","audio":{"id":"123456789014"}}],"statuses":{"malformed":true},"future":[{"data":"preserve"}]}}}]') as ids \gset
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset parent_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:parent_receipt_id,:parent_fence) as outcome \gset
reset session authorization;
select pg_temp.check_ok(:'outcome'='transferred','complete change atomically transferred');
select pg_temp.check_ok((select transfer_count=4 and state='committed' and payload is null from wa_candidate.receipts where id=:parent_receipt_id),'parent erased only after four durable children');
select pg_temp.check_ok((select count(*)=4 and bool_and(q.payload is not null) from wa_candidate.receipts q where q.parent_id=:parent_receipt_id),'four sealed children including residual');
select pg_temp.check_ok((select bool_and(c.retain_until<=p.retain_until and c.created_at<=p.created_at) from wa_candidate.receipts c join wa_candidate.receipts p on p.id=c.parent_id where p.id=:parent_receipt_id),'child retention and age inherited');
set session authorization wa_proof_route_k;
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset a_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:a_receipt_id,:a_fence) as a_result \gset
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset b_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:b_receipt_id,:b_fence) as b_result \gset
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset c_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:c_receipt_id,:c_fence) as c_result \gset
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset d_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:d_receipt_id,:d_fence) as d_result \gset
reset session authorization;
select pg_temp.check_ok(:'a_result'='committed' and :'b_result'='quarantine' and :'c_result'='committed' and :'d_result'='quarantine','malformed identity and residual do not block valid siblings');
select pg_temp.check_ok((select count(*)=2 from public.communication_messages where artist_id='a2222222-2222-4222-8222-222222222222' and provider_message_id like 'wamid.SYNTHETICMIXED%'),'only legitimate live messages persisted');
select pg_temp.check_ok((select count(*)=1 from crm_private.whatsapp_audio_transcription_jobs j join public.communication_messages m on m.id=j.communication_message_id where m.provider_message_id='wamid.SYNTHETICMIXED0003'),'audio sibling queued once');
select pg_temp.check_ok((select count(*)=2 from wa_candidate.receipts where parent_id=:parent_receipt_id and state='quarantine' and payload is not null),'unknown identity and malformed collection retained');
-- History never creates a live message, even if its nested payload looks valid.
set session authorization wa_proof_route_k;
select wa_candidate.capture_changes('77777777-7777-4777-8777-777777777777',1,'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"history","value":{"metadata":{"phone_number_id":"100000000002"},"messages":[{"from":"447700910030","id":"wamid.SYNTHETICHISTORY1","timestamp":"1786778100","type":"text","text":{"body":"history"}}]}}}]');
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset hist_
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:hist_receipt_id,:hist_fence) as hist_result \gset
reset session authorization;
select pg_temp.check_ok(:'hist_result'='quarantine' and (select count(*)=0 from public.communication_messages where provider_message_id='wamid.SYNTHETICHISTORY1'),'history cannot enter live inbound automation');
-- Child capacity failure keeps original change recoverable, no partial child.
set session authorization wa_proof_route_k;
select wa_candidate.capture_changes('77777777-7777-4777-8777-777777777777',1,'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000002"},"messages":[{"type":"unknown"},{"type":"unknown2"}]}}}]');
select * from wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1) \gset cap_
reset session authorization;
update wa_candidate.capture_limits set max_rows=(select count(*)+1 from wa_candidate.receipts where route_id='77777777-7777-4777-8777-777777777777') where route_id='77777777-7777-4777-8777-777777777777';
set session authorization wa_proof_route_k;
select set_config('wa.test_id',:'cap_receipt_id',false),set_config('wa.test_fence',:'cap_fence',false);
do $$ begin
 perform wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
 raise exception 'FAIL split over capacity accepted';
exception when sqlstate '53000' then raise notice 'PASS: child admission capacity failure'; end $$;
reset session authorization;
select pg_temp.check_ok((select state='leased' and payload is not null and transfer_count is null from wa_candidate.receipts where id=:cap_receipt_id),'parent preserved on split failure');
select pg_temp.check_ok((select count(*)=0 from wa_candidate.receipts where parent_id=:cap_receipt_id),'no partially created child');
update wa_candidate.capture_limits set max_rows=10000 where route_id='77777777-7777-4777-8777-777777777777';
set session authorization wa_proof_route_k;
select wa_candidate.dispatch('77777777-7777-4777-8777-777777777777',1,:cap_receipt_id,:cap_fence) as retry_result \gset
reset session authorization;
select pg_temp.check_ok(:'retry_result'='transferred' and (select count(*)=2 from wa_candidate.receipts where parent_id=:cap_receipt_id),'same parent retries without duplicates after capacity restored');
