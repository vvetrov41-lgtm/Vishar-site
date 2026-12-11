-- Run only in a disposable database after receipt-candidate.sql.
\set ON_ERROR_STOP on
insert into wa_candidate.routes values
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true),
 ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',true),
 ('33333333-3333-4333-8333-333333333333','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
create function pg_temp.check_ok(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
select pg_temp.check_ok(not has_table_privilege('wa_candidate_artist','wa_candidate.receipts','SELECT'),'artist cannot read payload');
select pg_temp.check_ok(not has_table_privilege('wa_candidate_backend','wa_candidate.receipts','UPDATE'),'backend no direct update');
select pg_temp.check_ok(not has_function_privilege('wa_candidate_artist','wa_candidate.capture(uuid,jsonb)','EXECUTE'),'artist cannot capture');
select pg_temp.check_ok(not has_function_privilege('wa_candidate_artist','wa_candidate.claim(uuid)','EXECUTE'),'artist cannot claim');
set role wa_candidate_backend;
select wa_candidate.capture('11111111-1111-4111-8111-111111111111','[{"id":"synthetic","text":"hello"},{"unknown":true}]') as ids \gset
select wa_candidate.capture('11111111-1111-4111-8111-111111111111','[{"text":"hello","id":"synthetic"},{"unknown":true}]') as duplicate \gset
select wa_candidate.capture('22222222-2222-4222-8222-222222222222','[{"id":"synthetic","text":"hello"}]') as other \gset
reset role;
select pg_temp.check_ok(:'ids'=:'duplicate','canonical batch dedupe');
select pg_temp.check_ok(:'ids'<>:'other','route scoped dedupe');
select pg_temp.check_ok((select count(*)=3 from wa_candidate.receipts),'three unique receipts');
do $$ begin
  perform wa_candidate.capture('33333333-3333-4333-8333-333333333333','[{}]');
  raise exception 'FAIL disabled route accepted';
exception when insufficient_privilege then raise notice 'PASS: disabled route rejected'; end $$;
do $$ begin
  perform wa_candidate.capture('11111111-1111-4111-8111-111111111111','{}');
  raise exception 'FAIL invalid batch accepted';
exception when invalid_parameter_value then raise notice 'PASS: invalid batch rejected'; end $$;
begin;
select wa_candidate.capture('11111111-1111-4111-8111-111111111111','[{"rollback":true}]');
rollback;
select pg_temp.check_ok((select count(*)=3 from wa_candidate.receipts),'capture rolls back atomically');
select * from wa_candidate.claim('11111111-1111-4111-8111-111111111111') \gset first_
select pg_temp.check_ok(:'first_event'::jsonb->>'id'='synthetic','claim correct route');
select pg_temp.check_ok(not wa_candidate.finish('22222222-2222-4222-8222-222222222222',:first_receipt_id,:first_fence,'committed'),'wrong route cannot finish');
update wa_candidate.receipts set lease_until=clock_timestamp()-interval '1 second' where id=:first_receipt_id;
select * from wa_candidate.claim('11111111-1111-4111-8111-111111111111') \gset next_
select pg_temp.check_ok(:first_receipt_id=:next_receipt_id and :next_fence>:first_fence,'expired lease reclaimed with new fence');
select pg_temp.check_ok(not wa_candidate.finish('11111111-1111-4111-8111-111111111111',:first_receipt_id,:first_fence,'committed'),'stale lease cannot commit');
select pg_temp.check_ok(wa_candidate.finish('11111111-1111-4111-8111-111111111111',:next_receipt_id,:next_fence,'committed'),'new lease commits');
select pg_temp.check_ok((select payload is null and state='committed' from wa_candidate.receipts where id=:next_receipt_id),'committed payload erased');
select pg_temp.check_ok((wa_candidate.capture('11111111-1111-4111-8111-111111111111','[{"id":"synthetic","text":"hello"}]'))[1]=:next_receipt_id,'committed duplicate same tombstone');
select * from wa_candidate.claim('11111111-1111-4111-8111-111111111111') \gset unknown_
select pg_temp.check_ok(wa_candidate.finish('11111111-1111-4111-8111-111111111111',:unknown_receipt_id,:unknown_fence,'quarantine'),'unknown retained');
select pg_temp.check_ok((select payload->>'unknown'='true' and state='quarantine' from wa_candidate.receipts where id=:unknown_receipt_id),'quarantine preserves recoverable event');
update wa_candidate.receipts set retain_until=clock_timestamp()-interval '1 second' where id=:unknown_receipt_id;
select pg_temp.check_ok(wa_candidate.expire()=1,'expire quarantined payload');
select pg_temp.check_ok((select payload is null and state='expired' and reason='retention_expired' from wa_candidate.receipts where id=:unknown_receipt_id),'expiry visible not silent');
select * from wa_candidate.claim('22222222-2222-4222-8222-222222222222') \gset other_
select pg_temp.check_ok(wa_candidate.finish('22222222-2222-4222-8222-222222222222',:other_receipt_id,:other_fence,'retry'),'transient retry');
select pg_temp.check_ok((select state='pending' and payload is not null and available_at>clock_timestamp() from wa_candidate.receipts where id=:other_receipt_id),'retry delayed and retained');
