-- 406_calendar_oauth_reconnect_recovery.sql
--
-- #1596: a calendar_create that died on an expired grant returns to the queue
-- after a reconnect only when the receipt of the failed attempt still matches the
-- route and the appointment. Synthetic data; no Google API is called.
--
-- One transaction, so now() is constant. Lock contention between two sessions is
-- covered by scripts/test-calendar-recovery-concurrency.sh.

begin;
select no_plan();

select ok(
  not has_function_privilege(r, f, 'EXECUTE'), r || ' cannot execute ' || f)
from unnest(array['anon','authenticated']) as r,
     unnest(array['public.service_record_calendar_attempt(uuid,text,integer,text,text,text)',
                  'public.service_run_calendar_oauth_recovery(integer)',
                  'public.service_claim_calendar_recovery_outbox(text,integer,integer)']) as f;
select ok(
  has_function_privilege('service_role', f, 'EXECUTE'), 'service_role can execute ' || f)
from unnest(array['public.service_record_calendar_attempt(uuid,text,integer,text,text,text)',
                  'public.service_run_calendar_oauth_recovery(integer)',
                  'public.service_claim_calendar_recovery_outbox(text,integer,integer)']) as f;
select ok(
  not has_function_privilege(r, f, 'EXECUTE'), r || ' cannot execute ' || f)
from unnest(array['anon','authenticated','service_role']) as r,
     unnest(array['crm_private.request_calendar_oauth_recovery(uuid,uuid,boolean)',
                  'crm_private.capture_calendar_oauth_dead_proof()',
                  'crm_private.refuse_calendar_receipt_change()',
                  'crm_private.calendar_recovery_route_holds(uuid)',
                  'crm_private.hold_calendar_recovery(uuid)',
                  'crm_private.claim_calendar_outbox_rows(text,integer,integer,boolean)']) as f;
select ok(
  not has_table_privilege(r, t, 'SELECT,INSERT,UPDATE,DELETE'), r || ' has no access to ' || t)
from unnest(array['anon','authenticated','service_role']) as r,
     unnest(array['crm_private.calendar_attempt_receipts','crm_private.calendar_oauth_dead_proofs',
                  'crm_private.calendar_oauth_recovery_sweeps','crm_private.calendar_oauth_recoverable']) as t;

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

create function pg_temp.as_owner() returns void language sql as $$
  select set_config('request.jwt.claims',
    '{"sub":"c4060000-0000-4000-8000-000000000001","role":"authenticated"}', true)::text::void;
$$;
create function pg_temp.as_backend() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true)::text::void;
$$;
create function pg_temp.book(p_day int, p_type public.appointment_type default 'tattoo_session')
returns uuid language plpgsql as $$
declare v_id uuid; v_start timestamptz := date_trunc('day', now()) + make_interval(days => p_day, hours => 9);
begin
  perform pg_temp.as_owner();
  v_id := (public.schedule_appointment(
    'a1111111-1111-4111-8111-111111111111', 'c4060000-0000-4000-8000-000000000002', p_type,
    v_start, v_start + case when p_type = 'tattoo_session' then interval '7 hours' else interval '30 minutes' end,
    'confirmed', 'c4060000-0000-4000-8000-000000000003', 'c4060000-0000-4000-8000-000000000005',
    'Synthetic recovery test') ->> 'appointment_id')::uuid;
  perform pg_temp.as_backend();
  return v_id;
end;
$$;
create function pg_temp.studio(p_calendar text) returns void language sql as $$
  update public.artist_integrations
  set configuration = jsonb_set(configuration, '{calendar_id}', to_jsonb(p_calendar))
  where integration_key = 'google_calendar_vladimir';
$$;
create function pg_temp.job(p_session uuid, p_kind text default 'calendar_create')
returns public.integration_outbox language sql as $$
  select o.* from public.integration_outbox o
  where o.session_id = p_session and o.kind::text = p_kind
  order by (o.payload ->> 'calendar_version')::int desc limit 1;
$$;
create function pg_temp.claim(p_worker text default 'calendar-worker-one') returns int language plpgsql as $$
begin
  perform pg_temp.as_backend();
  return (select count(*) from public.claim_calendar_outbox(p_worker, 20, 120));
end;
$$;
create function pg_temp.claim_requeued(p_worker text default 'calendar-worker-one') returns int
language plpgsql as $$
begin
  perform pg_temp.as_backend();
  return (select count(*) from public.service_claim_calendar_recovery_outbox(p_worker, 20, 120));
end;
$$;
-- What the Worker would send: the destination it has just validated.
create function pg_temp.receipt(
  p_outbox uuid, p_worker text default 'calendar-worker-one', p_calendar text default null,
  p_account text default 'recovery-artist@example.test', p_version int default null
) returns boolean language plpgsql as $$
declare v_calendar text := p_calendar; v_version int := p_version;
begin
  perform pg_temp.as_backend();
  if v_calendar is null then
    select case when o.payload ->> 'appointment_type' = 'video_consultation' then 'primary'
                else i.configuration ->> 'calendar_id' end
      into v_calendar
    from public.integration_outbox o
    join public.artist_integrations i on i.artist_id = o.artist_id and i.integration_type = 'calendar'
    where o.id = p_outbox;
  end if;
  if v_version is null then
    select (o.payload ->> 'calendar_version')::int into v_version
    from public.integration_outbox o where o.id = p_outbox;
  end if;
  return (public.service_record_calendar_attempt(
    p_outbox, p_worker, v_version, 'google_calendar_vladimir', p_account, v_calendar) ->> 'recorded')::boolean;
end;
$$;
create function pg_temp.finish(
  p_outbox uuid, p_error text default 'calendar_oauth_expired', p_worker text default 'calendar-worker-one'
) returns void language plpgsql as $$
declare v_job public.integration_outbox%rowtype;
begin
  perform pg_temp.as_backend();
  select * into v_job from public.integration_outbox where id = p_outbox;
  perform public.record_calendar_outbox_result(
    p_outbox, p_worker, (v_job.payload ->> 'calendar_version')::int, p_error is null,
    case when p_error is null and v_job.kind <> 'calendar_cancel'
      then 'evt' || replace(v_job.session_id::text, '-', '') end,
    p_error);
end;
$$;
-- Claim the one due job, leave a receipt, end it on an expired grant.
create function pg_temp.die(p_session uuid, p_kind text default 'calendar_create') returns text
language plpgsql as $$
declare v_id uuid;
begin
  perform pg_temp.claim();
  v_id := (pg_temp.job(p_session, p_kind)).id;
  perform pg_temp.receipt(v_id);
  perform pg_temp.finish(v_id);
  return (pg_temp.job(p_session, p_kind)).status::text;
end;
$$;
create function pg_temp.reconnect(p_enabled boolean default true) returns void language plpgsql as $$
begin
  perform pg_temp.as_backend();
  perform public.set_calendar_connection_metadata(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir',
    'recovery-artist@example.test', p_enabled);
end;
$$;
create function pg_temp.sweep(p_limit int default 50) returns int language plpgsql as $$
begin
  perform pg_temp.as_backend();
  update crm_private.calendar_oauth_recovery_sweeps set next_run_at = now() where state = 'pending';
  return (public.service_run_calendar_oauth_recovery(p_limit) ->> 'recovered')::int;
end;
$$;
create function pg_temp.state() returns text language sql as $$
  select w.state from crm_private.calendar_oauth_recovery_sweeps w
  where w.artist_id = 'a1111111-1111-4111-8111-111111111111';
$$;
create function pg_temp.retire(p_session uuid) returns void language sql as $$
  delete from public.integration_outbox where session_id = p_session;
$$;
create temporary table s (name text primary key, id uuid);
create function pg_temp.id(p_name text) returns uuid language sql as $$
  select id from s where name = p_name;
$$;

-- 1. The receipt is accepted only for this lease and the route on record.
insert into s values ('create', pg_temp.book(30));
select is(pg_temp.claim(), 1, 'the create job is leased');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id, 'calendar-worker-other'), false,
  'another worker cannot write a receipt for this lease');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id, p_calendar => 'studio-b@example.test'), false,
  'a calendar that is not on record is refused');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id, p_account => 'other@example.test'), false,
  'another Google account is refused');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id, p_version => 999), false,
  'another appointment version is refused');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id), true, 'the validated route is recorded');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id), true, 'recording it again changes nothing');
select is((select count(*)::int from crm_private.calendar_attempt_receipts), 1, 'one receipt per attempt');
select throws_ok($$ update crm_private.calendar_attempt_receipts set calendar_id = 'x' $$,
  '55000', null, 'a receipt cannot be changed');
select pg_temp.finish((pg_temp.job(pg_temp.id('create'))).id);
select is((pg_temp.job(pg_temp.id('create'))).status::text, 'dead', 'an expired grant is terminal');
select is((select count(*)::int from crm_private.calendar_oauth_dead_proofs where consumed_at is null), 1,
  'the dead job has proof');
select is(pg_temp.sweep(), 0, 'nothing is replayed without a reconnect');
create temporary table before_recovery as
  select * from public.integration_outbox where session_id = (select id from s where name = 'create');
select pg_temp.reconnect();
select is((pg_temp.job(pg_temp.id('create'))).status::text, 'dead', 'the reconnect itself requeues nothing');
select is(pg_temp.sweep(), 1, 'the sweep returns the job to the queue');
select results_eq(
  $$ select id, dedupe_key, payload, attempt_count, status::text, last_error_code
     from public.integration_outbox where session_id = (select id from s where name = 'create') $$,
  $$ select id, dedupe_key, payload, attempt_count, 'pending', null::text from before_recovery $$,
  'same row, dedupe key, payload and attempt count');
select is((select count(*)::int from public.activity_log
           where event_type = 'outbox.calendar_oauth_recovered'), 1, 'audited once');
select is((select count(*)::int from crm_private.calendar_oauth_dead_proofs where consumed_at is not null), 1,
  'the proof is consumed with the requeue');
select is(pg_temp.state(), 'done', 'nothing is left');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'a duplicate reconnect replays nothing');
-- Dead again without a lease: the spent proof must not be used twice.
update public.integration_outbox set status = 'dead', last_error_code = 'calendar_oauth_expired'
  where id = (pg_temp.job(pg_temp.id('create'))).id;
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'a consumed proof is not reused');
update public.integration_outbox set status = 'pending', last_error_code = null
  where id = (pg_temp.job(pg_temp.id('create'))).id;
select isnt((pg_temp.job(pg_temp.id('create'))).calendar_recovery_receipt_id, null,
  'the requeued job is bound to the receipt');
select is(pg_temp.claim(), 0, 'an ordinary claim, as an old Worker makes it, does not see it');
select is(pg_temp.claim_requeued(), 1, 'the recovery claim leases it');
select pg_temp.receipt((pg_temp.job(pg_temp.id('create'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('create'))).id, null);
select is((select calendar_sync_status::text from public.sessions where id = pg_temp.id('create')),
  'synced', 'the appointment ends synced');

-- 2. The reviewed repro: attempt on A, route moves to B before the job dies.
insert into s values ('a-to-b', pg_temp.book(31));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('a-to-b'))).id);
select pg_temp.studio('studio-b@example.test');
select pg_temp.finish((pg_temp.job(pg_temp.id('a-to-b'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'reconnecting on B does not replay an attempt made on A');
select is((pg_temp.job(pg_temp.id('a-to-b'))).status::text, 'dead', 'it stays dead and visible');
select pg_temp.studio('studio-a@example.test');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 1, 'back on A the same attempt can be replayed');
select pg_temp.retire(pg_temp.id('a-to-b'));

-- 3. Route moves between resolve and receipt: no receipt, so no proof.
insert into s values ('raced', pg_temp.book(32));
select pg_temp.claim();
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('raced'))).id, p_calendar => 'studio-a@example.test'), false,
  'a route that changed under the Worker is not recorded');
select pg_temp.finish((pg_temp.job(pg_temp.id('raced'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'without proof nothing is replayed');
select pg_temp.studio('studio-a@example.test');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'and reverting the route does not create proof');
select pg_temp.retire(pg_temp.id('raced'));

-- 4. An old Worker, or a job that died before this migration.
insert into s values ('old-worker', pg_temp.book(33));
select pg_temp.claim();
select pg_temp.finish((pg_temp.job(pg_temp.id('old-worker'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'no receipt, no replay');
select is((select count(*)::int from crm_private.calendar_oauth_dead_proofs
           where outbox_id = (pg_temp.job(pg_temp.id('old-worker'))).id), 0, 'no proof is invented');
select pg_temp.retire(pg_temp.id('old-worker'));

-- 5. A receipt belongs to its own lease only.
insert into s values ('lease', pg_temp.book(34));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('lease'))).id);
update public.integration_outbox set lease_expires_at = now() - interval '1 second'
  where id = (pg_temp.job(pg_temp.id('lease'))).id;
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('lease'))).id), false, 'an expired lease writes no receipt');
select is(pg_temp.claim('calendar-worker-two'), 1, 'another worker takes the job over');
select pg_temp.finish((pg_temp.job(pg_temp.id('lease'))).id, p_worker => 'calendar-worker-two');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'the earlier lease''s receipt proves nothing about this one');
select pg_temp.retire(pg_temp.id('lease'));

insert into s values ('retry', pg_temp.book(44));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('retry'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('retry'))).id, 'calendar_provider_unavailable');
update public.integration_outbox set next_attempt_at = now()
  where id = (pg_temp.job(pg_temp.id('retry'))).id;
select pg_temp.claim();
select pg_temp.finish((pg_temp.job(pg_temp.id('retry'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'the previous attempt''s receipt proves nothing about the retry');
select pg_temp.retire(pg_temp.id('retry'));

insert into s values ('re-lease', pg_temp.book(45));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('re-lease'))).id);
update public.integration_outbox set leased_at = leased_at + interval '1 second'
  where id = (pg_temp.job(pg_temp.id('re-lease'))).id;
select pg_temp.finish((pg_temp.job(pg_temp.id('re-lease'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'nor does a receipt from an earlier lease of the same worker');
select pg_temp.retire(pg_temp.id('re-lease'));

-- 6. An earlier attempt on another calendar may have left an event there.
insert into s values ('mixed', pg_temp.book(35));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('mixed'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('mixed'))).id, 'calendar_provider_unavailable');
update public.integration_outbox set next_attempt_at = now()
  where id = (pg_temp.job(pg_temp.id('mixed'))).id;
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.die(pg_temp.id('mixed')), 'dead', 'the second attempt, on B, dies');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'attempts on two destinations are not replayed');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('mixed'));

-- 7. A video consultation goes to primary whatever the studio calendar is.
insert into s values ('video', pg_temp.book(36, 'video_consultation'));
select is(pg_temp.die(pg_temp.id('video')), 'dead', 'the video job dies');
select is((select calendar_id from crm_private.calendar_attempt_receipts
           where outbox_id = (pg_temp.job(pg_temp.id('video'))).id), 'primary', 'recorded as primary');
select pg_temp.studio('studio-b@example.test');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 1, 'a studio calendar change does not affect it');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('video'));

-- 8. Appointment and route state are rechecked before replay.
insert into s values ('state', pg_temp.book(37));
select is(pg_temp.die(pg_temp.id('state')), 'dead', 'state scenario dies');
select pg_temp.reconnect();
update public.sessions set calendar_version = calendar_version + 1 where id = pg_temp.id('state');
select is(pg_temp.sweep(), 0, 'stale version');
update public.sessions set calendar_version = calendar_version - 1 where id = pg_temp.id('state');
select pg_temp.reconnect();
update public.integration_outbox set payload = jsonb_set(payload, '{appointment_type}', '"touch_up"')
  where id = (pg_temp.job(pg_temp.id('state'))).id;
select is(pg_temp.sweep(), 0, 'another appointment type');
update public.integration_outbox set payload = jsonb_set(payload, '{appointment_type}', '"tattoo_session"')
  where id = (pg_temp.job(pg_temp.id('state'))).id;
select pg_temp.reconnect();
update public.sessions set status = 'cancelled', cancelled_at = now() where id = pg_temp.id('state');
select is(pg_temp.sweep(), 0, 'cancelled appointment');
update public.sessions set status = 'confirmed', cancelled_at = null where id = pg_temp.id('state');
select pg_temp.reconnect();
update public.sessions set calendar_provider = 'google', calendar_event_id = 'evtalreadythere'
  where id = pg_temp.id('state');
select is(pg_temp.sweep(), 0, 'an event already exists');
update public.sessions set calendar_provider = 'none', calendar_event_id = null where id = pg_temp.id('state');
select pg_temp.reconnect();
update public.sessions
  set start_at = start_at - interval '400 days', end_at = end_at - interval '400 days'
  where id = pg_temp.id('state');
select is(pg_temp.sweep(), 0, 'finished appointment');
update public.sessions
  set start_at = start_at + interval '400 days', end_at = end_at + interval '400 days'
  where id = pg_temp.id('state');
select pg_temp.reconnect();
update public.artist_integrations set external_account_label = 'someone-else@example.test'
  where integration_key = 'google_calendar_vladimir';
select is(pg_temp.sweep(), 0, 'another Google account on the route');
update public.artist_integrations set external_account_label = 'recovery-artist@example.test'
  where integration_key = 'google_calendar_vladimir';
select pg_temp.reconnect();
update public.artist_integrations set is_enabled = false where integration_key = 'google_calendar_vladimir';
select is(pg_temp.sweep(), 0, 'disabled integration');
update public.artist_integrations set is_enabled = true where integration_key = 'google_calendar_vladimir';
select pg_temp.reconnect();
update public.integration_outbox set last_error_code = 'calendar_provider_rejected'
  where id = (pg_temp.job(pg_temp.id('state'))).id;
select is(pg_temp.sweep(), 0, 'a different terminal code');
select is(pg_temp.state(), 'done', 'and it does not hold the sweep open');
update public.integration_outbox set last_error_code = 'calendar_oauth_expired'
  where id = (pg_temp.job(pg_temp.id('state'))).id;
select pg_temp.reconnect(false);
select is(pg_temp.state(), 'disconnected', 'a disconnect closes the sweep');
select is(pg_temp.sweep(), 0, 'and replays nothing');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 1, 'the next verified connect replays it');
select pg_temp.retire(pg_temp.id('state'));

-- 9. Epoch fencing: the grant in use when an attempt failed cannot revive it.
insert into s values ('epoch', pg_temp.book(38));
insert into s values ('epoch-held', pg_temp.book(39));
-- Both were created at the same now(); fix the order the sweep takes them in.
update public.integration_outbox set created_at = created_at - interval '1 minute'
  where id = (pg_temp.job(pg_temp.id('epoch'))).id;
select is(pg_temp.claim(), 2, 'two jobs leased');
select pg_temp.receipt((pg_temp.job(pg_temp.id('epoch'))).id);
select pg_temp.receipt((pg_temp.job(pg_temp.id('epoch-held'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('epoch'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('epoch-held'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(1), 1, 'one of two, sweep stays open');
select is(pg_temp.state(), 'pending', 'still pending');
select pg_temp.claim_requeued();
select pg_temp.receipt((pg_temp.job(pg_temp.id('epoch'))).id);
select pg_temp.finish((pg_temp.job(pg_temp.id('epoch'))).id);
select is(pg_temp.sweep(), 1, 'only the job from the earlier epoch is taken');
select is((pg_temp.job(pg_temp.id('epoch'))).status::text, 'dead',
  'the job that just failed on the current grant is not retried');
select is(pg_temp.state(), 'done', 'and it does not hold the sweep open');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 1, 'a later reconnect revives it');
select pg_temp.retire(pg_temp.id('epoch'));
select pg_temp.retire(pg_temp.id('epoch-held'));

-- 10. Google is reconnected while an attempt is still in flight.
insert into s values ('in-flight', pg_temp.book(40));
select pg_temp.claim();
select pg_temp.receipt((pg_temp.job(pg_temp.id('in-flight'))).id);
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'nothing is dead yet');
select is(pg_temp.state(), 'done', 'the sweep finishes');
select pg_temp.finish((pg_temp.job(pg_temp.id('in-flight'))).id);
select is(pg_temp.state(), 'pending', 'the late failure on the old grant reopens it');
select is(pg_temp.sweep(), 1, 'and it is replayed without another reconnect');
select pg_temp.retire(pg_temp.id('in-flight'));

-- 11. Updates and cancellations are never replayed.
insert into s values ('update', pg_temp.book(41));
select pg_temp.claim();
select pg_temp.finish((pg_temp.job(pg_temp.id('update'))).id, null);
select pg_temp.as_owner();
select public.reschedule_appointment(pg_temp.id('update'),
  date_trunc('day', now()) + interval '42 days 9 hours', date_trunc('day', now()) + interval '42 days 16 hours');
select is(pg_temp.die(pg_temp.id('update'), 'calendar_update'), 'dead', 'the update dies');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'an update waits for provider proof');
update public.sessions set calendar_provider = 'none', calendar_event_id = null where id = pg_temp.id('update');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'even if the appointment has since lost its event id');
select pg_temp.retire(pg_temp.id('update'));

insert into s values ('cancel', pg_temp.book(43));
select pg_temp.claim();
select pg_temp.finish((pg_temp.job(pg_temp.id('cancel'))).id, null);
select pg_temp.as_owner();
select public.set_appointment_status(pg_temp.id('cancel'), 'cancelled');
select is(pg_temp.die(pg_temp.id('cancel'), 'calendar_cancel'), 'dead', 'the cancel dies');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'a cancel waits for proof of where the event is');
select pg_temp.retire(pg_temp.id('cancel'));

-- 15. A requeued job goes only where the failed attempt was going.
create function pg_temp.requeue(
  p_day int, p_type public.appointment_type default 'tattoo_session'
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  v_id := pg_temp.book(p_day, p_type);
  perform pg_temp.die(v_id);
  perform pg_temp.reconnect();
  perform pg_temp.sweep();
  return v_id;
end;
$$;
create function pg_temp.outcome(p_session uuid) returns text language sql as $$
  select o.status::text || coalesce(' ' || o.last_error_code, '')
  from pg_temp.job(p_session) as o;
$$;
create function pg_temp.account(p_label text) returns void language sql as $$
  update public.artist_integrations set external_account_label = p_label
  where integration_key = 'google_calendar_vladimir';
$$;

insert into s values ('normal', pg_temp.book(46));
select is(pg_temp.claim_requeued(), 0, 'a new job is not a recovery job');
select is(pg_temp.claim(), 1, 'it syncs through the ordinary claim');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('normal'))).id), true, 'with an ordinary receipt');
select pg_temp.retire(pg_temp.id('normal'));

-- Route moves after the sweep, before the claim.
insert into s values ('moved-before', pg_temp.requeue(47));
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.claim_requeued(), 0, 'a moved route is not leased');
select is(pg_temp.outcome(pg_temp.id('moved-before')), 'dead calendar_recovery_route_changed',
  'it is closed with its reason');
select results_eq(
  $$ select calendar_sync_status::text, calendar_last_error_code from public.sessions
     where id = pg_temp.id('moved-before') $$,
  $$ values ('failed', 'calendar_recovery_route_changed') $$,
  'and the appointment shows it');
select pg_temp.studio('studio-a@example.test');
select pg_temp.reconnect();
select is(pg_temp.sweep(), 0, 'it is not requeued again');
select pg_temp.retire(pg_temp.id('moved-before'));

-- Route moves after the claim, before Google.
insert into s values ('moved-after', pg_temp.requeue(48));
select is(pg_temp.claim_requeued(), 1, 'leased while the route holds');
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('moved-after'))).id), false,
  'the new route is refused');
select is(pg_temp.outcome(pg_temp.id('moved-after')), 'dead calendar_recovery_route_changed',
  'and the job is closed');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('moved-after'));

insert into s values ('resolved-old', pg_temp.requeue(49));
select pg_temp.claim_requeued();
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('resolved-old'))).id,
  p_calendar => 'studio-a@example.test'), false, 'a route read before the move is refused too');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('resolved-old'));

-- Video stays on primary, and primary belongs to one account.
insert into s values ('video-studio', pg_temp.requeue(50, 'video_consultation'));
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.claim_requeued(), 1, 'a studio change does not stop a video job');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('video-studio'))).id), true, 'it is admitted to primary');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('video-studio'));

insert into s values ('video-account', pg_temp.requeue(51, 'video_consultation'));
select pg_temp.account('someone-else@example.test');
select is(pg_temp.claim_requeued(), 0, 'another account''s primary is not leased');
select is(pg_temp.outcome(pg_temp.id('video-account')), 'dead calendar_recovery_route_changed',
  'and the video job is closed');
select pg_temp.account('recovery-artist@example.test');
select pg_temp.retire(pg_temp.id('video-account'));

insert into s values ('video-late', pg_temp.requeue(52, 'video_consultation'));
select pg_temp.claim_requeued();
select pg_temp.account('someone-else@example.test');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('video-late'))).id,
  p_account => 'someone-else@example.test'), false, 'nor admitted after the claim');
select is(pg_temp.outcome(pg_temp.id('video-late')), 'dead calendar_recovery_route_changed',
  'and it is closed');
select pg_temp.account('recovery-artist@example.test');
select pg_temp.retire(pg_temp.id('video-late'));

insert into s values ('disabled', pg_temp.requeue(53));
update public.artist_integrations set is_enabled = false where integration_key = 'google_calendar_vladimir';
select is(pg_temp.claim_requeued(), 0, 'a disabled connection is not leased');
update public.artist_integrations set is_enabled = true where integration_key = 'google_calendar_vladimir';
select pg_temp.retire(pg_temp.id('disabled'));

-- A claim limit smaller than the backlog must not let the rest through.
insert into s values ('backlog-one', pg_temp.requeue(58));
insert into s values ('backlog-two', pg_temp.requeue(59));
select pg_temp.studio('studio-b@example.test');
select pg_temp.as_backend();
select is((select count(*)::int
           from public.service_claim_calendar_recovery_outbox('calendar-worker-one', 1, 120)), 0,
  'nothing beyond the limit is leased either');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('backlog-one'));
select pg_temp.retire(pg_temp.id('backlog-two'));

-- Missing provenance fails closed, at either step.
insert into s values ('lost', pg_temp.requeue(54));
delete from crm_private.calendar_attempt_receipts
  where id = (pg_temp.job(pg_temp.id('lost'))).calendar_recovery_receipt_id;
select is(pg_temp.claim_requeued(), 0, 'no receipt, no lease');
select is(pg_temp.claim(), 0, 'and it never becomes an ordinary job');
select is(pg_temp.outcome(pg_temp.id('lost')), 'dead calendar_recovery_route_changed', 'it is closed');
select pg_temp.retire(pg_temp.id('lost'));

insert into s values ('lost-late', pg_temp.requeue(55));
select pg_temp.claim_requeued();
delete from crm_private.calendar_attempt_receipts
  where id = (pg_temp.job(pg_temp.id('lost-late'))).calendar_recovery_receipt_id;
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('lost-late'))).id), false, 'no receipt, no send');
select is(pg_temp.outcome(pg_temp.id('lost-late')), 'dead calendar_recovery_route_changed', 'closed too');
select pg_temp.retire(pg_temp.id('lost-late'));

-- A stale lease can neither send nor close the job.
insert into s values ('stale', pg_temp.requeue(56));
select pg_temp.claim_requeued();
update public.integration_outbox set lease_expires_at = now() - interval '1 second'
  where id = (pg_temp.job(pg_temp.id('stale'))).id;
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('stale'))).id), false, 'an expired lease is not admitted');
select is(pg_temp.claim_requeued('calendar-worker-two'), 1, 'another worker takes it over');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('stale'))).id,
  p_calendar => 'studio-b@example.test'), false, 'the old worker is refused');
select is(pg_temp.outcome(pg_temp.id('stale')), 'leased', 'without touching the new lease');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('stale'))).id, 'calendar-worker-two'), true,
  'the current lease is admitted');
-- It fails on the new grant: only a later epoch may bring it back.
select pg_temp.finish((pg_temp.job(pg_temp.id('stale'))).id, p_worker => 'calendar-worker-two');
select is(pg_temp.sweep(), 0, 'not on the grant it just failed with');
create temporary table first_binding as
  select (pg_temp.job(pg_temp.id('stale'))).calendar_recovery_receipt_id as id;
select pg_temp.reconnect();
select is(pg_temp.sweep(), 1, 'the next epoch requeues it');
select isnt((pg_temp.job(pg_temp.id('stale'))).calendar_recovery_receipt_id,
  (select id from first_binding), 'bound to the latest attempt');
select pg_temp.retire(pg_temp.id('stale'));

-- Rescheduled after the sweep: retired as obsolete, not reported as a route change.
insert into s values ('obsolete', pg_temp.requeue(57));
update public.sessions set calendar_version = calendar_version + 1 where id = pg_temp.id('obsolete');
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.claim_requeued(), 1, 'the superseded job is still leased');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('obsolete'))).id), false, 'but not admitted');
select is(pg_temp.outcome(pg_temp.id('obsolete')), 'leased', 'and not closed as a route change');
select pg_temp.finish((pg_temp.job(pg_temp.id('obsolete'))).id, 'calendar_recovery_unverified');
select is((pg_temp.job(pg_temp.id('obsolete'))).status::text, 'succeeded', 'it is retired');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('obsolete'));

-- 16. The same admission is asked again after the token request. Whatever
-- changed in between must turn the first yes into a no.
create function pg_temp.admitted(p_day int, p_type public.appointment_type default 'tattoo_session')
returns uuid language plpgsql as $$
declare v_id uuid;
begin
  v_id := pg_temp.requeue(p_day, p_type);
  perform pg_temp.claim_requeued();
  if not pg_temp.receipt((pg_temp.job(v_id)).id) then
    raise exception 'first admission refused';
  end if;
  return v_id;
end;
$$;
-- The Worker repeats what it validated before the token request.
create function pg_temp.again(p_session uuid, p_calendar text default 'studio-a@example.test')
returns boolean language sql as $$
  select pg_temp.receipt((pg_temp.job(p_session)).id, p_calendar => p_calendar,
    p_version => ((pg_temp.job(p_session)).payload ->> 'calendar_version')::int);
$$;

insert into s values ('unchanged', pg_temp.admitted(60));
select is(pg_temp.again(pg_temp.id('unchanged')), true, 'nothing changed: admitted again');
select is((select count(*)::int from crm_private.calendar_attempt_receipts
           where outbox_id = (pg_temp.job(pg_temp.id('unchanged'))).id), 2,
  'still one receipt per attempt');
select pg_temp.retire(pg_temp.id('unchanged'));

insert into s values ('mid-route', pg_temp.admitted(61));
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.again(pg_temp.id('mid-route')), false, 'route moved during the token request');
select is(pg_temp.outcome(pg_temp.id('mid-route')), 'dead calendar_recovery_route_changed', 'closed');
select pg_temp.studio('studio-a@example.test');
select pg_temp.retire(pg_temp.id('mid-route'));

insert into s values ('mid-disconnect', pg_temp.admitted(62));
select pg_temp.reconnect(false);
select is(pg_temp.again(pg_temp.id('mid-disconnect')), false, 'disconnected during the token request');
select is(pg_temp.outcome(pg_temp.id('mid-disconnect')), 'dead calendar_recovery_route_changed', 'closed');
select pg_temp.reconnect();
select pg_temp.retire(pg_temp.id('mid-disconnect'));

insert into s values ('mid-video', pg_temp.admitted(63, 'video_consultation'));
select pg_temp.account('someone-else@example.test');
select is(pg_temp.again(pg_temp.id('mid-video'), 'primary'), false, 'primary of another account');
select pg_temp.account('recovery-artist@example.test');
select pg_temp.retire(pg_temp.id('mid-video'));

insert into s values ('mid-reschedule', pg_temp.admitted(64));
select pg_temp.as_owner();
select public.reschedule_appointment(pg_temp.id('mid-reschedule'),
  date_trunc('day', now()) + interval '66 days 9 hours', date_trunc('day', now()) + interval '66 days 16 hours');
select pg_temp.as_backend();
select is((select public.service_record_calendar_attempt(o.id, 'calendar-worker-one',
    (o.payload ->> 'calendar_version')::int, 'google_calendar_vladimir', 'recovery-artist@example.test',
    'studio-a@example.test') ->> 'recorded'
  from public.integration_outbox o
  where o.session_id = pg_temp.id('mid-reschedule') and o.calendar_recovery_receipt_id is not null),
  'false', 'rescheduled during the token request');
select pg_temp.retire(pg_temp.id('mid-reschedule'));

insert into s values ('mid-cancel', pg_temp.admitted(68));
select pg_temp.as_owner();
select public.set_appointment_status(pg_temp.id('mid-cancel'), 'cancelled');
select is(pg_temp.again(pg_temp.id('mid-cancel')), false, 'cancelled during the token request');
select pg_temp.retire(pg_temp.id('mid-cancel'));

insert into s values ('mid-lease', pg_temp.admitted(69));
update public.integration_outbox set lease_expires_at = now() - interval '1 second'
  where id = (pg_temp.job(pg_temp.id('mid-lease'))).id;
select is(pg_temp.again(pg_temp.id('mid-lease')), false, 'lease expired during the token request');
select is(pg_temp.claim_requeued('calendar-worker-two'), 1, 'another worker takes over');
select is(pg_temp.again(pg_temp.id('mid-lease')), false, 'and the first one stays refused');
select is(pg_temp.outcome(pg_temp.id('mid-lease')), 'leased', 'without closing the new lease');
select pg_temp.retire(pg_temp.id('mid-lease'));

-- 17. An ordinary create asks the same question before it writes. A refusal is an
-- ordinary failure: the job waits and is retried, and nothing is marked synced.
insert into s values ('waits', pg_temp.book(70));
select pg_temp.claim();
select pg_temp.studio('studio-b@example.test');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('waits'))).id, p_calendar => 'studio-a@example.test'),
  false, 'route moved: no admission');
select pg_temp.studio('studio-a@example.test');
select pg_temp.finish((pg_temp.job(pg_temp.id('waits'))).id, 'calendar_admission_unverified');
select is(pg_temp.outcome(pg_temp.id('waits')), 'failed calendar_admission_unverified', 'kept for retry, not dead');
select ok((pg_temp.job(pg_temp.id('waits'))).next_attempt_at > now(), 'with a backoff');
select is((select calendar_sync_status::text from public.sessions where id = pg_temp.id('waits')), 'failed',
  'and the appointment does not look synced');
update public.integration_outbox set next_attempt_at = now() where session_id = pg_temp.id('waits');
select is(pg_temp.claim('calendar-worker-two'), 1, 'claimed again');
select is(pg_temp.receipt((pg_temp.job(pg_temp.id('waits'))).id, 'calendar-worker-two'), true, 'admitted');
select pg_temp.retire(pg_temp.id('waits'));

-- 12. 121 jobs: bounded batches, and an interrupted batch loses nothing.
create temporary table bulk as
  select pg_temp.book(100 + n) as id from generate_series(0, 120) as n;
do $$
declare v_row record;
begin
  loop
    exit when pg_temp.claim() = 0;
    for v_row in select id from public.integration_outbox where status = 'leased' loop
      perform pg_temp.receipt(v_row.id);
      perform pg_temp.finish(v_row.id);
    end loop;
  end loop;
end;
$$;
select is((select count(*)::int from public.integration_outbox
           where session_id in (select id from bulk) and status = 'dead'), 121, '121 dead jobs');
select pg_temp.reconnect();
savepoint interrupted;
select is(pg_temp.sweep(), 50, 'a batch inside a transaction that will fail');
rollback to savepoint interrupted;
select is((select count(*)::int from public.integration_outbox
           where session_id in (select id from bulk) and status = 'dead'), 121, 'rolled back whole');
select is((select count(*)::int from crm_private.calendar_oauth_dead_proofs p
           join public.integration_outbox o on o.id = p.outbox_id
           where o.session_id in (select id from bulk) and p.consumed_at is null), 121, 'no proof consumed');
select is(pg_temp.sweep(), 50, 'first batch');
select is(pg_temp.state(), 'pending', 'more to do');
select is(pg_temp.sweep(), 50, 'second batch');
select is(pg_temp.state(), 'pending', 'more to do');
select is(pg_temp.sweep(), 21, 'third batch');
select is(pg_temp.state(), 'done', 'finished');
select is(pg_temp.sweep(), 0, 'nothing twice');
select is((select count(*)::int from public.integration_outbox
           where session_id in (select id from bulk) and status = 'pending'), 121, 'all requeued');

-- 13. Entry checks.
select pg_temp.as_backend();
select throws_ok($$ select public.service_run_calendar_oauth_recovery(0) $$, '22023', null, 'limit below 1');
select throws_ok($$ select public.service_run_calendar_oauth_recovery(51) $$, '22023', null, 'limit above 50');
select pg_temp.as_owner();
select throws_ok($$ select public.service_run_calendar_oauth_recovery(1) $$, '42501', null,
  'an owner session is not the backend');
select throws_ok(
  $$ select public.service_record_calendar_attempt(gen_random_uuid(), 'calendar-worker-one', 1, 'k', 'a', 'c') $$,
  '42501', null, 'receipts are backend-only');

-- 14. The fenced Contacts connect path opens a recovery epoch too.
select pg_temp.as_backend();
create temporary table before_fenced as
  select public.inspect_google_contacts_oauth_connection(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir') as b,
    (select epoch from crm_private.calendar_oauth_recovery_sweeps) as epoch;
select lives_ok($$
  select public.connect_google_contacts_oauth_generation(
    'a1111111-1111-4111-8111-111111111111', 'google_calendar_vladimir', 'recovery-artist@example.test',
    (b->>'integrationId')::uuid, (b->>'bindingUpdatedAt')::timestamptz, (b->>'generation')::uuid,
    'c4060000-0000-4000-8000-0000000000aa') from before_fenced
$$, 'the fenced connect succeeds');
select is((select epoch from crm_private.calendar_oauth_recovery_sweeps),
  (select epoch + 1 from before_fenced), 'one new epoch');
select is(pg_temp.state(), 'pending', 'and a pending sweep');

select * from finish();
rollback;
