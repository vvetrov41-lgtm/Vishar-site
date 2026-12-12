\set ON_ERROR_STOP on
create function pg_temp.check_ok(ok boolean,label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'FAIL: %',label; end if; raise notice 'PASS: %',label; end $$;
-- Use an existing transferred group with an unresolved child, and an
-- independently verified all-committed group. No real data.
select p.id as blocked_id from wa_candidate.receipts p
where p.route_id='77777777-7777-4777-8777-777777777777' and p.transfer_count is not null
and exists(select 1 from wa_candidate.receipts c where c.parent_id=p.id and c.state='quarantine')
order by p.id limit 1 \gset
select p.id as clean_id from wa_candidate.receipts p
where p.route_id='77777777-7777-4777-8777-777777777777' and p.transfer_count=1
and exists(select 1 from wa_candidate.receipts c where c.parent_id=p.id and c.state='committed')
and not exists(select 1 from wa_candidate.receipts c where c.parent_id=p.id and c.state<>'committed')
order by p.id desc limit 1 \gset
update wa_candidate.receipts set terminal_at=clock_timestamp()-interval '31 days'
where id in (:blocked_id,:clean_id) or parent_id in (:blocked_id,:clean_id);
select pg_temp.check_ok(wa_candidate.purge_committed('77777777-7777-4777-8777-777777777777')=2,'fully committed parent and child purged together');
select pg_temp.check_ok((select count(*)=0 from wa_candidate.receipts where id=:clean_id or parent_id=:clean_id),'resolved group fully removed');
select pg_temp.check_ok((select count(*)=1 from wa_candidate.receipts where id=:blocked_id),'unresolved parent not purged');
select pg_temp.check_ok((select count(*)>0 from wa_candidate.receipts where parent_id=:blocked_id and state='quarantine' and payload is not null),'unresolved child payload preserved');
select pg_temp.check_ok(wa_candidate.purge_committed('77777777-7777-4777-8777-777777777777')=0,'no eligible resolved group is a safe no-op');
