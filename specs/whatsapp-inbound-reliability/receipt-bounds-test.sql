\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
insert into wa_candidate.routes values('88888888-8888-4888-8888-888888888888','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
insert into wa_candidate.capture_limits(route_id,max_rows,max_bytes,max_attempts)
values('88888888-8888-4888-8888-888888888888',2,120,2);
select pg_temp.check_ok(not has_function_privilege('wa_candidate_backend','wa_candidate.expire()','EXECUTE'),'backend no global expiry');
select pg_temp.check_ok(has_function_privilege('wa_candidate_maintenance','wa_candidate.expire()','EXECUTE'),'maintenance can expire');
select pg_temp.check_ok(not has_function_privilege('wa_candidate_maintenance','wa_candidate.capture(uuid,jsonb)','EXECUTE'),'maintenance cannot capture');
select wa_candidate.capture('88888888-8888-4888-8888-888888888888','[{"id":"bounded-1","body":"a"}]') as ids \gset
do $$ begin
  perform wa_candidate.capture('88888888-8888-4888-8888-888888888888','[{"id":"bounded-2"},{"id":"bounded-3"}]');
  raise exception 'FAIL row capacity not enforced';
exception when sqlstate '53000' then raise notice 'PASS: oversized row batch rejected'; end $$;
select pg_temp.check_ok((select count(*)=1 from wa_candidate.receipts where route_id='88888888-8888-4888-8888-888888888888'),'capacity failure rolls back partial batch');
do $$ begin
  perform wa_candidate.capture('88888888-8888-4888-8888-888888888888',jsonb_build_array(jsonb_build_object('body',repeat('x',121))));
  raise exception 'FAIL byte capacity not enforced';
exception when sqlstate '53000' then raise notice 'PASS: byte capacity enforced'; end $$;
select wa_candidate.capture('88888888-8888-4888-8888-888888888888','[{"id":"bounded-2","body":"b"}]');
select pg_temp.check_ok(wa_candidate.capture('88888888-8888-4888-8888-888888888888','[{"id":"bounded-1","body":"a"}]')=:'ids'::bigint[],'duplicate acknowledged at capacity');
select * from wa_candidate.claim('88888888-8888-4888-8888-888888888888') \gset c_
select pg_temp.check_ok(wa_candidate.process('88888888-8888-4888-8888-888888888888',:c_receipt_id,:c_fence)='committed','capacity event commits');
update wa_candidate.receipts set terminal_at=clock_timestamp()-interval '31 days' where id=:c_receipt_id;
select pg_temp.check_ok(wa_candidate.purge_committed('88888888-8888-4888-8888-888888888888')=1,'old committed tombstone purged');
select pg_temp.check_ok((select count(*)=0 from wa_candidate.receipts where id=:c_receipt_id),'purged receipt removed');
select * from wa_candidate.claim('88888888-8888-4888-8888-888888888888') \gset f_
update wa_candidate.receipts set lease_until=clock_timestamp()-interval '1 second' where id=:f_receipt_id;
select * from wa_candidate.claim('88888888-8888-4888-8888-888888888888') \gset n_
update wa_candidate.receipts set lease_until=clock_timestamp()-interval '1 second' where id=:n_receipt_id;
select pg_temp.check_ok((select count(*)=0 from wa_candidate.claim('88888888-8888-4888-8888-888888888888')),'max attempts blocks poison retry');
select pg_temp.check_ok(wa_candidate.exhaust()>=1,'exhaustion maintenance quarantines');
select pg_temp.check_ok((select state='quarantine' and reason='retries_exhausted' and payload is not null from wa_candidate.receipts where id=:n_receipt_id),'exhausted event recoverable');
update wa_candidate.receipts set retain_until=clock_timestamp()-interval '1 second' where id=:n_receipt_id;
select pg_temp.check_ok(wa_candidate.expire()>=1,'bounded expiry handles exhausted item');
update wa_candidate.receipts set terminal_at=clock_timestamp()-interval '31 days' where id=:n_receipt_id;
select pg_temp.check_ok(wa_candidate.purge_committed('88888888-8888-4888-8888-888888888888')=0,'unresolved expired marker not silently purged');
