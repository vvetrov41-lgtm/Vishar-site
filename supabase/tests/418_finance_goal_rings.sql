-- 418_finance_goal_rings.sql
--
-- Net goal rings (20261228060000), end to end with invented people and amounts:
-- off by default, who may read and record, caps against fresh Statistics
-- figures, one event per key, debt carried forward, and no money row touched.
-- Months are relative to now, so the test does not expire.

begin;
select no_plan();

create temporary table t on commit drop as
select date_trunc('month', now() at time zone 'Europe/London')::date as this_month,
       (date_trunc('month', now() at time zone 'Europe/London') - interval '1 month')::date as last_month;
grant select on t to authenticated;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into auth.users (id, email) values
  ('41800000-0000-4000-8000-000000000001', 'goals-owner@example.test'),
  ('41800000-0000-4000-8000-000000000002', 'goals-viewer@example.test'),
  ('41800000-0000-4000-8000-000000000003', 'goals-one-artist@example.test'),
  ('41800000-0000-4000-8000-000000000004', 'goals-unlisted@example.test');
insert into public.profiles (id, email, display_name, role, is_active)
select id, email, 'Synthetic', case when email like 'goals-owner%' then 'owner' else 'booking_manager' end::public.crm_role, true
from auth.users where id::text like '41800000-%';
insert into public.artists (id, slug, display_name) values
  ('418a0000-0000-4000-8000-000000000001', 'synthetic-goal-a', 'Artist A'),
  ('418a0000-0000-4000-8000-000000000002', 'synthetic-goal-b', 'Artist B');
insert into public.artist_memberships (profile_id, artist_id, access_level, can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active)
select p.id::uuid, a.id::uuid, 'manager', p.id not like '%3' or a.id like '%1', false, false, false, true
from (values ('41800000-0000-4000-8000-000000000002'), ('41800000-0000-4000-8000-000000000003'),
             ('41800000-0000-4000-8000-000000000004')) p(id)
cross join (values ('418a0000-0000-4000-8000-000000000001'), ('418a0000-0000-4000-8000-000000000002')) a(id)
on conflict (profile_id, artist_id) do nothing;
insert into public.clients (id, full_name, workspace_id)
select ('418c0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid, 'Synthetic client', a.workspace_id
from public.artists a where a.slug like 'synthetic-goal-%';
insert into public.projects (id, client_id, status, title, artist_id)
select ('418d0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid,
  ('418c0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid, 'active', 'Synthetic project', a.id
from public.artists a where a.slug like 'synthetic-goal-%';

-- A: 5 x 1000, rent 180 each, net 4100, goal 4000: surplus 100.
-- B: 3 x 1000, net 2460, goal 3000: short 540, 440 after the credit.
create function pg_temp.sessions(p_artist integer, p_month date, p_count integer, p_price numeric) returns void
language sql set search_path = pg_catalog, public as $$
  insert into public.sessions (id, client_id, project_id, artist_id, appointment_type, status, start_at, end_at, price, currency, payment_status)
  select gen_random_uuid(), ('418c0000-0000-4000-8000-00000000000' || p_artist)::uuid,
    ('418d0000-0000-4000-8000-00000000000' || p_artist)::uuid, ('418a0000-0000-4000-8000-00000000000' || p_artist)::uuid, 'tattoo_session', 'completed',
    (p_month::timestamp at time zone 'Europe/London') + make_interval(days => n, hours => case when p_price is null then 15 else 10 end),
    (p_month::timestamp at time zone 'Europe/London') + make_interval(days => n, hours => case when p_price is null then 17 else 12 end), p_price, 'GBP', 'paid'
  from generate_series(1, p_count) n;
$$;
select pg_temp.sessions(1, last_month, 5, 1000), pg_temp.sessions(2, last_month, 3, 1000) from t;

create temporary table money_before on commit drop as
select (select count(*) from public.payment_transactions) as transactions,
       (select count(*) from public.payment_requests) as requests,
       (select md5(string_agg(s::text, '' order by s.id)) from public.sessions s) as sessions;

create function pg_temp.act_as(p_n integer, p_extra jsonb default '{}') returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('role', 'authenticated',
    'sub', '41800000-0000-4000-8000-00000000000' || p_n) || p_extra)::text, true);
$$;
create function pg_temp.w() returns uuid language sql security definer as $$
  select workspace_id from public.artists where slug = 'synthetic-goal-b';
$$;
create function pg_temp.record(p_key integer, p_kind text, p_amount bigint default null, p_reserve bigint default null,
  p_unpaid bigint default null, p_reverses integer default null, p_note text default null, p_seen bigint default null,
  p_month date default null, p_artist integer default 2) returns text language sql as $$
  select public.record_rent_reserve_event(pg_temp.w(), ('418e0000-0000-4000-8000-0000000000' || lpad(p_key::text, 2, '0'))::uuid,
    ('418a0000-0000-4000-8000-00000000000' || p_artist)::uuid, coalesce(p_month, (select last_month from t)), p_kind,
    p_amount, p_reserve, p_unpaid, ('418e0000-0000-4000-8000-0000000000' || lpad(p_reverses::text, 2, '0'))::uuid, p_note, p_seen) ->> 'status';
$$;
create function pg_temp.refused(p_args text) returns text language plpgsql as $$
begin
  execute format('select pg_temp.record(20, %s)', p_args);
  return 'recorded';
exception when others then
  return sqlerrm;
end;
$$;
grant execute on function pg_temp.act_as(integer, jsonb), pg_temp.w(), pg_temp.refused(text),
  pg_temp.record(integer, text, bigint, bigint, bigint, integer, text, bigint, date, integer) to authenticated;

-- ------------------------------------------------------------ closed surface

select is((select count(*)::int from crm_private.finance_goal_groups), 0, 'the migration configures nobody');
select ok(not exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  cross join unnest(array['anon', 'authenticated', 'service_role']) role
  where n.nspname = 'crm_private' and c.relkind = 'r' and (c.relname like 'finance_goal_%' or c.relname = 'rent_reserve_events')
    and (not c.relrowsecurity or has_table_privilege(role, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))),
  'every table has RLS and no API role holds any right on it');
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join unnest(array['anon', 'authenticated', 'service_role']) role
  where has_function_privilege(role, p.oid, 'EXECUTE') and (
    (n.nspname = 'crm_private' and p.proname in ('finance_goal_level', 'may_record_rent_reserve', 'finance_goal_shortfall'))
    or (n.nspname = 'public' and p.proname in ('get_finance_goals', 'record_rent_reserve_event') and role <> 'authenticated'))),
  'only signed-in callers reach the two entry points, and nobody the helpers');

set local role authenticated;
select pg_temp.act_as(1);
select is(public.get_finance_goals(), null, 'absent configuration answers nothing');
reset role;

insert into crm_private.finance_goal_groups (workspace_id, first_artist_id, first_workspace_id, second_artist_id, second_workspace_id, surplus_from)
select b.workspace_id, a.id, a.workspace_id, b.id, b.workspace_id, a.id
from public.artists a, public.artists b where a.slug = 'synthetic-goal-a' and b.slug = 'synthetic-goal-b';
insert into crm_private.finance_goal_targets select pg_temp.w(), last_month, 400000, 300000 from t;
insert into crm_private.finance_goal_access values
  (pg_temp.w(), '41800000-0000-4000-8000-000000000001', 'plan_record'),
  (pg_temp.w(), '41800000-0000-4000-8000-000000000002', 'plan_record'),
  (pg_temp.w(), '41800000-0000-4000-8000-000000000003', 'goals');

set local role authenticated;
select is(public.get_finance_goals(), null, 'a configuration is off until it is enabled');
reset role;
update crm_private.finance_goal_groups set enabled = true, planning_enabled = true;

-- ------------------------------------------------------- who may read, record

set local role authenticated;
select is(public.get_finance_goals() #>> '{versions,0,participants,1,netGoal}', '3000.00', 'the listed owner reads the goals');
select is((public.get_finance_goals() ->> 'mayRecord')::boolean, true, 'and may record');
select pg_temp.act_as(2);
select is((public.get_finance_goals() ->> 'mayRecord')::boolean, false, 'a listed viewer who is not an owner reads only');
select throws_ok($$select pg_temp.record(90, 'declare', null, 40000, 54000)$$, '42501', null, 'and cannot record');
select pg_temp.act_as(3);
select is(public.get_finance_goals(), null, 'finance access to one of the two artists is not enough');
select pg_temp.act_as(4);
select is(public.get_finance_goals(), null, 'finance access to both without a listing is not enough');
select pg_temp.act_as(1, '{"client_id":"synthetic"}');
select is(public.get_finance_goals(), null, 'a delegated client token reads nothing');
select throws_ok($$select pg_temp.record(90, 'declare', null, 40000, 54000)$$, '42501', null, 'and records nothing');
select pg_temp.act_as(1);
select is(
  (select (public.get_statistics(array['418a0000-0000-4000-8000-000000000002']::uuid[],
    last_month::timestamp at time zone 'Europe/London', this_month::timestamp at time zone 'Europe/London')
    #>> '{artists,0,current,finance,studio_share,artist_net}')::numeric from t), 2460::numeric, 'B''s net is the Statistics net');

-- --------------------------------------------------------------- allocation

select throws_ok($$select pg_temp.record(1, 'allocate', 100, 40000, 54000, null, null, 44000)$$, '55000', null, 'nothing can be planned before the owner opens the month');
select is(pg_temp.record(2, 'declare', null, 40000, 54000), 'recorded', 'the owner states reserve and unpaid rent');
select throws_ok($$select pg_temp.record(3, 'allocate', 40001, 40000, 54000, null, null, 44000)$$, '55000', null, 'the reserve caps the plan');
select throws_ok($$select pg_temp.record(3, 'allocate', 100, 40000, 54000, null, null, 54000)$$, '55000', null, 'a shortfall that ignores the credit is refused');
select is(pg_temp.record(3, 'allocate', 30000, 40000, 54000, null, null, 44000), 'recorded', 'an allocation within the cap');
select is(pg_temp.record(3, 'allocate', 30000, 40000, 54000, null, null, 44000), 'replayed', 'a resend counts once');
select throws_ok($$select pg_temp.record(3, 'allocate', 100, 40000, 54000, null, null, 44000)$$, '23505', null, 'the same key cannot carry other content');
select throws_ok($$select pg_temp.record(3, 'allocate', 30000, 40000, 54000, null, null, 43999)$$, '23505', null, 'or the same amount decided on another shortfall');
select throws_ok($$select pg_temp.record(3, 'allocate', 30000, 40000, 54000)$$, '23505', null, 'or on none');
select throws_ok($$select pg_temp.record(4, 'allocate', 10001, 40000, 54000, null, null, 44000)$$, '55000', null, 'the cap counts what is already planned');
select is(pg_temp.record(5, 'declare', null, 60000, 35000), 'recorded', 'a corrected statement is a further event');
select throws_ok($$select pg_temp.record(6, 'allocate', 5001, 60000, 35000, null, null, 44000)$$, '55000', null, 'unpaid rent caps the plan too');
select throws_ok($$select pg_temp.record(7, 'allocate', 100, 60000, 35000, null, null, 44000, null, 1)$$, '55000', null, 'the other artist''s month was not opened');
select throws_ok($$select pg_temp.record(8, 'declare', null, 1, 1, null, null, null, (select (this_month + interval '1 month')::date from t))$$, '22023', null, 'a future month cannot be settled');

-- --------------------------------------------------------- debt carried over

select throws_ok($$select pg_temp.record(9, 'repay', 100)$$, '22023', null, 'a repayment belongs to the current month');
select throws_ok($$select pg_temp.record(9, 'repay', 30001, null, null, null, null, null, (select this_month from t))$$, '55000', null, 'no more than the carried debt can be repaid');
select is(pg_temp.record(9, 'repay', 12000, null, null, null, null, null, (select this_month from t)), 'recorded', 'last month''s debt is repaid this month');
select is(
  (select count(*)::int from (values
    ($q$'repay', 100, 1, null$q$), ($q$'repay', 100, null, 1$q$), ($q$'repay', 100, null, null, null, null, 1$q$),
    ($q$'repay', 100, null, null, 3$q$), ($q$'adjust', 100, 1, null, null, 'x'$q$), ($q$'reverse', 30000, null, 1, 3, 'x'$q$),
    ($q$'declare', null, 1, 1, null, null, 1$q$), ($q$'declare', 1, 1, 1$q$)) stray (args)
   where pg_temp.refused(stray.args) is distinct from 'this event carries figures of another kind'), 0, 'a figure of another kind is refused, not ignored');
select throws_ok($$select pg_temp.record(10, 'adjust', -1000, null, null, null, null, null, (select this_month from t))$$, '23514', null, 'an adjustment needs a reason');
select is(pg_temp.record(10, 'adjust', -1000, null, null, null, 'synthetic', null, (select this_month from t)), 'recorded', 'and is recorded with one');
select throws_ok($$select pg_temp.record(11, 'reverse', 30000, null, null, 3, 'synthetic')$$, '55000', null, 'a repaid allocation cannot be cancelled below zero');
select is(jsonb_array_length(public.get_finance_goals() #> '{plan,events}'), 3, 'the plan holds each event once');
select is(public.get_finance_goals() #>> '{plan,declarations,0,unpaidRent}', '350.00', 'and the latest statement');
reset role;

-- Paid work without a price: the month is unknown, so nothing can be planned.
select pg_temp.sessions(1, last_month, 1, null) from t;
set local role authenticated;
select throws_ok($$select pg_temp.record(12, 'allocate', 100, 60000, 35000, null, null, 44000)$$, '55000', null, 'an incomplete month for either artist stops planning');
reset role;
delete from public.sessions where artist_id::text like '418a0000-%' and price is null;

-- ------------------------------------------------------------- append-only

select throws_ok($$update crm_private.rent_reserve_events set note = 'x'$$, '55000', null, 'events cannot be edited');
select throws_ok($$delete from crm_private.rent_reserve_events$$, '55000', null, 'or deleted');
select is((select row(count(*), count(distinct recorded_by), count(*) filter (where shortfall_pence = 44000))::text from crm_private.rent_reserve_events),
  '(5,1,1)', 'the log keeps the author and the shortfall the server read');
select is((select row((select count(*) from public.payment_transactions), (select count(*) from public.payment_requests),
    (select md5(string_agg(s::text, '' order by s.id)) from public.sessions s))::text),
  (select row(transactions, requests, sessions)::text from money_before), 'no payment, request or session changed');

-- An artist who moves to another workspace takes the group out of use.
update public.artists set workspace_id = pg_temp.w() where slug = 'synthetic-goal-a';
set local role authenticated;
select is(public.get_finance_goals(), null, 'a participant outside the pinned workspace switches the group off');
reset role;

select * from finish();
rollback;
