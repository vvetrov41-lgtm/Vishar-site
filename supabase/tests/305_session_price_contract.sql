-- 305_session_price_contract.sql

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

select ok(
  has_function_privilege(
    'authenticated',
    'public.set_appointment_price(uuid,numeric)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.set_appointment_price(uuid,numeric)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'service_role',
    'public.set_appointment_price(uuid,numeric)',
    'EXECUTE'
  ),
  'only signed-in CRM operators can enter an appointment price'
);

insert into auth.users (id, email) values
  ('f7111111-1111-4111-8111-111111111111', 'price-manager@example.test');

insert into public.profiles (id, email, display_name, role, is_active) values
  ('f7111111-1111-4111-8111-111111111111', 'price-manager@example.test',
   'Price Manager', 'booking_manager', true);

insert into public.artist_memberships (
  profile_id, artist_id, access_level,
  can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active
) values (
  'f7111111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'manager', true, true, true, false, true
);

insert into public.clients (id, full_name, email) values (
  'f7211111-1111-4111-8111-111111111111',
  'Price Contract Client',
  'price-contract@example.test'
);

insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key,
  intake_fingerprint, status, intake_state, submitted_full_name,
  submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'f7311111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'ENQ-2099-9711',
  'f7411111-1111-4111-8111-111111111111',
  repeat('7', 64),
  'accepted', 'complete', 'Price Contract Client',
  'price-contract@example.test', '2026-08-05', now()
);

insert into public.projects (
  id, client_id, enquiry_id, artist_id, title, status, currency
) values (
  'f7511111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'f7311111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'Price contract project', 'active', 'GBP'
);

insert into public.sessions (
  id, project_id, client_id, enquiry_id, artist_id, appointment_type,
  status, start_at, end_at, duration_hours, currency
) values
(
  'f7611111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'f7311111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  'tattoo_session', 'proposed',
  date_trunc('hour', now()) + interval '20 days', date_trunc('hour', now()) + interval '20 days 7 hours',
  7, 'GBP'
),
(
  'f7622222-2222-4222-8222-222222222222',
  null,
  'f7211111-1111-4111-8111-111111111111',
  null,
  'a1111111-1111-4111-8111-111111111111',
  'in_person_consultation', 'proposed',
  date_trunc('hour', now()) + interval '21 days', date_trunc('hour', now()) + interval '21 days 30 minutes',
  0.5, 'GBP'
);

create function pg_temp.price_claims(p text) returns void language sql as $$
  select set_config('request.jwt.claims', p, true)::void;
$$;
grant execute on function pg_temp.price_claims(text) to authenticated, service_role;

set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);

select is(
  public.set_appointment_price(
    'f7611111-1111-4111-8111-111111111111',
    980.00
  ) ->> 'changed',
  'true',
  'a finance manager can set the exact tattoo session price'
);

reset role;
select is(
  (select price from public.sessions
   where id = 'f7611111-1111-4111-8111-111111111111'),
  980.00::numeric,
  'the exact price is stored on the session'
);

set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);

select throws_ok(
  $$ select public.set_appointment_price(
    'f7622222-2222-4222-8222-222222222222',
    50.00
  ) $$,
  '23514', null,
  'a consultation cannot acquire a price'
);

select throws_ok(
  $$ select public.set_appointment_price(
    'f7611111-1111-4111-8111-111111111111',
    980.001
  ) $$,
  '22023', null,
  'session price has at most two decimal places'
);

create temporary table priced_booking_result (payload jsonb);
grant insert, select on priced_booking_result to authenticated;

insert into priced_booking_result(payload)
select public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session',
  date_trunc('hour', now()) + interval '60 days',
  date_trunc('hour', now()) + interval '60 days 7 hours',
  'proposed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',
  null,
  910.00
);

reset role;
select is(
  (select s.price
   from public.sessions s
   where s.id = (
     select (payload ->> 'appointment_id')::uuid
     from priced_booking_result
   )),
  910.00::numeric,
  'booking with an explicit price stores appointment and price atomically'
);

set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);

select is(
  (select payload ->> 'price' from priced_booking_result),
  '910.00',
  'priced booking response reports the stored explicit price'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.schedule_appointment_with_price(uuid,uuid,appointment_type,timestamptz,timestamptz,session_status,uuid,uuid,text,numeric)',
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.schedule_appointment_with_price(uuid,uuid,appointment_type,timestamptz,timestamptz,session_status,uuid,uuid,text,numeric)',
    'EXECUTE'
  ),
  'priced booking is available only to a signed-in CRM operator'
);

reset role;

select is(
  (select count(*)::int
   from public.activity_log
   where session_id = 'f7611111-1111-4111-8111-111111111111'
     and event_type = 'appointment.price_changed'),
  1,
  'price changes are audited'
);


-- New bookings without an explicit price use the saved tariff, not a
-- transient client-side suggestion. Direct historical fixtures stay intact.
select ok(
  not has_function_privilege('authenticated',
    'crm_private.apply_new_session_default_price(uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated',
    'crm_private.schedule_appointment_without_default_price(uuid,uuid,appointment_type,timestamptz,timestamptz,session_status,uuid,uuid,text)', 'EXECUTE'),
  'default pricing and the raw booking core remain private'
);

create temporary table automatic_price_results (name text, payload jsonb);
grant select, insert on automatic_price_results to authenticated;

set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
insert into automatic_price_results values ('project_day', public.schedule_session(
  'f7511111-1111-4111-8111-111111111111',
  date_trunc('hour', now()) + interval '71 days',
  date_trunc('hour', now()) + interval '71 days 7 hours', 'draft', null));
insert into automatic_price_results values ('appointment_short', public.schedule_appointment(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111', 'tattoo_session',
  date_trunc('hour', now()) + interval '72 days',
  date_trunc('hour', now()) + interval '72 days 3 hours', 'draft',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111', null));
insert into automatic_price_results values ('consultation', public.schedule_appointment(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111', 'in_person_consultation',
  date_trunc('hour', now()) + interval '73 days',
  date_trunc('hour', now()) + interval '73 days 30 minutes', 'draft',
  null, null, null));
reset role;

select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'project_day'),
  980.00::numeric, 'project scheduling persists the configured full-day price');
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'appointment_short'),
  420.00::numeric, 'ordinary scheduling persists the configured hourly price');
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'consultation'),
  null::numeric, 'consultation remains free');

-- Project-specific rate takes precedence; a replay is not a price edit.
update public.projects set hourly_rate = 120
where id = 'f7511111-1111-4111-8111-111111111111';
set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
insert into automatic_price_results values ('project_override', public.schedule_session(
  'f7511111-1111-4111-8111-111111111111',
  date_trunc('hour', now()) + interval '74 days',
  date_trunc('hour', now()) + interval '74 days 7 hours', 'draft', null));
insert into automatic_price_results values ('replay', public.schedule_appointment(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111', 'tattoo_session',
  date_trunc('hour', now()) + interval '72 days',
  date_trunc('hour', now()) + interval '72 days 3 hours', 'draft',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111', null));
reset role;
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'project_override'),
  840.00::numeric, 'individual project hourly rate overrides the artist day rate');
select is((select payload ->> 'replayed' from automatic_price_results where name = 'replay'),
  'true', 'ordinary booking replay is identified');
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'replay'),
  420.00::numeric, 'replay does not recalculate after the rate changes');


-- Exercise the actual confirmation + manual receipt path, without real clients
-- or outbound messages. This transaction is rolled back by pgTAP.
update public.projects set hourly_rate = null
where id = 'f7511111-1111-4111-8111-111111111111';
set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}'
);
insert into automatic_price_results values ('confirmed_day', public.schedule_session(
  'f7511111-1111-4111-8111-111111111111',
  date_trunc('hour', now()) + interval '76 days',
  date_trunc('hour', now()) + interval '76 days 7 hours', 'confirmed', null));
insert into automatic_price_results values ('receipt', public.record_session_receipt(
  (select (payload ->> 'session_id')::uuid from automatic_price_results where name = 'confirmed_day'),
  'f7811111-1111-4111-8111-111111111111', 'deposit', 100.00, 'studio_direct'));
reset role;
select is((select payload ->> 'confirmed' from automatic_price_results where name = 'receipt'),
  'true', 'manual deposit is recorded for an automatically priced session');
select is((select e.reason from automatic_price_results r
  cross join lateral crm_private.booking_card_eligibility((r.payload ->> 'session_id')::uuid) e
  where r.name = 'confirmed_day'), 'ready', 'confirmed booking with a paid deposit is card-eligible');
select is((select e.remaining_balance from automatic_price_results r
  cross join lateral crm_private.booking_card_eligibility((r.payload ->> 'session_id')::uuid) e
  where r.name = 'confirmed_day'), 880.00::numeric, 'booking card uses stored price less the actual deposit');

-- A different artist must never inherit the first artist's rates.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
insert into auth.users (id, email) values
  ('f7911111-1111-4111-8111-111111111111', 'price-manager-k@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('f7911111-1111-4111-8111-111111111111', 'price-manager-k@example.test',
   'Price Manager K', 'booking_manager', true);
insert into public.artist_memberships (
  profile_id, artist_id, access_level, can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active
) values (
  'f7911111-1111-4111-8111-111111111111',
  'a2222222-2222-4222-8222-222222222222', 'manager', true, true, true, false, true
);
insert into public.clients (id, full_name, email, workspace_id)
select 'f7922222-2222-4222-8222-222222222222', 'Price Contract Client K',
  'price-contract-k@example.test', a.workspace_id from public.artists a
where a.id = 'a2222222-2222-4222-8222-222222222222';
insert into public.projects (id, client_id, artist_id, title, status, currency)
values ('f7933333-3333-4333-8333-333333333333', 'f7922222-2222-4222-8222-222222222222',
  'a2222222-2222-4222-8222-222222222222', 'Price contract project K', 'active', 'GBP');
delete from crm_private.artist_session_pricing where artist_id = 'a2222222-2222-4222-8222-222222222222';
set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7911111-1111-4111-8111-111111111111","role":"authenticated"}'
);
insert into automatic_price_results values ('no_tariff', public.schedule_session(
  'f7933333-3333-4333-8333-333333333333',
  date_trunc('hour', now()) + interval '77 days',
  date_trunc('hour', now()) + interval '77 days 7 hours', 'draft', null));
reset role;
insert into crm_private.artist_session_pricing
  (artist_id, currency, hourly_rate, full_day_rate, full_day_hours)
values ('a2222222-2222-4222-8222-222222222222', 'GBP', 110.00, 650.00, 5.00);
set local role authenticated;
select pg_temp.price_claims(
  '{"sub":"f7911111-1111-4111-8111-111111111111","role":"authenticated"}'
);
insert into automatic_price_results values ('k_boundary', public.schedule_session(
  'f7933333-3333-4333-8333-333333333333',
  date_trunc('hour', now()) + interval '78 days',
  date_trunc('hour', now()) + interval '78 days 5 hours', 'draft', null));
insert into automatic_price_results values ('k_day', public.schedule_session(
  'f7933333-3333-4333-8333-333333333333',
  date_trunc('hour', now()) + interval '79 days',
  date_trunc('hour', now()) + interval '79 days 5 hours 5 minutes', 'draft', null));
reset role;
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'no_tariff'),
  null::numeric, 'no configured tariff remains unknown; never borrow another artist rate');
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'k_boundary'),
  550.00::numeric, 'second artist retains the premium day-price boundary');
select is((select s.price from public.sessions s join automatic_price_results r
  on s.id = (r.payload ->> 'session_id')::uuid where r.name = 'k_day'),
  650.00::numeric, 'second artist receives their own day rate');

select * from finish(true);
rollback;
