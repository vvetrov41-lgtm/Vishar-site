-- Personal availability policy, exact artist scope, no provider roundtrip
-- for fresh/private holds, cleanup of a previously projected hold, and
-- compatibility with older Worker leases. All fixtures roll back.
begin;
select no_plan();

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, email) values
  ('f9111111-1111-4111-8111-111111111111', 'availability-calendar-manager@example.test');

insert into public.profiles (id, email, display_name, role, is_active) values
  ('f9111111-1111-4111-8111-111111111111', 'availability-calendar-manager@example.test',
   'Availability Calendar Manager', 'booking_manager', true);

-- Calendar integration management is deliberately false. Managing Time Off is
-- a scheduling capability, not a credential-management capability.
insert into public.artist_memberships (
  profile_id, artist_id, access_level,
  can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active
) values
  ('f9111111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111',
   'manager', false, false, true, false, true),
  ('f9111111-1111-4111-8111-111111111111',
   'a2222222-2222-4222-8222-222222222222',
   'manager', false, false, true, false, true);

create function pg_temp.calendar_availability_claims(p text) returns void language sql as $$
  select set_config('request.jwt.claims', p, true)::void;
$$;
grant execute on function pg_temp.calendar_availability_claims(text)
  to authenticated, service_role;

-- Configure synthetic provider metadata before blocks exist. This exercises the
-- exact Vladimir/Kristina route keys without creating reconciliation jobs yet.
select public.set_calendar_connection_metadata(
  'a1111111-1111-4111-8111-111111111111',
  'google_calendar_vladimir',
  'vladimir-calendar@example.test',
  true
);
select public.set_calendar_connection_metadata(
  'a2222222-2222-4222-8222-222222222222',
  'google_calendar_kristina',
  'kristina-calendar@example.test',
  true
);

set local role authenticated;
select pg_temp.calendar_availability_claims(
  '{"sub":"f9111111-1111-4111-8111-111111111111","role":"authenticated"}'
);

create temporary table private_hold as
select public.create_artist_availability_block(
  'a1111111-1111-4111-8111-111111111111', 'personal',
  '2099-12-14T00:00:00Z', '2099-12-15T00:00:00Z', true, 'private fixture'
) as result;
grant select on private_hold to authenticated, service_role;

select is((select result ->> 'calendar_operation' from private_hold),
  'none', 'new Vladimir personal hold does not request a provider write');
reset role;
select pg_temp.calendar_availability_claims('{"role":"service_role"}');
select ok((select calendar_projection_suppressed from public.artist_availability_blocks
  where id = (select (result ->> 'availability_block_id')::uuid from private_hold)),
  'private hold explicitly records suppressed projection');
select is((select calendar_sync_status::text from public.artist_availability_blocks
  where id = (select (result ->> 'availability_block_id')::uuid from private_hold)),
  'not_connected', 'private hold is not falsely recorded as provider synced');
select is((select count(*)::int from public.integration_outbox
  where availability_block_id = (select (result ->> 'availability_block_id')::uuid from private_hold)),
  0, 'no outbox job exists for a fresh personal hold');
select throws_ok($q$select crm_private.assert_artist_available(
  'a1111111-1111-4111-8111-111111111111', '2099-12-14T11:00:00Z', '2099-12-14T18:00:00Z'
)$q$, '22023', 'artist availability blocks this time', 'private hold still prohibits booking');
select lives_ok($q$select crm_private.assert_artist_available(
  'a2222222-2222-4222-8222-222222222222', '2099-12-14T11:00:00Z', '2099-12-14T18:00:00Z'
)$q$, 'private hold does not prohibit another artist booking');

-- Reconnect does not recreate a provider event for an intentionally local hold.
select is(crm_private.reconcile_artist_availability_calendar('a1111111-1111-4111-8111-111111111111'),
  0, 'reconnect ignores an intentionally local-only hold');

set local role authenticated;
select pg_temp.calendar_availability_claims(
  '{"sub":"f9111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
select is((public.update_artist_availability_block(
  (select (result ->> 'availability_block_id')::uuid from private_hold), 'personal',
  '2099-12-14T11:00:00Z', '2099-12-15T00:00:00Z', false, 'updated'
) ->> 'calendar_operation'), 'none', 'editing a private hold stays local');
select is((public.cancel_artist_availability_block(
  (select (result ->> 'availability_block_id')::uuid from private_hold)
) ->> 'calendar_operation'), 'none', 'cancel of local-only hold stays local');
reset role;
select pg_temp.calendar_availability_claims('{"role":"service_role"}');
select is((select count(*)::int from public.integration_outbox
  where availability_block_id = (select (result ->> 'availability_block_id')::uuid from private_hold)),
  0, 'local edit and cancel do not introduce an outbox job');
select lives_ok($q$select crm_private.assert_artist_available(
  'a1111111-1111-4111-8111-111111111111', '2099-12-14T11:00:00Z', '2099-12-14T18:00:00Z'
)$q$, 'cancelling a private hold releases availability');
select is(crm_private.reconcile_artist_availability_calendar('a1111111-1111-4111-8111-111111111111'),
  0, 'cancelled local-only hold is not reconciled to provider');

-- A previously projected ordinary hold changes to personal. New Workers
-- can safely remove its verified studio copy without cancelling the hold.
set local role authenticated;
select pg_temp.calendar_availability_claims(
  '{"sub":"f9111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
create temporary table projected_hold as
select public.create_artist_availability_block(
  'a1111111-1111-4111-8111-111111111111', 'holiday',
  '2099-12-18T10:00:00Z', '2099-12-18T17:00:00Z', false, null
) as result;
grant select on projected_hold to authenticated, service_role;
reset role;
select pg_temp.calendar_availability_claims('{"role":"service_role"}');
create temporary table ordinary_claim as
select * from public.claim_calendar_availability_outbox('calendar-availability-worker-legacy', 1, 120);
select is((select count(*)::int from ordinary_claim), 1, 'ordinary hold remains eligible for ordinary projection');
select public.record_calendar_availability_outbox_result(
  (select outbox_id from ordinary_claim), 'calendar-availability-worker-legacy', 0, true,
  'synthetic-projected-event', null
);
set local role authenticated;
select pg_temp.calendar_availability_claims(
  '{"sub":"f9111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
select is(public.update_artist_availability_block(
  (select (result ->> 'availability_block_id')::uuid from projected_hold), 'personal',
  '2099-12-18T10:00:00Z', '2099-12-18T17:00:00Z', false, null
) ->> 'calendar_operation', 'update', 'existing legacy projection queues cleanup');
reset role;
select pg_temp.calendar_availability_claims('{"role":"service_role"}');
select is((select count(*)::int from public.claim_calendar_availability_outbox(
  'calendar-availability-worker-legacy', 10, 120)), 0, 'old Worker cannot claim personal projection cleanup');
create temporary table private_claim as
select * from public.claim_calendar_availability_outbox('calendar-availability-private-pgtap', 10, 120);
select is((select count(*)::int from private_claim), 1, 'upgraded Worker can claim exactly one cleanup');
select throws_ok(
  format('select public.record_calendar_availability_outbox_result(%L, %L, 1, true, %L, null)',
    (select outbox_id from private_claim), 'calendar-availability-private-pgtap', 'incorrect-new-event'),
  '23514', 'calendar availability acknowledgement does not match projection policy',
  'personal cleanup cannot be falsely acknowledged as a provider create/update'
);
select public.record_calendar_availability_outbox_result(
  (select outbox_id from private_claim), 'calendar-availability-private-pgtap', 1, true,
  null, 'calendar_projection_suppressed'
);
select ok((select calendar_projection_suppressed and cancelled_at is null and calendar_event_id is null
  from public.artist_availability_blocks where id = (select (result ->> 'availability_block_id')::uuid from projected_hold)),
  'cleanup retains active hold and clears provider identity');
select throws_ok($q$select crm_private.assert_artist_available(
  'a1111111-1111-4111-8111-111111111111', '2099-12-18T11:00:00Z', '2099-12-18T16:00:00Z'
)$q$, '22023', 'artist availability blocks this time', 'cleanup does not release booking restrictions');
select is(crm_private.reconcile_artist_availability_calendar('a1111111-1111-4111-8111-111111111111'),
  0, 'no repeat provider cleanup after policy acknowledgement');

-- Local-only -> projecting kind is an explicit policy transition.
set local role authenticated;
select pg_temp.calendar_availability_claims(
  '{"sub":"f9111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
select is(public.update_artist_availability_block(
  (select (result ->> 'availability_block_id')::uuid from projected_hold), 'holiday',
  '2099-12-18T10:00:00Z', '2099-12-18T17:00:00Z', false, null
) ->> 'calendar_operation', 'create', 'explicit change to projecting kind resumes normal projection');
create temporary table kristina_personal as
select public.create_artist_availability_block(
  'a2222222-2222-4222-8222-222222222222', 'personal',
  '2099-12-18T10:00:00Z', '2099-12-18T17:00:00Z', false, null
) as result;
grant select on kristina_personal to authenticated, service_role;
select is((select result ->> 'calendar_operation' from kristina_personal),
  'create', 'Kristina personal policy remains unchanged');
reset role;
select pg_temp.calendar_availability_claims('{"role":"service_role"}');
select ok(not (select calendar_projection_suppressed from public.artist_availability_blocks
  where id = (select (result ->> 'availability_block_id')::uuid from projected_hold)),
  'explicit projection transition clears suppression marker');
select ok(not (select calendar_projection_suppressed from public.artist_availability_blocks
  where id = (select (result ->> 'availability_block_id')::uuid from kristina_personal)),
  'other artist has no suppression marker');

select * from finish();
rollback;
