-- 420_shared_finance_goals.sql
--
-- Shared net goals (20261228140000) with invented people and amounts: a named
-- participant without finance access to the other artist reads totals and nothing
-- else, everybody else reads nothing, and the owner's side stays as it was.

begin;
select no_plan();

create temporary table t on commit drop as
select date_trunc('month', now() at time zone 'Europe/London')::date as this_month,
       (date_trunc('month', now() at time zone 'Europe/London') - interval '1 month')::date as last_month;
grant select on t to authenticated;

select set_config('request.jwt.claims', '{"role":"service_role"}', true);
-- 1 owner; 2 participant B; 3 sees A but no finance at all; 4 finance on B, not
-- named; 5 named, but belongs to a third artist; 6 finance on both artists.
insert into auth.users (id, email)
select ('42000000-0000-4000-8000-00000000000' || n)::uuid, 'shared-goals-' || n || '@example.test' from generate_series(1, 6) n;
insert into public.profiles (id, email, display_name, role, is_active)
select id, email, 'Synthetic', case when email like '%-1@%' then 'owner' else 'booking_manager' end::public.crm_role, true
from auth.users where id::text like '42000000-%';
insert into public.artists (id, slug, display_name)
select ('420a0000-0000-4000-8000-00000000000' || n)::uuid, 'synthetic-shared-' || n, 'Artist ' || chr(64 + n) from generate_series(1, 3) n;
insert into public.artist_memberships (profile_id, artist_id, access_level, can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active)
select ('42000000-0000-4000-8000-00000000000' || p)::uuid, ('420a0000-0000-4000-8000-00000000000' || a)::uuid,
  case when p = 2 and a = 1 then 'manager' else 'artist' end::public.artist_access_level, finance, false, false, false, true
-- B also works with A's diary, which must not amount to finance access.
from (values (2, 2, true), (2, 1, false), (3, 1, false), (4, 2, true), (5, 3, true), (6, 1, true), (6, 2, true)) m(p, a, finance)
on conflict (profile_id, artist_id) do nothing;
insert into public.clients (id, full_name, workspace_id)
select ('420c0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid, 'Synthetic client', a.workspace_id
from public.artists a where a.slug like 'synthetic-shared-%';
insert into public.projects (id, client_id, status, title, artist_id)
select ('420d0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid,
  ('420c0000-0000-4000-8000-00000000000' || right(a.id::text, 1))::uuid, 'active', 'Synthetic project', a.id
from public.artists a where a.slug like 'synthetic-shared-%';

-- A: 5 x 1000, net 4100, goal 4000: 100 above. B: nothing earned, goal 1000.
create function pg_temp.sessions(p_artist integer, p_month date, p_count integer, p_price numeric, p_currency text default 'GBP', p_hour integer default 10)
returns void language sql set search_path = pg_catalog, public as $$
  insert into public.sessions (id, client_id, project_id, artist_id, appointment_type, status, start_at, end_at, price, currency, payment_status)
  select gen_random_uuid(), ('420c0000-0000-4000-8000-00000000000' || p_artist)::uuid,
    ('420d0000-0000-4000-8000-00000000000' || p_artist)::uuid, ('420a0000-0000-4000-8000-00000000000' || p_artist)::uuid, 'tattoo_session', 'completed',
    (p_month::timestamp at time zone 'Europe/London') + make_interval(days => n, hours => p_hour),
    (p_month::timestamp at time zone 'Europe/London') + make_interval(days => n, hours => p_hour + 2), p_price, p_currency, 'paid'
  from generate_series(1, p_count) n;
$$;
select pg_temp.sessions(1, last_month, 5, 1000) from t;

create function pg_temp.act_as(p_n integer, p_extra jsonb default '{}') returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('role', 'authenticated',
    'sub', '42000000-0000-4000-8000-00000000000' || p_n) || p_extra)::text, true);
$$;
create function pg_temp.w() returns uuid language sql security definer as $$
  select workspace_id from public.artists where slug = 'synthetic-shared-2';
$$;
create function pg_temp.shared(p_n integer, p_extra jsonb default '{}') returns jsonb language plpgsql as $$
begin
  perform pg_temp.act_as(p_n, p_extra);
  return public.get_shared_finance_goals((select last_month from t));
end;
$$;
create function pg_temp.record(p_key integer, p_kind text, p_amount bigint, p_reserve bigint default null, p_unpaid bigint default null, p_seen bigint default null)
returns text language sql as $$
  select public.record_rent_reserve_event(pg_temp.w(), ('420e0000-0000-4000-8000-00000000000' || p_key)::uuid,
    '420a0000-0000-4000-8000-000000000002', (select last_month from t), p_kind, p_amount, p_reserve, p_unpaid, null, null, p_seen) ->> 'status';
$$;
grant execute on function pg_temp.act_as(integer, jsonb), pg_temp.w(), pg_temp.shared(integer, jsonb),
  pg_temp.record(integer, text, bigint, bigint, bigint, bigint) to authenticated;

insert into crm_private.finance_goal_groups (workspace_id, first_artist_id, first_workspace_id, second_artist_id, second_workspace_id, surplus_from, enabled, planning_enabled)
select b.workspace_id, a.id, a.workspace_id, b.id, b.workspace_id, a.id, true, true
from public.artists a, public.artists b where a.slug = 'synthetic-shared-1' and b.slug = 'synthetic-shared-2';
insert into crm_private.finance_goal_targets select pg_temp.w(), last_month, 400000, 100000 from t;
insert into crm_private.finance_goal_access (workspace_id, profile_id, level)
select pg_temp.w(), ('42000000-0000-4000-8000-00000000000' || n)::uuid, level
from (values (1, 'plan_record'), (2, 'goals'), (3, 'goals'), (5, 'goals'), (6, 'goals')) v(n, level);

-- ---------------------------------------------------- off until it is issued

select is((select count(*)::int from crm_private.finance_goal_access where shared_goals), 0, 'an access row does not share the goals by itself');
select throws_ok($$update crm_private.finance_goal_access set shared_goals = true where level = 'plan_record'$$, '23514', null, 'sharing never combines with a planning level');
set local role authenticated;
select is(pg_temp.shared(2), null, 'a plain goals row answers nothing here');
create temporary table owner_before on commit drop as
select public.get_finance_goals() as goals, public.get_statistics(
  array['420a0000-0000-4000-8000-000000000001', '420a0000-0000-4000-8000-000000000002']::uuid[],
  last_month::timestamp at time zone 'Europe/London', this_month::timestamp at time zone 'Europe/London') as statistics
from t, lateral (select pg_temp.act_as(1)) act;
reset role;
update crm_private.finance_goal_access set shared_goals = true where level = 'goals';

-- ------------------------------------------- the participant: totals, no more

set local role authenticated;
select is(pg_temp.shared(2) - 'admission', (select jsonb_build_object(
    'month', to_char(last_month, 'YYYY-MM-DD'), 'firstMonth', to_char(last_month, 'YYYY-MM-DD'), 'currency', 'GBP', 'status', 'ready',
    'artistId', '420a0000-0000-4000-8000-000000000002',
    'participants', jsonb_build_array(
      jsonb_build_object('self', false, 'name', 'Artist A', 'goal', 4000.00, 'net', 4100.00, 'creditedIn', 0.00, 'plan', jsonb_build_object('allocated', 0.00, 'debt', 0.00)),
      jsonb_build_object('self', true, 'name', 'Artist B', 'goal', 1000.00, 'net', 0.00, 'creditedIn', 100.00, 'plan', jsonb_build_object('allocated', 0.00, 'debt', 0.00)))) from t),
  'the whole answer: goals, net after rent, the one-way credit and nothing else');
select is(public.get_finance_goals(), null, 'the owner''s read stays closed to them');
select throws_ok($$select pg_temp.record(1, 'declare', null, 40000, 54000)$$, '42501', null, 'and so does recording');
select throws_ok($$select * from crm_private.finance_goal_access$$, '42501', null, 'and the private tables');
select ok((select not coalesce((s #>> '{artists,0,finance}')::boolean, false) and s #> '{artists,0,current,finance}' is not distinct from 'null'::jsonb
    from (select public.get_statistics(array['420a0000-0000-4000-8000-000000000001']::uuid[],
      last_month::timestamp at time zone 'Europe/London', this_month::timestamp at time zone 'Europe/London') as s from t) x),
  'Statistics still shows them no finance of the other artist');
select is(public.get_shared_finance_goals((select (this_month + interval '1 month')::date from t)), null, 'a future month answers nothing');
select is(public.get_shared_finance_goals((select last_month + 1 from t)), null, 'nor does a date that is not a month');
select is(public.get_shared_finance_goals((select (last_month - interval '1 month')::date from t)), null, 'nor a month before the first goal');

-- ----------------------------------------------------------- everybody else

select is(pg_temp.shared(2, '{"client_id":"synthetic"}'), null, 'a delegated client token reads nothing');
select is(pg_temp.shared(3), null, 'a named viewer without finance access reads nothing');
select is(pg_temp.shared(4), null, 'finance access without the owner''s row reads nothing');
select is(pg_temp.shared(5), null, 'a named member of a third artist reads nothing');
select is(pg_temp.shared(6), null, 'finance access to both belongs to the owner''s read');
select isnt(public.get_finance_goals(), null, 'which answers them as before');
select ok(not has_function_privilege('anon', 'public.get_shared_finance_goals(date)', 'execute'), 'signed-out callers cannot run it');

-- ------------------------------------------------- plan totals, never events

select pg_temp.act_as(1);
select is(pg_temp.record(1, 'declare', null, 40000, 54000), 'recorded', 'the owner still opens a month');
select is(pg_temp.record(2, 'allocate', 30000, 40000, 54000, 90000), 'recorded', 'and plans from the reserve');
select is(pg_temp.shared(2) #> '{participants,1}', '{"self":true,"name":"Artist B","goal":1000.00,"net":0.00,"creditedIn":100.00,"plan":{"allocated":300.00,"debt":300.00}}'::jsonb,
  'the participant sees the planned total and the debt beside an unchanged net');
select pg_temp.act_as(1);
select is(pg_temp.record(3, 'declare', null, 100, 54000), 'recorded', 'a corrected statement below the plan');
select is(pg_temp.shared(2) #> '{participants,1,plan}', '{"allocated":null,"debt":300.00}'::jsonb, 'a plan that needs review shows no planned total');
reset role;

-- ------------------------------------------- unknown figures, changed access

select pg_temp.sessions(1, last_month, 1, 1000, 'EUR', 15) from t;
set local role authenticated;
select is((select (s ->> 'status', s #> '{participants,0,net}', s #> '{participants,1,net}', s #> '{participants,1,creditedIn}')::text from pg_temp.shared(2) s),
  '(incomplete,null,null,null)', 'another currency at either artist hides every net');
reset role;
delete from public.sessions where artist_id = '420a0000-0000-4000-8000-000000000001' and currency = 'EUR';
select isnt(pg_temp.shared(2), null, 'and the answer is back once the month is complete');

savepoint before_access;
update public.profiles set is_active = false where id = '42000000-0000-4000-8000-000000000002';
select is(pg_temp.shared(2), null, 'a deactivated profile reads nothing');
rollback to before_access;
update public.artist_memberships set can_view_finance = false where profile_id = '42000000-0000-4000-8000-000000000002';
select is(pg_temp.shared(2), null, 'nor one that lost its own finance access');
rollback to before_access;
update public.workspace_memberships set is_active = false where profile_id = '42000000-0000-4000-8000-000000000002';
select is(pg_temp.shared(2), null, 'nor one that left their artist''s workspace');
rollback to before_access;
update crm_private.finance_goal_groups set enabled = false;
select is(pg_temp.shared(2), null, 'nor anyone while the group is off');
rollback to before_access;
update public.artists set workspace_id = (select workspace_id from public.artists where slug = 'synthetic-shared-3') where slug = 'synthetic-shared-1';
select is(pg_temp.shared(2), null, 'nor after either artist left the pinned workspace');
rollback to before_access;
insert into crm_private.finance_goal_groups (workspace_id, first_artist_id, first_workspace_id, second_artist_id, second_workspace_id, enabled)
select c.workspace_id, c.id, c.workspace_id, b.id, b.workspace_id, true from public.artists b, public.artists c where b.slug = 'synthetic-shared-2' and c.slug = 'synthetic-shared-3';
insert into crm_private.finance_goal_access select workspace_id, '42000000-0000-4000-8000-000000000002', 'goals', true from public.artists where slug = 'synthetic-shared-3';
select is(pg_temp.shared(2), null, 'nor a profile named in two groups');
rollback to before_access;

-- ------------------------------- one admission, one opaque name for the answer

create temporary table admitted on commit drop as
select pg_temp.shared(2) ->> 'admission' as a, null::text as b, null::text as again, null::text as moved;
select matches((select a from admitted), '^[0-9a-f]{64}$', 'the answer carries an opaque name for the admission');
select is((select public.get_shared_finance_goals(this_month) ->> 'admission' from t), (select a from admitted), 'the same one for every month');
select ok(not exists (select 1 from crm_private.finance_goal_access x join crm_private.finance_goal_groups y using (workspace_id)
  cross join lateral unnest(array[x.admission, x.profile_id, x.workspace_id, y.first_artist_id, y.second_artist_id]) id
  where pg_temp.shared(2)::text like '%' || id || '%' and id <> '420a0000-0000-4000-8000-000000000002'),
  'and no raw group, workspace, profile or other artist id');
-- The owner withdraws group A and issues group B: artist C with the same own artist.
delete from crm_private.finance_goal_access where profile_id = '42000000-0000-4000-8000-000000000002';
select is(pg_temp.shared(2), null, 'withdrawn: nothing');
insert into crm_private.finance_goal_groups (workspace_id, first_artist_id, first_workspace_id, second_artist_id, second_workspace_id, enabled)
select c.workspace_id, c.id, c.workspace_id, b.id, b.workspace_id, true from public.artists b, public.artists c where b.slug = 'synthetic-shared-2' and c.slug = 'synthetic-shared-3';
insert into crm_private.finance_goal_targets select c.workspace_id, last_month, 200000, 100000 from t, public.artists c where c.slug = 'synthetic-shared-3';
insert into crm_private.finance_goal_access (workspace_id, profile_id, level, shared_goals)
select workspace_id, '42000000-0000-4000-8000-000000000002', 'goals', true from public.artists where slug = 'synthetic-shared-3';
set local role authenticated;
select is((select (s ->> 'artistId', s #>> '{participants,0,name}')::text from pg_temp.shared(2) s),
  '(420a0000-0000-4000-8000-000000000002,"Artist C")', 'the new group answers for the same own artist');
reset role;
update admitted set b = pg_temp.shared(2) ->> 'admission';
-- Group A issued again, then the same row over a changed pair.
delete from crm_private.finance_goal_access where profile_id = '42000000-0000-4000-8000-000000000002';
insert into crm_private.finance_goal_access (workspace_id, profile_id, level, shared_goals)
values (pg_temp.w(), '42000000-0000-4000-8000-000000000002', 'goals', true);
update admitted set again = pg_temp.shared(2) ->> 'admission';
update crm_private.finance_goal_groups g set first_artist_id = c.id, first_workspace_id = c.workspace_id, surplus_from = null
from public.artists c where c.slug = 'synthetic-shared-3' and g.workspace_id = pg_temp.w();
update admitted set moved = pg_temp.shared(2) ->> 'admission';
select is((select count(distinct v)::int from admitted, unnest(array[a, b, again, moved]) v), 4,
  'another group, a new admission and a changed pair each get another name');
rollback to before_access;

-- ------------------------------------------------------- the owner's side

set local role authenticated;
select pg_temp.act_as(1);
select is(public.get_finance_goals() - 'plan', (select goals - 'plan' from owner_before), 'the owner''s goals are unchanged');
select is((select public.get_statistics(
    array['420a0000-0000-4000-8000-000000000001', '420a0000-0000-4000-8000-000000000002']::uuid[],
    last_month::timestamp at time zone 'Europe/London', this_month::timestamp at time zone 'Europe/London') #> '{artists}' from t),
  (select statistics #> '{artists}' from owner_before), 'and so are their Statistics');
reset role;

select * from finish();
rollback;
