-- Synthetic only; executed against disposable proof DB.
\set ON_ERROR_STOP on
insert into wa_candidate.routes values
 ('55555555-5555-4555-8555-555555555555','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
create function pg_temp.check_ok(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
select pg_temp.check_ok(not has_function_privilege('wa_candidate_backend','wa_candidate.finish(uuid,bigint,bigint,text)','EXECUTE'),'backend cannot independently mark committed');
select wa_candidate.capture('55555555-5555-4555-8555-555555555555','[{"id":"synthetic-fenced","body":"test"}]');
select * from wa_candidate.claim('55555555-5555-4555-8555-555555555555') \gset f_
update wa_candidate.receipts set lease_until=clock_timestamp()-interval '1 second' where id=:f_receipt_id;
select * from wa_candidate.claim('55555555-5555-4555-8555-555555555555') \gset n_
select set_config('wa.test_id',:'n_receipt_id',false);
select set_config('wa.test_old_fence',:'f_fence',false);
select set_config('wa.test_new_fence',:'n_fence',false);
do $$ begin
  perform wa_candidate.process('55555555-5555-4555-8555-555555555555',current_setting('wa.test_id')::bigint,current_setting('wa.test_old_fence')::bigint);
  raise exception 'FAIL stale fence accepted';
exception when serialization_failure then raise notice 'PASS: stale fence rejected before effect'; end $$;
select pg_temp.check_ok((select count(*)=0 from wa_candidate.synthetic_messages),'stale fence creates no effect');
update wa_candidate.routes set enabled=false where route_id='55555555-5555-4555-8555-555555555555';
do $$ begin
  perform wa_candidate.process('55555555-5555-4555-8555-555555555555',current_setting('wa.test_id')::bigint,current_setting('wa.test_new_fence')::bigint);
  raise exception 'FAIL disabled route accepted';
exception when insufficient_privilege then raise notice 'PASS: revoked route rejected before effect'; end $$;
update wa_candidate.routes set enabled=true where route_id='55555555-5555-4555-8555-555555555555';
set role wa_candidate_backend;
select wa_candidate.process('55555555-5555-4555-8555-555555555555',:n_receipt_id,:n_fence) as result \gset
reset role;
select pg_temp.check_ok(:'result'='committed','fenced process commits');
select pg_temp.check_ok((select count(*)=1 from wa_candidate.synthetic_messages),'exactly one canonical synthetic message');
select pg_temp.check_ok((select payload is null and state='committed' from wa_candidate.receipts where id=:n_receipt_id),'effect and receipt commit');
-- Different JSON metadata, same provider message identity.
select wa_candidate.capture('55555555-5555-4555-8555-555555555555','[{"id":"synthetic-fenced","body":"test","metadata":1}]');
select * from wa_candidate.claim('55555555-5555-4555-8555-555555555555') \gset d_
select pg_temp.check_ok(wa_candidate.process('55555555-5555-4555-8555-555555555555',:d_receipt_id,:d_fence)='committed','provider ID duplicate commits receipt');
select pg_temp.check_ok((select count(*)=1 from wa_candidate.synthetic_messages),'changed metadata cannot duplicate effect');
select wa_candidate.capture('55555555-5555-4555-8555-555555555555','[{"id":"synthetic-fenced","body":"conflicting"}]');
select * from wa_candidate.claim('55555555-5555-4555-8555-555555555555') \gset c_
select pg_temp.check_ok(wa_candidate.process('55555555-5555-4555-8555-555555555555',:c_receipt_id,:c_fence)='quarantine','conflicting provider identity quarantined');
select pg_temp.check_ok((select body='test' from wa_candidate.synthetic_messages),'original message not overwritten');
select wa_candidate.capture('55555555-5555-4555-8555-555555555555','[{"id":"synthetic-failure","body":"test","test_fail":true}]');
select * from wa_candidate.claim('55555555-5555-4555-8555-555555555555') \gset x_
select set_config('wa.test_id',:'x_receipt_id',false);
select set_config('wa.test_new_fence',:'x_fence',false);
do $$ begin
  perform wa_candidate.process('55555555-5555-4555-8555-555555555555',current_setting('wa.test_id')::bigint,current_setting('wa.test_new_fence')::bigint);
  raise exception 'FAIL injected failure accepted';
exception when serialization_failure then raise notice 'PASS: failure after effect rolls back transaction'; end $$;
select pg_temp.check_ok((select count(*)=1 from wa_candidate.synthetic_messages),'failed effect rolled back');
select pg_temp.check_ok((select state='leased' and payload is not null from wa_candidate.receipts where id=:x_receipt_id),'failed receipt retained for recovery');
