-- #1629: authenticated scheduling regression, no live provider calls.
begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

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


create temporary table manual_booking_result (label text, payload jsonb);
grant insert, select on manual_booking_result to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'confirmed', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '60 days 11 hours',
  date_trunc('day',now()) + interval '60 days 18 hours', 'confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111', null, 980.00);
insert into manual_booking_result
select 'proposed', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '75 days 11 hours',
  date_trunc('day',now()) + interval '75 days 18 hours', 'proposed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111', null, 980.00);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select reason from crm_private.booking_card_eligibility(
  (select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed'))),
  'ready','authenticated manual confirmed booking is eligible without a paid deposit');
select is((select reason from crm_private.booking_card_eligibility(
  (select (payload->>'appointment_id')::uuid from manual_booking_result where label='proposed'))),
  'not_confirmed','proposed booking remains ineligible');
select is((select count(*)::int from crm_private.booking_cards
  where session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
    and superseded_at is null and deposit_paid=0 and remaining_balance=980),
  1,'one truthful current zero-deposit card with full outstanding balance');

-- Verify the email route with real canonical Gmail history and no provider calls.
update public.artist_integrations set is_enabled=true,
 external_account_label=coalesce(external_account_label,'fixture@example.test')
 where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='email';
insert into public.artist_integrations (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
select 'a1111111-1111-4111-8111-111111111111','email','google','google_gmail_vladimir','fixture@example.test','{}',true
where not exists (select 1 from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111'
  and integration_type='email' and provider='google');
update crm_private.booking_card_artist_settings set email_enabled=true,appointment_start_from=null
 where artist_id='a1111111-1111-4111-8111-111111111111';
select public.service_record_gmail_client_history(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',now()-interval '1 hour','inbound');
select is((select count(*)::int from crm_private.booking_card_deliveries d
  join crm_private.booking_cards b on b.id=d.booking_card_id
  where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
  and b.superseded_at is null and d.channel='email'),1,'one canonical email delivery after genuine conversation evidence');
select ok((select m.subject='Your tattoo session is booked'
  and m.body like '%No deposit has been recorded for this session.%'
  and m.body not ilike '%deposit received%'
  and m.html_body not ilike '%deposit received%'
  and m.body like '%£980%'
  and m.body like '%Get directions:%' and m.body like '%How to prepare:%'
  and m.body like '%' || x.studio_address || '%'
  from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
  join crm_private.booking_card_artist_settings x on x.artist_id=b.artist_id
  where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
  and b.superseded_at is null),'email contains truthful money, booked title, real scoped location, directions and prep');
select is((select count(*)::int from public.payment_transactions t join public.payment_requests p on p.id=t.payment_request_id
  where p.project_id='f7511111-1111-4111-8111-111111111111'),0,'no receipt or payment was manufactured');
select ok(not has_function_privilege('authenticated','crm_private.mark_manual_tattoo_booking_confirmation(uuid)','EXECUTE')
 and not has_function_privilege('anon','crm_private.mark_manual_tattoo_booking_confirmation(uuid)','EXECUTE')
 and not has_table_privilege('authenticated','crm_private.manual_tattoo_booking_confirmations','INSERT')
 and not has_table_privilege('service_role','crm_private.manual_tattoo_booking_confirmations','INSERT'),
 'manual confirmation authority is private');

-- System/direct confirmed row has no manual authorization marker.
insert into public.sessions (id,project_id,client_id,artist_id,appointment_type,status,start_at,end_at,duration_hours,price,currency)
values ('f7699999-9999-4999-8999-999999999999','f7511111-1111-4111-8111-111111111111',
 'f7211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '85 days 11 hours',
 date_trunc('day',now())+interval '85 days 18 hours',7,980,'GBP');
select is((select reason from crm_private.booking_card_eligibility('f7699999-9999-4999-8999-999999999999')),
 'deposit_not_paid_for_session','system/direct confirmed appointment without provenance keeps payment gate');

-- Retry of dispatch does not produce another message.
select crm_private.dispatch_booking_card((select id from crm_private.booking_cards
 where session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
 and superseded_at is null));
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')),
 1,'repeated dispatch produces exactly one email');

-- Explicit authenticated status promotion is also a manual confirmation.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.set_appointment_status(
 (select (payload->>'appointment_id')::uuid from manual_booking_result where label='proposed'),'confirmed');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select reason from crm_private.booking_card_eligibility(
 (select (payload->>'appointment_id')::uuid from manual_booking_result where label='proposed'))),
 'ready','explicit manual status promotion creates eligibility');
select is((select count(*)::int from crm_private.booking_cards
 where session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='proposed')
 and superseded_at is null and card_kind='tattoo_manual_confirmed'),
 1,'status promotion creates exactly one manual card');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.set_appointment_status(
 (select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed'),'cancelled');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from crm_private.booking_cards where
 session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
 and superseded_at is null),0,'cancellation supersedes the manual card');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='confirmed')
 and m.status='cancelled'),1,'cancellation withdraws queued email');
select * from finish(true);
rollback;
