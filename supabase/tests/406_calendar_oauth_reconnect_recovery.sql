-- 406_calendar_oauth_reconnect_recovery.sql
--
-- #1596: calendar jobs that died on an expired grant return to the queue after a
-- reconnect, and only when artist, account, destination, appointment version and
-- appointment state still match. Synthetic data; no Google API is called.

begin;
select no_plan();

select ok(
  not has_function_privilege(r, 'crm_private.recover_calendar_outbox_after_reconnect(uuid)', 'EXECUTE'),
  r || ' cannot call the recovery helper directly')
from unnest(array['anon','authenticated','service_role']) as r;
select ok(
  not has_function_privilege(r, 'crm_private.snapshot_calendar_oauth_dead_job()', 'EXECUTE'),
  r || ' cannot call the snapshot trigger function')
from unnest(array['anon','authenticated','service_role']) as r;
select ok(
  not has_table_privilege(r, 'crm_private.calendar_oauth_dead_jobs', 'SELECT,INSERT,UPDATE,DELETE'),
  r || ' has no access to the recorded destinations')
from unnest(array['anon','authenticated','service_role']) as r;
select ok(
  has_function_privilege('service_role','public.set_calendar_connection_metadata(uuid,text,text,boolean)','EXECUTE')
  and not has_function_privilege('authenticated','public.set_calendar_connection_metadata(uuid,text,text,boolean)','EXECUTE'),
  'reconnect metadata stays backend-only');

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, email) values
  ('c4060000-0000-4000-8000-000000000001', 'recovery-owner@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('c4060000-0000-4000-8000-000000000001', 'recovery-owner@example.test', 'Recovery Owner', 'owner', true);
update public.artist_memberships
set access_level = 'owner', can_view_finance = true, can_manage_finance = true,
    can_manage_sessions = true, can_manage_integrations = true, is_active = true
where profile_id = 'c4060000-0000-4000-8000-000000000001'
  and artist_id = 'a1111111-1111-4111-8111-111111111111';

insert into public.artist_integrations (
  artist_id, integration_type, provider, integration_key, external_account_label, configuration, is_enabled
) values (
  'a1111111-1111-4111-8111-111111111111', 'calendar', 'google', 'google_calendar_vladimir',
  'recovery-artist@example.test',
  '{"calendar_id":"studio-a@example.test","oauth_scope":"calendar.events","connection_mode":"worker_oauth"}'::jsonb,
  true
);

insert into public.clients (id, full_name, email) values
  ('c4060000-0000-4000-8000-000000000002', 'Synthetic Recovery Client', 'recovery-client@example.test');
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'c4060000-0000-4000-8000-000000000003', 'c4060000-0000-4000-8000-000000000002',
  'a1111111-1111-4111-8111-111111111111', 'PENDING', 'c4060000-0000-4000-8000-000000000004',
  repeat('e', 64), 'accepted', 'complete', 'Synthetic Recovery Client', 'recovery-client@example.test',
  '2026-08-05', now()
);
insert into public.projects (id, client_id, enquiry_id, artist_id, title, status, currency) values (
  'c4060000-0000-4000-8000-000000000005', 'c4060000-0000-4000-8000-000000000002',
  'c4060000-0000-4000-8000-000000000003', 'a1111111-1111-4111-8111-111111111111',
  'Recovery project', 'active', 'GBP'
);

-- Helpers. Each scenario leaves at most one due calendar job behind it.
create function pg_temp.as_owner() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"c4060000-0000-4000-8000-000000000001","role":"authenticated"}', true)::text::void;
$$;
create function pg_temp.as_backend() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true)::text::void;
$$;
create function pg_temp.book(p_day int) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  perform pg_temp.as_owner();
  v_id := (public.schedule_appointment(
    'a1111111-1111-4111-8111-111111111111', 'c4060000-0000-4000-8000-000000000002', 'tattoo_session',
    date_trunc('day', now()) + make_interval(days => p_day, hours => 9),
    date_trunc('day', now()) + make_interval(days => p_day, hours => 16),
    'confirmed', 'c4060000-0000-4000-8000-000000000003', 'c4060000-0000-4000-8000-000000000005',
    'Synthetic recovery test') ->> 'appointment_id')::uuid;
  perform pg_temp.as_backend();
  return v_id;
end;
$$;
-- Lease everything due and report one result for each leased job.
create function pg_temp.drain(p_succeeded boolean, p_error text default null) returns int language plpgsql as $$
declare r record; v_count int := 0;
begin
  perform pg_temp.as_backend();
  for r in select * from public.claim_calendar_outbox('calendar-worker-recovery', 20, 120) loop
    perform public.record_calendar_outbox_result(
      r.outbox_id, 'calendar-worker-recovery', r.calendar_version, p_succeeded,
      case when p_succeeded and r.kind <> 'calendar_cancel' then 'evt' || replace(r.session_id::text, '-', '') end,
      p_error);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
create function pg_temp.reconnect() returns int language plpgsql as $$
begin
  perform pg_temp.as_backend();
  return (public.set_calendar_connection_metadata(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir',
    'recovery-artist@example.test', true) ->> 'recovered_calendar_jobs')::int;
end;
$$;
create function pg_temp.job(p_session uuid, p_kind text default 'calendar_create')
returns public.integration_outbox language sql as $$
  select o.* from public.integration_outbox o
  where o.session_id = p_session and o.kind::text = p_kind
  order by (o.payload ->> 'calendar_version')::int desc limit 1;
$$;
-- Take a finished scenario's job out of later counts.
create function pg_temp.retire(p_session uuid) returns void language sql as $$
  delete from public.integration_outbox where session_id = p_session;
$$;
create temporary table s (name text primary key, id uuid);

-- 1. The confirmed incident: create dies on the first attempt, reconnect revives it.
insert into s values ('create', pg_temp.book(30));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'the create job is leased and fails on the grant');
select is((pg_temp.job((select id from s where name='create'))).status::text, 'dead', 'an expired grant is terminal');
select results_eq(
  $$ select calendar_id, account_label, recovery_count from crm_private.calendar_oauth_dead_jobs
     where outbox_id = (pg_temp.job((select id from s where name='create'))).id $$,
  $$ values ('studio-a@example.test', 'recovery-artist@example.test', 0) $$,
  'the destination it failed against is recorded');
create temporary table before_recovery as
  select * from public.integration_outbox where session_id = (select id from s where name='create');

select is(pg_temp.reconnect(), 1, 'reconnect returns the job to the queue');
select results_eq(
  $$ select id, dedupe_key, payload, attempt_count, status::text, last_error_code
     from public.integration_outbox where session_id = (select id from s where name='create') $$,
  $$ select id, dedupe_key, payload, attempt_count, 'pending', null::text from before_recovery $$,
  'same row, dedupe key, payload and attempt count');
select is(
  (select count(*)::int from public.activity_log
   where event_type = 'outbox.calendar_oauth_recovered'
     and outbox_id = (pg_temp.job((select id from s where name='create'))).id),
  1, 'the recovery is audited once');
select is(pg_temp.reconnect(), 0, 'a duplicate reconnect changes nothing');
select is(pg_temp.drain(true), 1, 'the revived job is claimable and valid');
select is(
  (select calendar_sync_status::text from public.sessions where id = (select id from s where name='create')),
  'synced', 'the appointment ends synced');
select is(pg_temp.reconnect(), 0, 'a succeeded job is never replayed');

-- 2. Other terminal codes stay dead.
insert into s values ('code', pg_temp.book(31));
select is(pg_temp.drain(false, 'calendar_token_invalid'), 1, 'another terminal code');
select is(pg_temp.reconnect(), 0, 'only an expired grant is recovered');
select pg_temp.retire((select id from s where name='code'));

-- 3. A job with no recorded destination (one that died before this migration).
insert into s values ('legacy', pg_temp.book(32));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'legacy shape fails');
delete from crm_private.calendar_oauth_dead_jobs
  where outbox_id = (pg_temp.job((select id from s where name='legacy'))).id;
select is(pg_temp.reconnect(), 0, 'without a recorded destination nothing is replayed');
select pg_temp.retire((select id from s where name='legacy'));

-- 4. Destination calendar or account changed since the failure.
insert into s values ('destination', pg_temp.book(33));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'destination scenario fails');
update public.artist_integrations
  set configuration = jsonb_set(configuration, '{calendar_id}', '"studio-b@example.test"')
  where integration_key = 'google_calendar_vladimir';
select is(pg_temp.reconnect(), 0, 'a different destination calendar is not written to');
update public.artist_integrations
  set configuration = jsonb_set(configuration, '{calendar_id}', '"studio-a@example.test"')
  where integration_key = 'google_calendar_vladimir';
update crm_private.calendar_oauth_dead_jobs set account_label = 'someone-else@example.test'
  where outbox_id = (pg_temp.job((select id from s where name='destination'))).id;
select is(pg_temp.reconnect(), 0, 'a different Google account is not written to');
update crm_private.calendar_oauth_dead_jobs set account_label = 'recovery-artist@example.test'
  where outbox_id = (pg_temp.job((select id from s where name='destination'))).id;

update public.sessions set calendar_provider = 'google', calendar_event_id = 'evtalreadythere'
  where id = (select id from s where name='destination');
select is(pg_temp.reconnect(), 0, 'a create is not replayed once the appointment has an event id');
update public.sessions set calendar_provider = 'none', calendar_event_id = null
  where id = (select id from s where name='destination');
update public.integration_outbox set payload = jsonb_set(payload, '{appointment_type}', '"video_consultation"')
  where id = (pg_temp.job((select id from s where name='destination'))).id;
select is(pg_temp.reconnect(), 0, 'a job for another appointment type is not replayed');
update public.integration_outbox set payload = jsonb_set(payload, '{appointment_type}', '"tattoo_session"')
  where id = (pg_temp.job((select id from s where name='destination'))).id;
update public.artist_integrations set is_enabled = false where integration_key = 'google_calendar_vladimir';
select is(
  crm_private.recover_calendar_outbox_after_reconnect('a1111111-1111-4111-8111-111111111111'),
  0, 'a disabled integration recovers nothing');
update public.artist_integrations set is_enabled = true where integration_key = 'google_calendar_vladimir';

update public.integration_outbox set last_error_code = 'calendar_not_configured'
  where id = (pg_temp.job((select id from s where name='destination'))).id;
select is(pg_temp.reconnect(), 0, 'calendar_not_configured is not revived before a first recovery');
update public.integration_outbox set last_error_code = 'calendar_provider_rejected'
  where id = (pg_temp.job((select id from s where name='destination'))).id;
select is(pg_temp.reconnect(), 0, 'a later non-OAuth failure is not revived despite the recorded destination');
update public.integration_outbox set last_error_code = 'calendar_oauth_expired'
  where id = (pg_temp.job((select id from s where name='destination'))).id;
select is(
  (select crm_private.recover_calendar_outbox_after_reconnect(a.id)
   from public.artists a where a.slug = 'kristina'),
  0, 'another artist cannot recover this job while its own connection is healthy');
select is((pg_temp.job((select id from s where name='destination'))).status::text, 'dead',
  'the other artist left it dead');

-- 5. Disconnect recovers nothing.
select is(
  (public.set_calendar_connection_metadata('a1111111-1111-4111-8111-111111111111',
     'google_calendar_vladimir', 'recovery-artist@example.test', false) ->> 'recovered_calendar_jobs')::int,
  0, 'a disconnect recovers nothing');
select is((pg_temp.job((select id from s where name='destination'))).status::text, 'dead', 'still dead');
select is(pg_temp.reconnect(), 1, 'matching destination and account recover it');
select pg_temp.retire((select id from s where name='destination'));

-- 6. Stale version, cancelled appointment and past appointment.
insert into s values ('stale', pg_temp.book(34));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'stale scenario fails');
update public.sessions set calendar_version = calendar_version + 1
  where id = (select id from s where name='stale');
select is(pg_temp.reconnect(), 0, 'an older appointment version is not replayed');
select pg_temp.retire((select id from s where name='stale'));

insert into s values ('cancelled-create', pg_temp.book(35));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'cancelled scenario fails');
update public.sessions set status = 'cancelled', cancelled_at = now()
  where id = (select id from s where name='cancelled-create');
select is(pg_temp.reconnect(), 0, 'a create for a cancelled appointment is not replayed');
select pg_temp.retire((select id from s where name='cancelled-create'));

insert into s values ('past', pg_temp.book(36));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'past scenario fails');
update public.sessions
  set start_at = date_trunc('day', now()) - interval '3 days' + interval '9 hours',
      end_at = date_trunc('day', now()) - interval '3 days' + interval '16 hours'
  where id = (select id from s where name='past');
select is(pg_temp.reconnect(), 0, 'a finished appointment is not created after the fact');
select pg_temp.retire((select id from s where name='past'));

-- 7. calendar_update waits for provider proof; calendar_cancel is safe to repeat.
insert into s values ('synced', pg_temp.book(37));
select is(pg_temp.drain(true), 1, 'appointment synced first');
select pg_temp.as_owner();
select public.reschedule_appointment((select id from s where name='synced'),
  date_trunc('day', now()) + interval '38 days 9 hours',
  date_trunc('day', now()) + interval '38 days 16 hours');
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'the update fails on the grant');
select ok(
  exists(select 1 from crm_private.calendar_oauth_dead_jobs
         where outbox_id = (pg_temp.job((select id from s where name='synced'), 'calendar_update')).id),
  'the update destination is recorded for a later, proof-based slice');
select is(pg_temp.reconnect(), 0, 'an update is not replayed without provider proof');
select is((pg_temp.job((select id from s where name='synced'), 'calendar_update')).status::text,
  'dead', 'the update stays visible as dead');
select pg_temp.retire((select id from s where name='synced'));

insert into s values ('cancel', pg_temp.book(39));
select is(pg_temp.drain(true), 1, 'appointment synced before cancelling');
select pg_temp.as_owner();
select public.set_appointment_status((select id from s where name='cancel'), 'cancelled');
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'the cancel fails on the grant');
select is(pg_temp.reconnect(), 1, 'the cancel is replayed');
select is(pg_temp.drain(true), 1, 'and completes');
select is(
  (select calendar_event_id from public.sessions where id = (select id from s where name='cancel')),
  null, 'the projection is cleared');

-- 8. A repeated expired grant does not loop; only the next reconnect revives it.
insert into s values ('repeat', pg_temp.book(40));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'first failure');
select is(pg_temp.reconnect(), 1, 'first recovery');
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'the grant fails again');
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 0, 'nothing is leased while dead');
select is(pg_temp.reconnect(), 1, 'the next reconnect revives it once');
select is(
  (select recovery_count from crm_private.calendar_oauth_dead_jobs
   where outbox_id = (pg_temp.job((select id from s where name='repeat'))).id),
  2, 'two recoveries recorded');

-- 9. The OAuth callback rolls the connection back after the RPC: the revived job
--    dies as calendar_not_configured and the next good reconnect revives it.
update public.integration_outbox set status = 'dead', last_error_code = 'calendar_not_configured'
  where id = (pg_temp.job((select id from s where name='repeat'))).id;
select is(pg_temp.reconnect(), 1, 'a previously revived job survives a rolled back reconnect');
select pg_temp.retire((select id from s where name='repeat'));

insert into s values ('never-oauth', pg_temp.book(41));
select is(pg_temp.drain(true), 1, 'sync before the unrelated failure');
update public.integration_outbox set status = 'dead', last_error_code = 'calendar_not_configured'
  where id = (pg_temp.job((select id from s where name='never-oauth'))).id;
update public.sessions set calendar_provider = 'none', calendar_event_id = null, calendar_sync_status = 'failed'
  where id = (select id from s where name='never-oauth');
select is(pg_temp.reconnect(), 0, 'calendar_not_configured alone is not recovered');
select pg_temp.retire((select id from s where name='never-oauth'));

-- 10. The fenced Contacts connect path reaches the same recovery.
insert into s values ('fenced', pg_temp.book(42));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'fenced scenario fails');
create temporary table before_fenced as
  select public.inspect_google_contacts_oauth_connection(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir') as b;
select lives_ok($$
  select public.connect_google_contacts_oauth_generation(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir', 'recovery-artist@example.test',
    (b->>'integrationId')::uuid, (b->>'bindingUpdatedAt')::timestamptz, (b->>'generation')::uuid,
    'c4060000-0000-4000-8000-0000000000aa') from before_fenced
$$, 'the fenced connect succeeds');
select is((pg_temp.job((select id from s where name='fenced'))).status::text, 'pending',
  'the fenced connect path requeues the job');
select pg_temp.retire((select id from s where name='fenced'));

-- 11. A fault inside recovery must not roll the connection back.
insert into s values ('fault', pg_temp.book(43));
select is(pg_temp.drain(false, 'calendar_oauth_expired'), 1, 'fault scenario fails');
update public.artist_integrations set is_enabled = false where integration_key = 'google_calendar_vladimir';
create function pg_temp.refuse() returns trigger language plpgsql as $$
begin raise exception 'synthetic recovery fault'; end;
$$;
create trigger zz_refuse_requeue before update of status on public.integration_outbox
  for each row when (new.status = 'pending') execute function pg_temp.refuse();
select is(pg_temp.reconnect(), null, 'a recovery fault is reported as null');
select ok(
  (select is_enabled from public.artist_integrations where integration_key = 'google_calendar_vladimir'),
  'the connection itself stays committed');
select is((pg_temp.job((select id from s where name='fault'))).status::text, 'dead', 'the job stays dead and visible');

select * from finish();
rollback;
