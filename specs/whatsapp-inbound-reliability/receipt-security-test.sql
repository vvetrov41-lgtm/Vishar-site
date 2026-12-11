\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
insert into wa_candidate.authorities values
 ('66666666-6666-4666-8666-666666666666','wa_proof_route_v',1),
 ('77777777-7777-4777-8777-777777777777','wa_proof_route_k',1);
insert into wa_candidate.seal_keys
 select route_id,route_version,extensions.gen_random_bytes(32),extensions.gen_random_bytes(32) from wa_candidate.authorities;
select pg_temp.check_ok(not has_table_privilege('wa_proof_route_v','wa_candidate.seal_keys','SELECT'),'scoped worker cannot read keys');
select pg_temp.check_ok(not has_table_privilege('wa_proof_route_v','wa_candidate.receipts','SELECT'),'scoped worker cannot read raw rows');
select pg_temp.check_ok(not has_function_privilege('wa_proof_route_v','wa_candidate.open_sealed(uuid,bigint,bigint,bigint)','EXECUTE'),'scoped worker cannot decrypt directly');
select pg_temp.check_ok(not has_function_privilege('wa_proof_route_v','wa_candidate.process_real(uuid,bigint,bigint)','EXECUTE'),'scoped worker cannot bypass sealed processor');
select pg_temp.check_ok(not has_function_privilege('service_role','wa_candidate.sealed_capture(uuid,bigint,jsonb)','EXECUTE'),'shared service role not a scoped receipt principal');
set session authorization wa_proof_route_v;
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',1,'[{"from":"447700910020","id":"wamid.SYNTHETICSEALED01","timestamp":"1786777700","type":"text","text":{"body":"synthetic secret body"}}]') as first \gset
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',1,'[{"id":"wamid.SYNTHETICSEALED01","from":"447700910020","timestamp":"1786777700","type":"text","text":{"body":"synthetic secret body"}}]') as dup \gset
do $$ begin
 perform wa_candidate.sealed_capture('77777777-7777-4777-8777-777777777777',1,'[{}]');
 raise exception 'FAIL foreign route accepted';
exception when insufficient_privilege then raise notice 'PASS: cross-route capture rejected'; end $$;
do $$ begin
 perform wa_candidate.sealed_claim('77777777-7777-4777-8777-777777777777',1);
 raise exception 'FAIL foreign claim accepted';
exception when insufficient_privilege then raise notice 'PASS: cross-route claim rejected'; end $$;
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',1) \gset s_
reset session authorization;
select pg_temp.check_ok(:'first'=:'dup','keyed fingerprint deduplicates equivalent payload');
select pg_temp.check_ok((select payload ? 'sealed' and payload::text not like '%synthetic secret body%' and payload::text not like '%447700910020%' from wa_candidate.receipts where id=:s_receipt_id),'stored envelope has no plaintext body or sender');
set session authorization wa_proof_route_k;
do $$ begin
 perform wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',1,0,0);
 raise exception 'FAIL foreign process accepted';
exception when insufficient_privilege then raise notice 'PASS: cross-route processing rejected'; end $$;
reset session authorization;
-- Corrupt ciphertext, verify fail closed, restore original only in test.
select payload::text as saved from wa_candidate.receipts where id=:s_receipt_id \gset
update wa_candidate.receipts set payload='{"sealed":"AAAA"}' where id=:s_receipt_id;
set session authorization wa_proof_route_v;
select set_config('wa.test_id',:'s_receipt_id',false),set_config('wa.test_fence',:'s_fence',false);
do $$ begin
 perform wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',1,current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
 raise exception 'FAIL corrupt ciphertext accepted';
exception when data_exception then raise notice 'PASS: corrupt ciphertext rejected'; end $$;
reset session authorization;
select pg_temp.check_ok((select count(*)=0 from public.communication_messages where provider_message_id='wamid.SYNTHETICSEALED01'),'corrupt receipt has no CRM effect');
update wa_candidate.receipts set payload=:'saved'::jsonb where id=:s_receipt_id;
set session authorization wa_proof_route_v;
select wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',1,:s_receipt_id,:s_fence) as outcome \gset
select current_setting('request.jwt.claims',true) as after_claims \gset
reset session authorization;
select pg_temp.check_ok(:'outcome'='committed','sealed payload processed through actual CRM RPC');
select pg_temp.check_ok((select body='synthetic secret body' from public.communication_messages where provider_message_id='wamid.SYNTHETICSEALED01'),'real canonical body intact');
select pg_temp.check_ok((select payload is null from wa_candidate.receipts where id=:s_receipt_id),'ciphertext erased on commit');
-- Rotation invalidates leased old-binding events, does not reassign them.
set session authorization wa_proof_route_v;
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',1,'[{"from":"447700910020","id":"wamid.SYNTHETICSEALED02","timestamp":"1786777800","type":"text","text":{"body":"old binding"}}]');
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',1) \gset o_
reset session authorization;
update wa_candidate.authorities set route_version=2 where route_id='66666666-6666-4666-8666-666666666666';
insert into wa_candidate.seal_keys values('66666666-6666-4666-8666-666666666666',2,extensions.gen_random_bytes(32),extensions.gen_random_bytes(32));
set session authorization wa_proof_route_v;
do $$ begin
 perform wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',1);
 raise exception 'FAIL old binding accepted';
exception when insufficient_privilege then raise notice 'PASS: old binding revoked'; end $$;
select count(*) as current_claims from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset
reset session authorization;
select pg_temp.check_ok(:current_claims=0,'new binding does not claim old event');
select pg_temp.check_ok((select payload is not null and route_version=1 from wa_candidate.receipts where id=:o_receipt_id),'old binding remains sealed for investigation');
-- Scoped Today and controlled replay use actual CRM membership checks.
insert into auth.users(id,email) values
 ('f1609000-0000-4000-8000-000000000001','wa-v@example.test'),
 ('f1609000-0000-4000-8000-000000000002','wa-k@example.test'),
 ('f1609000-0000-4000-8000-000000000003','wa-read@example.test');
insert into public.profiles(id,email,role,is_active) values
 ('f1609000-0000-4000-8000-000000000001','wa-v@example.test','booking_manager',true),
 ('f1609000-0000-4000-8000-000000000002','wa-k@example.test','booking_manager',true),
 ('f1609000-0000-4000-8000-000000000003','wa-read@example.test','read_only',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_integrations,is_active) values
 ('f1609000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true,true),
 ('f1609000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','manager',true,true),
 ('f1609000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','read_only',false,true);
set session authorization wa_proof_route_v;
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',2,'[{"from":"447700910020","id":"wamid.SYNTHETICSEALED03","timestamp":"1786777900","type":"text","text":{"body":"recoverable"}}]') as rids \gset
reset session authorization;
select (:'rids'::bigint[])[1] as recover_id \gset
update wa_candidate.receipts set state='quarantine',reason='retries_exhausted',attempts=8 where id=:recover_id;
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000001","role":"authenticated"}',false);
set role authenticated;
select wa_candidate.health('a1111111-1111-4111-8111-111111111111')::text as health \gset
do $$ begin
 perform wa_candidate.health('a2222222-2222-4222-8222-222222222222');
 raise exception 'FAIL foreign health accepted';
exception when insufficient_privilege then raise notice 'PASS: cross-artist health denied'; end $$;
select wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',:recover_id,'11111111-1111-4111-8111-111111111109') as requeued \gset
select wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',:recover_id,'11111111-1111-4111-8111-111111111109') as replayed \gset
reset role;
select pg_temp.check_ok((:'health'::jsonb->0->>'quarantined')::int=1 and (:'health'::jsonb->0->>'previous_binding')::int=1,'Today flags quarantine and previous binding');
select pg_temp.check_ok(:'health' not like '%recoverable%' and :'health' not like '%wamid%' and :'health' not like '%sealed%','Today exposes safe aggregate only');
select pg_temp.check_ok(:'requeued'='t' and :'replayed'='t' and (select count(*)=1 from wa_candidate.replay_audit),'operator replay request idempotent');
select pg_temp.check_ok((select state='pending' and replay_count=1 and attempts=0 and payload is not null from wa_candidate.receipts where id=:recover_id),'controlled replay retains sealed data');
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000003","role":"authenticated"}',false);
set role authenticated;
do $$ begin
 perform wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',0,'22222222-2222-4222-8222-222222222209');
 raise exception 'FAIL read-only replay accepted';
exception when insufficient_privilege then raise notice 'PASS: read-only user cannot replay'; end $$;
reset role;
set session authorization wa_proof_route_v;
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset rr_
select wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',2,:rr_receipt_id,:rr_fence) as recovered \gset
reset session authorization;
select pg_temp.check_ok(:'recovered'='committed','controlled replay writes actual CRM message');
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000002","role":"authenticated"}',false);
set role authenticated;
select wa_candidate.health('a2222222-2222-4222-8222-222222222222')::text as quiet \gset
reset role;
select pg_temp.check_ok((:'quiet'::jsonb->0->>'needs_attention')::boolean=false,'quiet current route has no false alert');
-- The original test session carried synthetic service claims; verify explicit
-- restoration from a non-service caller with a new signed route test.
set session authorization wa_proof_route_v;
select set_config('request.jwt.claims','{"role":"anon"}',false);
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',2,'[{"from":"447700910020","id":"wamid.SYNTHETICJWT0001","timestamp":"1786778000","type":"text","text":{"body":"jwt restoration"}}]');
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset j_
select wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',2,:j_receipt_id,:j_fence) as jout \gset
select current_setting('request.jwt.claims',true) as jclaim \gset
reset session authorization;
select pg_temp.check_ok(:'jout'='committed' and (:'jclaim'::jsonb->>'role')='anon','scoped processing restores non-service JWT');
set session authorization wa_proof_route_v;
select set_config('wa.test_id',:'o_receipt_id',false),set_config('wa.test_fence',:'o_fence',false);
do $$ begin
 perform wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',1,current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
 raise exception 'FAIL old binding processed';
exception when insufficient_privilege then raise notice 'PASS: old leased event cannot process after rotation'; end $$;
reset session authorization;
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000002","role":"authenticated"}',false);
set role authenticated;
do $$ begin
 perform wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',0,'33333333-3333-4333-8333-333333333309');
 raise exception 'FAIL other artist replay accepted';
exception when insufficient_privilege then raise notice 'PASS: other artist cannot replay'; end $$;
reset role;
set session authorization wa_proof_route_v;
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',2,'[{"type":"unknown","body":"synthetic unknown"},{"type":"unknown","body":"other synthetic unknown"}]') as unknown_ids \gset
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset u_
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset u2_
reset session authorization;
-- Same-route, same-generation ciphertext swap still fails keyed identity.
select payload::text as u_saved from wa_candidate.receipts where id=:u_receipt_id \gset
update wa_candidate.receipts set payload=(select payload from wa_candidate.receipts where id=:u2_receipt_id) where id=:u_receipt_id;
set session authorization wa_proof_route_v;
select set_config('wa.test_id',:'u_receipt_id',false),set_config('wa.test_fence',:'u_fence',false);
do $$ begin
 perform wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',2,current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
 raise exception 'FAIL swapped ciphertext accepted';
exception when data_exception then raise notice 'PASS: same-route ciphertext swap rejected'; end $$;
reset session authorization;
update wa_candidate.receipts set payload=:'u_saved'::jsonb where id=:u_receipt_id;
set session authorization wa_proof_route_v;
select wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',2,:u_receipt_id,:u_fence) as unknown_result \gset
reset session authorization;
select pg_temp.check_ok(:'unknown_result'='quarantine','unknown content quarantined, not discarded');
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000001","role":"authenticated"}',false);
set role authenticated;
select wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',:u_receipt_id,'44444444-4444-4444-8444-444444444409') as no_unknown \gset
select wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',:o_receipt_id,'55555555-5555-4555-8555-555555555509') as no_old \gset
reset role;
select pg_temp.check_ok(:'no_unknown'='f' and :'no_old'='f','unsupported and old binding cannot be requeued');
update wa_candidate.receipts set created_at=clock_timestamp()-interval '6 minutes' where id=:u2_receipt_id;
set role authenticated;
select wa_candidate.health('a1111111-1111-4111-8111-111111111111')::text as stale_health \gset
reset role;
select pg_temp.check_ok((:'stale_health'::jsonb->0->>'stale')::integer=1,'stale unresolved current receipt signals health');
-- Even a paired payload + fingerprint swap must fail immutable row binding.
set session authorization wa_proof_route_v;
select wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',2,'[{"type":"unknown","body":"pair one"},{"type":"unknown","body":"pair two"}]');
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset p_
select * from wa_candidate.sealed_claim('66666666-6666-4666-8666-666666666666',2) \gset p2_
reset session authorization;
select payload::text as p_payload,encode(fingerprint,'hex') as p_hash from wa_candidate.receipts where id=:p_receipt_id \gset
select payload::text as p2_payload,encode(fingerprint,'hex') as p2_hash from wa_candidate.receipts where id=:p2_receipt_id \gset
update wa_candidate.receipts set fingerprint=extensions.gen_random_bytes(32) where id=:p_receipt_id;
update wa_candidate.receipts set payload=:'p_payload'::jsonb,fingerprint=decode(:'p_hash','hex') where id=:p2_receipt_id;
update wa_candidate.receipts set payload=:'p2_payload'::jsonb,fingerprint=decode(:'p2_hash','hex') where id=:p_receipt_id;
set session authorization wa_proof_route_v;
select set_config('wa.test_id',:'p_receipt_id',false),set_config('wa.test_fence',:'p_fence',false);
do $$ begin
 perform wa_candidate.sealed_process('66666666-6666-4666-8666-666666666666',2,current_setting('wa.test_id')::bigint,current_setting('wa.test_fence')::bigint);
 raise exception 'FAIL paired swap accepted';
exception when data_exception then raise notice 'PASS: ciphertext and fingerprint pair swap rejected'; end $$;
reset session authorization;
update wa_candidate.receipts set fingerprint=extensions.gen_random_bytes(32) where id=:p_receipt_id;
update wa_candidate.receipts set payload=:'p2_payload'::jsonb,fingerprint=decode(:'p2_hash','hex') where id=:p2_receipt_id;
update wa_candidate.receipts set payload=:'p_payload'::jsonb,fingerprint=decode(:'p_hash','hex') where id=:p_receipt_id;
-- Expired event cannot return a durable-success ACK on redelivery.
update wa_candidate.receipts set retain_until=clock_timestamp()-interval '1 second' where id=:p_receipt_id;
select wa_candidate.expire();
set session authorization wa_proof_route_v;
do $$ begin
 perform wa_candidate.sealed_capture('66666666-6666-4666-8666-666666666666',2,'[{"type":"unknown","body":"pair one"}]');
 raise exception 'FAIL expired receipt acknowledged';
exception when sqlstate '53000' then raise notice 'PASS: expired unresolved duplicate not acknowledged'; end $$;
reset session authorization;
-- The actual maintenance primitive, not a manual state assignment, must
-- transition an exhausted lease into an auditable recoverable quarantine.
update wa_candidate.receipts set attempts=8,lease_until=clock_timestamp()-interval '1 second' where id=:p2_receipt_id;
select wa_candidate.exhaust();
select pg_temp.check_ok((select state='quarantine' and reason='retries_exhausted' and payload is not null from wa_candidate.receipts where id=:p2_receipt_id),'sealed exhausted lease reaches quarantine through maintenance');
select set_config('request.jwt.claims','{"sub":"f1609000-0000-4000-8000-000000000001","role":"authenticated"}',false);
set role authenticated;
select wa_candidate.requeue('a1111111-1111-4111-8111-111111111111','66666666-6666-4666-8666-666666666666',:p2_receipt_id,'66666666-6666-4666-8666-666666666609') as rq \gset
select wa_candidate.health('a1111111-1111-4111-8111-111111111111')::text as recovering_health \gset
reset role;
select pg_temp.check_ok(:'rq'='t' and (:'recovering_health'::jsonb->0->>'recovering')::int=1 and (:'recovering_health'::jsonb->0->>'needs_attention')::boolean,'requeue remains visible until verified recovery');
