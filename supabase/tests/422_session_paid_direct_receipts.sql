-- 422_session_paid_direct_receipts.sql
-- A project kept an old paid-deposit flag with no ledger row. Receipts equal to
-- the price of one session settle that session only. Synthetic rows, rolled back.
begin;
select no_plan();

update crm_private.visit_outcome_rollout set enabled_from = now() - interval '30 days';
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into auth.users (id,email) values ('ed000000-0000-4000-8000-000000000001','paid-direct@example.test');
insert into public.profiles (id,email,display_name,role,is_active)
values ('ed000000-0000-4000-8000-000000000001','paid-direct@example.test','Direct owner','owner',true);
insert into public.clients (id,full_name) values ('ed000000-0000-4000-8000-000000000002','Direct client');
insert into public.projects (id,client_id,artist_id,status,title,currency,deposit_status,deposit_amount)
select v.id,'ed000000-0000-4000-8000-000000000002',a.id,'active',v.title,'GBP',v.status::public.deposit_status,v.amount
from public.artists a, (values
  ('ed000000-0000-4000-8000-000000000003'::uuid,'Old flag','paid',90),
  ('ed000000-0000-4000-8000-000000000004'::uuid,'No flag','not_required',null)
) v(id,title,status,amount) where a.slug='vladimir';
-- A full, B short, C nothing of its own, D exact net with money returned.
insert into public.sessions (id,artist_id,client_id,project_id,appointment_type,status,start_at,end_at,duration_hours,price,currency)
select v.id,p.artist_id,p.client_id,p.id,'tattoo_session','completed',
       date_trunc('hour',now())-v.ago, date_trunc('hour',now())-v.ago+interval '4 hours',4,500,'GBP'
from public.projects p, (values
  ('ed100000-0000-4000-8000-00000000000a'::uuid, interval '2 days'),
  ('ed100000-0000-4000-8000-00000000000b'::uuid, interval '3 days'),
  ('ed100000-0000-4000-8000-00000000000c'::uuid, interval '4 days'),
  ('ed100000-0000-4000-8000-00000000000d'::uuid, interval '5 days')
) v(id,ago) where p.id='ed000000-0000-4000-8000-000000000003';

create function pg_temp.owner() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"ed000000-0000-4000-8000-000000000001","role":"authenticated"}', true)::void;
$$;
grant execute on function pg_temp.owner() to public;
create temporary table t_r (name text, result jsonb);
grant all on t_r to authenticated;

select pg_temp.owner();
set local role authenticated;
insert into t_r values ('a1', public.record_session_receipt('ed100000-0000-4000-8000-00000000000a',
  'ed200000-0000-4000-8000-000000000001','session_balance',200,'cash'));
insert into t_r values ('a2', public.record_session_receipt('ed100000-0000-4000-8000-00000000000a',
  'ed200000-0000-4000-8000-000000000002','session_balance',300,'bank_transfer'));
insert into t_r values ('b', public.record_session_receipt('ed100000-0000-4000-8000-00000000000b',
  'ed200000-0000-4000-8000-000000000003','session_balance',300,'cash'));
insert into t_r values ('d', public.record_session_receipt('ed100000-0000-4000-8000-00000000000d',
  'ed200000-0000-4000-8000-000000000004','session_balance',499,'cash'));
reset role;

select is((select result->>'payment_status' from t_r where name='a1'), 'part_paid', 'part of the price is not paid');
select is((select result->>'payment_status' from t_r where name='a2'), 'paid', 'the full price in direct receipts is paid');
select is((select result->>'balance_needs_review' from t_r where name='a2'), 'true', 'the old deposit stays reported');
select is((select result->>'payment_status' from t_r where name='b'), 'part_paid', 'a short payment stays part paid');
select is(crm_private.visit_session_finance('ed100000-0000-4000-8000-00000000000b')->>'due', null, 'short: balance still unknown');
select is(crm_private.visit_session_finance('ed100000-0000-4000-8000-00000000000c')->>'due', null, 'the old deposit is not handed to another session');

-- Money returned on D, then the price matches the net: it still needs review.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into public.payment_transactions (idempotency_key,payment_request_id,artist_id,transaction_type,
  direction,amount,currency,status,occurred_at,recorded_by_kind)
select 'ed300000-0000-4000-8000-000000000001', r.id, r.artist_id, 'partial_refund', 'debit', 10, 'GBP',
       'succeeded', now(), 'system'
from public.payment_requests r where r.session_id='ed100000-0000-4000-8000-00000000000d';
update public.sessions set price=489 where id='ed100000-0000-4000-8000-00000000000d';
select is(crm_private.visit_session_finance('ed100000-0000-4000-8000-00000000000d')->>'due', null, 'a refund keeps the session under review');

-- A row left behind before this fix: the audited visit outcome repairs it.
update public.sessions set payment_status='part_paid' where id='ed100000-0000-4000-8000-00000000000a';
create temporary table t_before as select
  (select count(*) from public.payment_transactions) tx,
  (select count(*) from public.payment_requests) req,
  (select count(*) from crm_private.booking_cards) cards,
  (select count(*) from public.automation_jobs) jobs,
  (select count(*) from public.integration_outbox) outbox,
  (select row(start_at,end_at,price,status)::text from public.sessions where id='ed100000-0000-4000-8000-00000000000a') booking;
select pg_temp.owner();
set local role authenticated;
insert into t_r values ('fix', public.record_visit_outcome('ed100000-0000-4000-8000-00000000000a',
  'ed400000-0000-4000-8000-000000000001',0,'attended',
  jsonb_build_object('worked_minutes',240,'final_price',500)));
reset role;
select is((select payment_status::text from public.sessions where id='ed100000-0000-4000-8000-00000000000a'),
  'paid', 'recalculation without new money repairs the badge');
select results_eq($$select tx,req,cards,jobs,outbox,booking from t_before$$,
  $$select (select count(*) from public.payment_transactions), (select count(*) from public.payment_requests),
    (select count(*) from crm_private.booking_cards), (select count(*) from public.automation_jobs),
    (select count(*) from public.integration_outbox),
    (select row(start_at,end_at,price,status)::text from public.sessions where id='ed100000-0000-4000-8000-00000000000a')$$,
  'no new money, message or booking change');

select pg_temp.owner();
set local role authenticated;
select throws_ok($$select public.update_project_deposit('ed000000-0000-4000-8000-000000000004',90,'paid')$$,
  '23514', null, 'a new paid flag without ledger money is refused');
select lives_ok($$select public.update_project_deposit('ed000000-0000-4000-8000-000000000003',90,'paid')$$,
  'the existing old flag can be saved unchanged');
select throws_ok($$select public.update_project_deposit('ed000000-0000-4000-8000-000000000003',120,'paid')$$,
  '23514', null, 'the old flag cannot grow');
reset role;

select * from finish();
rollback;
