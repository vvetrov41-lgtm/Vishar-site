\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
-- Fixed synthetic fixture tokens only; never create real credentials in SQL.
insert into wa_candidate.gateway_capabilities(route_id,route_version,token_hash)
values('66666666-6666-4666-8666-666666666666',2,extensions.digest(convert_to(repeat('1',64),'UTF8'),'sha256')),
      ('77777777-7777-4777-8777-777777777777',1,extensions.digest(convert_to(repeat('2',64),'UTF8'),'sha256'));
select pg_temp.check_ok(not has_table_privilege('service_role','wa_candidate.receipts','SELECT'),'service role cannot directly read journal');
select pg_temp.check_ok(not has_table_privilege('service_role','wa_candidate.gateway_capabilities','SELECT'),'service role cannot directly read route token hashes');
select pg_temp.check_ok(not has_function_privilege('service_role','wa_candidate.sealed_capture(uuid,bigint,jsonb)','EXECUTE'),'service role cannot bypass scoped gateway');
select pg_temp.check_ok(not has_function_privilege('service_role','wa_candidate.open_sealed(uuid,bigint,bigint,bigint)','EXECUTE'),'service role cannot decrypt journal directly');
select pg_temp.check_ok(not has_function_privilege('wa_proof_route_k','wa_candidate.dispatch(uuid,bigint,bigint,bigint)','EXECUTE'),'test login processing disabled in gateway composition');
select pg_temp.check_ok(not has_function_privilege('authenticated','wa_candidate.gateway_capture(uuid,bigint,text,text,text,jsonb)','EXECUTE'),'browser cannot capture even with route capability');
select set_config('request.jwt.claims','{"role":"service_role"}',false);
set role service_role;
do $$ begin
 perform wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('1',64));
 raise exception 'FAIL other route token accepted';
exception when insufficient_privilege then raise notice 'PASS: route token cannot cross artist scope'; end $$;
do $$ begin
 perform wa_candidate.gateway_claim('66666666-6666-4666-8666-666666666666',1,repeat('1',64));
 raise exception 'FAIL stale generation accepted';
exception when insufficient_privilege then raise notice 'PASS: gateway rejects old generation'; end $$;
do $$ begin
 perform wa_candidate.gateway_capture('77777777-7777-4777-8777-777777777777',1,repeat('2',64),
 '200000000002','100000000001','[]');
 raise exception 'FAIL foreign phone accepted';
exception when insufficient_privilege then raise notice 'PASS: gateway validates provider tuple'; end $$;
reset role;
select set_config('request.jwt.claims','{"role":"anon"}',false);
set role service_role;
do $$ begin
 perform wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64));
 raise exception 'FAIL missing verified backend JWT accepted';
exception when insufficient_privilege then raise notice 'PASS: capability alone insufficient without backend context'; end $$;
reset role;
-- K test route currently has no pending records after Worker e2e drain.
select set_config('request.jwt.claims','{"role":"service_role","synthetic_marker":"retain"}',false);
set role service_role;
select wa_candidate.gateway_capture('77777777-7777-4777-8777-777777777777',1,repeat('2',64),'200000000002','100000000002',
 '[{"kind":"signed_change_v1","change":{"field":"messages","value":{"metadata":{"phone_number_id":"100000000002"},"messages":[{"id":"wamid.SYNTHETICGATEWAY1","from":"447700910050","timestamp":"1786778300","type":"text","text":{"body":"gateway proof"}}]}}}]') as captured \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset g_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:g_receipt_id,:g_fence) as split \gset
select * from wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64)) \gset h_
select wa_candidate.gateway_process('77777777-7777-4777-8777-777777777777',1,repeat('2',64),:h_receipt_id,:h_fence) as committed \gset
select current_setting('request.jwt.claims',true) as claims \gset
reset role;
select pg_temp.check_ok(:'split'='transferred' and :'committed'='committed','actual backend JWT plus scoped gateway writes canonical message');
select pg_temp.check_ok((select count(*)=1 from public.communication_messages where provider_message_id='wamid.SYNTHETICGATEWAY1' and artist_id='a2222222-2222-4222-8222-222222222222'),'gateway canonical readback exactly once');
select pg_temp.check_ok((:'claims'::jsonb->>'synthetic_marker')='retain','no JWT mutation in scoped gateway');
update wa_candidate.gateway_capabilities set enabled=false where route_id='77777777-7777-4777-8777-777777777777' and route_version=1;
set role service_role;
do $$ begin
 perform wa_candidate.gateway_claim('77777777-7777-4777-8777-777777777777',1,repeat('2',64));
 raise exception 'FAIL revoked capability accepted';
exception when insufficient_privilege then raise notice 'PASS: revoked capability cannot claim'; end $$;
reset role;
