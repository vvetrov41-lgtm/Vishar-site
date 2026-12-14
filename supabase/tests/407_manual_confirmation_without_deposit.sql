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


-- A migration alone cannot enable any artist.
select is((select count(*)::int from crm_private.booking_card_artist_settings
 where manual_confirmation_enabled_from is not null),0,'manual mode defaults off for every artist');
create temporary table manual_booking_result (label text, payload jsonb);
grant insert, select on manual_booking_result to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'before_activation',public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
  'tattoo_session',date_trunc('day',now())+interval '55 days 11 hours',
  date_trunc('day',now())+interval '55 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from crm_private.manual_tattoo_booking_confirmations),0,
 'disabled manual mode does not mint authority');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=now()-interval '1 minute'
 where artist_id='a1111111-1111-4111-8111-111111111111';
select is((select reason from crm_private.booking_card_eligibility(
  (select (payload->>'appointment_id')::uuid from manual_booking_result where label='before_activation'))),
 'deposit_not_paid_for_session','activation does not retroactively qualify prior sessions');
select ok((select manual_confirmation_enabled_from is null from crm_private.booking_card_artist_settings
 where artist_id='a2222222-2222-4222-8222-222222222222'),'other artist stays disabled');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select throws_ok($$select public.schedule_appointment_with_price(
 'a2222222-2222-4222-8222-222222222222','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '56 days 11 hours',
 date_trunc('day',now())+interval '56 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980)
 $$,'42501',null,'operator cannot mint authority for another artist');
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
  and m.body like '%No deposit was recorded when this booking was confirmed.%'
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

-- The following receipts are real ledger mutations only in this rollback fixture.
-- A paid card must replace an unsent manual card; an already accepted or
-- potentially in-flight booking confirmation must not be sent a second time.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'pending_payment', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '90 days 11 hours',
  date_trunc('day',now()) + interval '90 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'leased_payment', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '95 days 11 hours',
  date_trunc('day',now()) + interval '95 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table late_payment_jobs as
select r.label,b.session_id,b.id card_id,o.id outbox_id
from manual_booking_result r join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
join public.integration_outbox o on o.dedupe_key='email:booking_card:'||b.id::text
where r.label in ('proposed','pending_payment','leased_payment') and b.superseded_at is null;
grant select on late_payment_jobs to authenticated;
select is((select count(*)::int from late_payment_jobs),3,'three distinct manual booking messages exist');
update public.integration_outbox set next_attempt_at=now()
 where id=(select outbox_id from late_payment_jobs where label='proposed');
select is((select count(*)::int from public.claim_email_outbox('fixture-sent',1,120)
 where outbox_id=(select j.outbox_id from late_payment_jobs j where label='proposed') and job_valid),1,'sent fixture uses actual valid lease');
select ok((select delivery_allowed from public.service_resolve_gmail_outbox_target(
 (select outbox_id from late_payment_jobs where label='proposed'),'fixture-sent')),
 'manual email passes the real provider target resolver');
select public.record_email_outbox_result((select outbox_id from late_payment_jobs where label='proposed'),
 'fixture-sent',true,'fixture-provider-id-1629');
update public.integration_outbox set next_attempt_at=now()
 where id=(select outbox_id from late_payment_jobs where label='leased_payment');
select is((select count(*)::int from public.claim_email_outbox('fixture-inflight',1,120)
 where outbox_id=(select j.outbox_id from late_payment_jobs j where label='leased_payment') and job_valid),1,'inflight fixture uses actual valid lease');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111112','deposit',250,'cash') from late_payment_jobs where label='proposed';
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111113','deposit',250,'cash') from late_payment_jobs where label='pending_payment';
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111114','deposit',250,'cash') from late_payment_jobs where label='leased_payment';
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from public.payment_transactions where idempotency_key in
 ('f7411111-1111-4111-8111-111111111112','f7411111-1111-4111-8111-111111111113','f7411111-1111-4111-8111-111111111114')),3,'three real local receipt credits, no duplicated money');
select is((select count(*)::int from crm_private.booking_cards b join late_payment_jobs j on j.session_id=b.session_id
 where b.superseded_at is null and b.card_kind='tattoo_deposit_paid' and b.deposit_paid=250 and b.remaining_balance=730),3,'each current card reflects actual paid deposit');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='proposed'),1,'a sent manual confirmation is not sent again when deposit is received');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='leased_payment'),1,'potentially inflight manual confirmation is not duplicated');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='pending_payment' and b.superseded_at is null
 and m.body like '%Deposit received: £250%' and m.status='approved'),1,'not-yet-attempted manual confirmation is replaced with truthful paid copy');
select is((select status::text from public.integration_outbox where id=(select outbox_id from late_payment_jobs where label='pending_payment')),
 'dead','stale unpaid message withdrawn before provider claim');

select is((select skip_reason from crm_private.booking_card_deliveries d join crm_private.booking_cards b on b.id=d.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='proposed' and b.superseded_at is null),
 'prior_manual_confirmation_sent','sent duplicate suppression is recorded explicitly');
select is((select skip_reason from crm_private.booking_card_deliveries d join crm_private.booking_cards b on b.id=d.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='leased_payment' and b.superseded_at is null),
 'prior_manual_confirmation_uncertain','leased duplicate suppression does not claim delivery succeeded');
select crm_private.dispatch_booking_card(b.id) from crm_private.booking_cards b join late_payment_jobs j on j.session_id=b.session_id
 where b.superseded_at is null;
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id),4,'re-dispatch does not bypass the prior confirmation guard');

-- Grouped receipt remains available after a manual card has been sent.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'group_sent', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '100 days 11 hours',
  date_trunc('day',now()) + interval '100 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'group_pending', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '105 days 11 hours',
  date_trunc('day',now()) + interval '105 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into late_payment_jobs
select r.label,b.session_id,b.id,o.id
from manual_booking_result r join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
join public.integration_outbox o on o.dedupe_key='email:booking_card:'||b.id::text
where r.label in ('group_sent','group_pending') and b.superseded_at is null;
update public.integration_outbox set next_attempt_at=now()
 where id=(select outbox_id from late_payment_jobs where label='group_sent');
select is((select count(*)::int from public.claim_email_outbox('fixture-group-sent',1,120)
 where outbox_id=(select j.outbox_id from late_payment_jobs j where label='group_sent') and job_valid),1,'group sent fixture has real valid lease');
select public.record_email_outbox_result((select outbox_id from late_payment_jobs where label='group_sent'),
 'fixture-group-sent',true,'fixture-group-provider-id-1629');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select lives_ok($$select public.record_grouped_session_deposit_receipt(
 'f7411111-1111-4111-8111-111111111115',
 (select jsonb_agg(jsonb_build_object('session_id',session_id,'amount',250)) from late_payment_jobs where label in ('group_sent','group_pending')),
 500,'cash')$$,'actual grouped receipt is allowed after manual confirmation');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from crm_private.booking_cards b join late_payment_jobs j on j.session_id=b.session_id
 where j.label in ('group_sent','group_pending') and b.superseded_at is null and b.card_kind='tattoo_deposit_paid' and b.deposit_paid=250),2,'both grouped members have accurate paid facts');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='group_sent'),1,'already notified group member does not receive another booking message');
select is((select count(*)::int from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label='group_pending' and b.superseded_at is null
 and m.body like '%Deposit received: £250%' and m.status='approved'),1,'unnotified member gets its own current paid notice');
select is((select count(*)::int from crm_private.booking_card_groups cg join crm_private.booking_cards b on b.id=cg.anchor_card_id
 join late_payment_jobs j on j.session_id=b.session_id where j.label in ('group_sent','group_pending')),0,'no grouped message repeats previously confirmed date');

-- A booking made roughly two days ahead immediately creates an overdue 72h
-- reminder. Plain subject/body and HTML must agree with the actual date.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'short_notice', public.schedule_appointment_with_price(
  'a1111111-1111-4111-8111-111111111111',
  'f7211111-1111-4111-8111-111111111111',
  'tattoo_session', date_trunc('day',now()) + interval '2 days 11 hours',
  date_trunc('day',now()) + interval '2 days 18 hours','confirmed',
  'f7311111-1111-4111-8111-111111111111',
  'f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select * from public.service_run_automation_tick(200);
select is((select count(*)::int from public.email_messages m join public.automation_jobs j on j.id=m.automation_job_id
 where j.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='short_notice')
 and j.message_purpose='session_reminder_72h'),1,'short notice reminder is still issued exactly once');
select ok((select m.subject not ilike '%three days%' and m.body not ilike '%three days%'
 and m.body not ilike '%is in 72 hours%' and m.html_body not ilike '%three days%'
 and m.body like '%Confirm attendance:%' and m.body like '%Need another time:%'
 and m.html_body like '%Confirm attendance%' and m.html_body like '%Need another time%'
 and m.body like '%If you have paid a deposit%' and m.html_body like '%If you have paid a deposit%'
 from public.email_messages m join public.automation_jobs j on j.id=m.automation_job_id
 where j.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='short_notice')
 and j.message_purpose='session_reminder_72h'),
 'short notice email is truthful across plain and HTML, conditional deposit policy and controls preserved');


-- Emergency stop must deny a queued/leased manual email without affecting paid cards.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'stop_email',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '110 days 11 hours',
 date_trunc('day',now())+interval '110 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table stop_email as
 select b.id card_id,b.session_id,o.id outbox_id from crm_private.booking_cards b
 join public.integration_outbox o on o.dedupe_key='email:booking_card:'||b.id::text
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='stop_email');
select is((select count(*)::int from stop_email),1,'stop fixture has a queued manual email');
update public.integration_outbox set next_attempt_at=now()-interval '1 day' where id=(select outbox_id from stop_email);
select is((select count(*)::int from public.claim_email_outbox('fixture-stop-email',1,120)
 where outbox_id=(select f.outbox_id from stop_email f) and job_valid),1,'manual email initially leaseable');
select ok((select delivery_allowed from public.service_resolve_gmail_outbox_target(
 (select outbox_id from stop_email),'fixture-stop-email')),'manual email resolver initially permits delivery');
-- Actual local Resend reservations, before simulated provider handoff.
update public.artist_integrations set external_account_label=(
 select mailbox_email from crm_private.resend_correspondence_routes where artist_id='a1111111-1111-4111-8111-111111111111')
 where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='email' and provider='google';
update crm_private.resend_correspondence_routes set mode='test',
 test_recipient_sha256=array[encode(sha256(convert_to('price-contract@example.test','UTF8')),'hex')]
 where artist_id='a1111111-1111-4111-8111-111111111111';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'resend_blocked',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '111 days 11 hours',
 date_trunc('day',now())+interval '111 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'resend_accepted',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '112 days 11 hours',
 date_trunc('day',now())+interval '112 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'resend_unknown',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '113 days 11 hours',
 date_trunc('day',now())+interval '113 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

create temporary table resend_stop as
 select r.label,b.id card_id,m.id message_id,m.subject,o.id outbox_id
 from manual_booking_result r join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
 join public.email_messages m on m.booking_card_id=b.id
 join public.integration_outbox o on o.email_message_id=m.id
 where r.label in ('resend_blocked','resend_accepted','resend_unknown');
select is((select count(*)::int from resend_stop),3,'three manual Resend fixture jobs');
update public.integration_outbox set next_attempt_at=now()-interval '2 days'
 where id in (select outbox_id from resend_stop);
select is((select count(*)::int from public.claim_email_outbox('fixture-resend-race',3,120) q
 join resend_stop f on f.outbox_id=q.outbox_id where q.job_valid),3,'real email leases for all three Resend fixtures');
select is((select count(*)::int from resend_stop f
 where (public.service_reserve_resend_correspondence(f.outbox_id,'fixture-resend-race',repeat('a',64),f.subject)->>'reserved')='true'),
 3,'all three real Resend reservations are created');
select is((select count(*)::int from resend_stop f cross join lateral
 public.service_resolve_gmail_outbox_target(f.outbox_id,'fixture-resend-race') t where t.delivery_allowed),
 3,'all reserved jobs have a valid final target before stop');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=null
 where artist_id='a1111111-1111-4111-8111-111111111111';
select ok((select not delivery_allowed from public.service_resolve_gmail_outbox_target(
 (select outbox_id from stop_email),'fixture-stop-email')),'emergency disable denies already leased manual email');
update public.integration_outbox set status='pending',leased_by=null,leased_at=null,lease_expires_at=null
 where id=(select outbox_id from stop_email);
select is((select count(*)::int from public.claim_email_outbox('fixture-stop-reclaim',1,120)
 where outbox_id=(select f.outbox_id from stop_email f) and job_valid),0,'disabled manual email cannot be validly reclaimed');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=clock_timestamp()
 where artist_id='a1111111-1111-4111-8111-111111111111';
select ok((select not delivery_allowed from public.service_resolve_gmail_outbox_target(
 (select outbox_id from stop_email),'fixture-stop-reclaim')),'reactivation cannot reauthorize the old epoch email');
select is((select reason from crm_private.booking_card_eligibility(
 (select session_id from stop_email))),'deposit_not_paid_for_session','old manual authority remains disabled');
select is((select count(*)::int from resend_stop f cross join lateral
 public.service_resolve_gmail_outbox_target(f.outbox_id,'fixture-resend-race') t where t.delivery_allowed),
 0,'new epoch denies all previously reserved Resend jobs');
-- No external call: supply three distinct synthetic outcomes to the actual
-- receipt RPC after the simulated stop, preserving the existing reservation.
select is(public.service_record_resend_correspondence((select outbox_id from resend_stop where label='resend_blocked'),
 'fixture-resend-race',repeat('a',64),'rejected')->>'state','rejected','blocked before POST records known-not-sent');
select is(public.service_record_resend_correspondence((select outbox_id from resend_stop where label='resend_accepted'),
 'fixture-resend-race',repeat('a',64),'accepted','f7411111-1111-4111-8111-111111111191')->>'state','accepted',
 'synthetic provider acceptance after handoff still recorded');
select is(public.service_record_resend_correspondence((select outbox_id from resend_stop where label='resend_unknown'),
 'fixture-resend-race',repeat('a',64),'uncertain')->>'state','uncertain','lost response after handoff stays uncertain');
select is((select string_agg(f.label||':'||a.state||':'||o.status::text,',' order by f.label)
 from resend_stop f join crm_private.resend_correspondence_attempts a on a.outbox_id=f.outbox_id
 join public.integration_outbox o on o.id=f.outbox_id),
 'resend_accepted:accepted:succeeded,resend_blocked:rejected:dead,resend_unknown:uncertain:dead',
 'Resend ledger and terminal outbox distinguish all three outcomes');
select is((select count(*)::int from public.integration_outbox o join resend_stop f on f.outbox_id=o.id
 where o.status in ('pending','failed','leased')),0,'old reserved jobs are never retryable after restart');

select is((select card_kind from crm_private.booking_card_eligibility(
 (select session_id from late_payment_jobs where label='pending_payment'))),'tattoo_deposit_paid','paid path remains eligible');
-- Genuine Instagram inbound evidence is newer than Gmail history.
select public.service_set_instagram_integration(
 'a1111111-1111-4111-8111-111111111111','vladimir-instagram','17841400000000001',
 'vladimir.synthetic',array['instagram_business_basic','instagram_business_manage_messages']);
update crm_private.booking_card_artist_settings set instagram_enabled=true
 where artist_id='a1111111-1111-4111-8111-111111111111';
select public.record_communication_inbound_message(
 'a1111111-1111-4111-8111-111111111111','instagram','vladimir-instagram','900000001629',
 'ig_mid_MANUAL1629TEST0001',now()-interval '1 minute','text','Can I book?', '[]'::jsonb,null);
update public.communication_conversations set client_id='f7211111-1111-4111-8111-111111111111',link_state='linked'
 where artist_id='a1111111-1111-4111-8111-111111111111' and channel='instagram' and external_contact_id='900000001629';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'instagram',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '115 days 11 hours',
 date_trunc('day',now())+interval '115 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table ig_manual as
 select b.id card_id,b.session_id,p.confirm_payload,p.reschedule_payload,p.cancel_payload,o.id outbox_id
 from crm_private.booking_cards b join crm_private.booking_card_instagram_payloads p on p.booking_card_id=b.id
 join public.integration_outbox o on o.dedupe_key='instagram:booking_card:'||b.id::text
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='instagram')
 and b.superseded_at is null;
grant select on ig_manual to authenticated;
select is((select count(*)::int from ig_manual),1,'manual Instagram confirmation uses canonical outbox');
select ok((select p.message_text like '%Session price: £980%' and p.message_text like '%No deposit was recorded%'
 and p.message_text not ilike '%deposit paid:%' and p.message_text like '%Get directions:%'
 and p.message_text like '%How to prepare:%' and p.message_text like '%Cancel booking:%'
 and p.confirm_payload ~ '^booking_action:[0-9a-f]{64}$'
 and p.reschedule_payload ~ '^booking_action:[0-9a-f]{64}$'
 and p.cancel_payload ~ '^booking_action:[0-9a-f]{64}$'
 from crm_private.booking_card_instagram_payloads p join ig_manual f on f.card_id=p.booking_card_id),
 'Instagram private payload is truthful and retains all actions');
select is((select count(*)::int from crm_private.booking_card_deliveries d join ig_manual f on f.card_id=d.booking_card_id),1,
 'Instagram manual confirmation has no sibling channel');
update public.integration_outbox set status='leased',leased_by='ig-manual-fixture',leased_at=now(),lease_expires_at=now()+interval '2 minutes'
 where id=(select outbox_id from ig_manual);
select ok((select r.delivery_allowed and r.is_booking_card from ig_manual f
 cross join lateral public.service_resolve_instagram_booking_card_payload(f.outbox_id,'ig-manual-fixture') r),
 'manual Instagram provider lease is valid');
select public.record_communication_outbox_result((select outbox_id from ig_manual),'ig-manual-fixture',true,'ig_mid_1629SENT0001');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111116','deposit',250,'cash') from ig_manual;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select d.channel::text||':'||d.skip_reason from crm_private.booking_cards b
 join crm_private.booking_card_deliveries d on d.booking_card_id=b.id join ig_manual f on f.session_id=b.session_id
 where b.superseded_at is null),'instagram:prior_manual_confirmation_sent','paid transition suppresses duplicate on the real previous Instagram channel');
select lives_ok($$select * from public.service_resolve_appointment_client_action(
 (select substring(confirm_payload from 16) from ig_manual))$$,'already sent Instagram attendance link remains valid after payment only');

-- Actual booking button still works after receipt. Wrong contact fails.
select is(public.service_apply_instagram_booking_card_action(
 'a1111111-1111-4111-8111-111111111111','vladimir-instagram','900000001630',
 'ig_mid_MANUAL1629WRONG',now(),(select confirm_payload from ig_manual),'Confirm')->>'applied',
 'false','another Instagram contact cannot use preserved action');
select is(public.service_apply_instagram_booking_card_action(
 'a1111111-1111-4111-8111-111111111111','vladimir-instagram','900000001629',
 'ig_mid_MANUAL1629RIGHT',now(),(select confirm_payload from ig_manual),'Confirm')->>'applied',
 'true','actual Instagram quick reply works after receipt');
select is((select client_response::text from public.sessions where id=(select session_id from ig_manual)),
 'attendance_confirmed','canonical attendance state is updated');
-- Test a separate financial-only transition and later actual price edit.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'ig_price_edit',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '120 days 11 hours',
 date_trunc('day',now())+interval '120 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table ig_price_edit as
 select b.id card_id,b.session_id,p.reschedule_payload,o.id outbox_id
 from crm_private.booking_cards b join crm_private.booking_card_instagram_payloads p on p.booking_card_id=b.id
 join public.integration_outbox o on o.dedupe_key='instagram:booking_card:'||b.id::text
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='ig_price_edit')
 and b.superseded_at is null;
grant select on ig_price_edit to authenticated;
update public.integration_outbox set status='leased',leased_by='ig-price-fixture',leased_at=now(),lease_expires_at=now()+interval '2 minutes'
 where id=(select outbox_id from ig_price_edit);
select public.record_communication_outbox_result((select outbox_id from ig_price_edit),'ig-price-fixture',true,'ig_mid_1629SENT0002');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111117','deposit',250,'cash') from ig_price_edit;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select lives_ok($$select * from public.service_resolve_appointment_client_action(
 (select substring(reschedule_payload from 16) from ig_price_edit))$$,'old reschedule action survives only the deposit change');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.set_appointment_price(session_id,1050) from ig_price_edit;
select public.set_appointment_price(session_id,980) from ig_price_edit;
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select throws_ok($$select * from public.service_resolve_appointment_client_action(
 (select substring(reschedule_payload from 16) from ig_price_edit))$$,'42501',null,
 'later price edit permanently revokes old action even if price is restored');


-- Instagram is also checked at the final leased provider resolver.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'stop_ig',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '122 days 11 hours',
 date_trunc('day',now())+interval '122 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table stop_ig as
 select b.id card_id,b.session_id,o.id outbox_id from crm_private.booking_cards b
 join public.integration_outbox o on o.dedupe_key='instagram:booking_card:'||b.id::text
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='stop_ig');
select is((select count(*)::int from stop_ig),1,'new activation epoch allows a new manual Instagram card');
update public.integration_outbox set status='leased',leased_by='fixture-stop-ig',leased_at=now(),lease_expires_at=now()+interval '2 minutes'
 where id=(select outbox_id from stop_ig);
select ok((select delivery_allowed from public.service_resolve_instagram_booking_card_payload(
 (select outbox_id from stop_ig),'fixture-stop-ig')),'Instagram manual lease initially valid');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'ig_blocked',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '121 days 11 hours',
 date_trunc('day',now())+interval '121 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'ig_accepted',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '123 days 11 hours',
 date_trunc('day',now())+interval '123 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into manual_booking_result
select 'ig_unknown',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '124 days 11 hours',
 date_trunc('day',now())+interval '124 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

create temporary table ig_stop_outcomes as
 select r.label,b.id card_id,o.id outbox_id from manual_booking_result r
 join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
 join public.integration_outbox o on o.dedupe_key='instagram:booking_card:'||b.id::text
 where r.label in ('ig_blocked','ig_accepted','ig_unknown');
select is((select count(*)::int from ig_stop_outcomes),3,'three manual Instagram outcome fixtures');
update public.integration_outbox set next_attempt_at=now()-interval '2 days' where id in (select outbox_id from ig_stop_outcomes);
select is((select count(*)::int from public.claim_communication_outbox('fixture-ig-race','instagram',3,120) q
 join ig_stop_outcomes f on f.outbox_id=q.outbox_id where q.job_valid),3,'actual Instagram claims are valid');
select is((select count(*)::int from ig_stop_outcomes f
 where (public.service_begin_communication_send(f.outbox_id,'fixture-ig-race')->>'proceed')='true'),
 3,'all actual Instagram send intents recorded before stop');
select is((select count(*)::int from ig_stop_outcomes f cross join lateral
 public.service_resolve_instagram_booking_card_payload(f.outbox_id,'fixture-ig-race') t where t.delivery_allowed),
 3,'final resolver still valid after send intent before stop');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=null
 where artist_id='a1111111-1111-4111-8111-111111111111';
select ok((select not delivery_allowed from public.service_resolve_instagram_booking_card_payload(
 (select outbox_id from stop_ig),'fixture-stop-ig')),'disabled Instagram provider lease denied');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=clock_timestamp()
 where artist_id='a1111111-1111-4111-8111-111111111111';
select ok((select not delivery_allowed from public.service_resolve_instagram_booking_card_payload(
 (select outbox_id from stop_ig),'fixture-stop-ig')),'reactivation does not revive previous Instagram lease');
select is((select count(*)::int from ig_stop_outcomes f cross join lateral
 public.service_resolve_instagram_booking_card_payload(f.outbox_id,'fixture-ig-race') t where t.delivery_allowed),
 0,'new epoch denies all previously intended Instagram jobs');
select public.record_communication_outbox_result((select outbox_id from ig_stop_outcomes where label='ig_blocked'),
 'fixture-ig-race',false,null,'instagram_booking_card_obsolete');
select public.record_communication_outbox_result((select outbox_id from ig_stop_outcomes where label='ig_accepted'),
 'fixture-ig-race',true,'ig_mid_RACE1629ACCEPTED');
select public.record_communication_outbox_result((select outbox_id from ig_stop_outcomes where label='ig_unknown'),
 'fixture-ig-race',false,null,'communication_send_result_unknown');
select is((select string_agg(f.label||':'||o.status::text||':'||
 case when o.provider_send_started_at is null then 'no-intent' else 'intent' end,',' order by f.label)
 from ig_stop_outcomes f join public.integration_outbox o on o.id=f.outbox_id),
 'ig_accepted:succeeded:intent,ig_blocked:failed:no-intent,ig_unknown:dead:intent',
 'Instagram accepted and unknown preserve intent; definite pre-POST block clears it');
update public.integration_outbox set next_attempt_at=now()-interval '3 days'
 where id=(select outbox_id from ig_stop_outcomes where label='ig_blocked');
select is((select count(*)::int from public.claim_communication_outbox('fixture-ig-retry','instagram',1,120) q
 join ig_stop_outcomes f on f.outbox_id=q.outbox_id where f.label='ig_blocked'),
 1,'existing bounded retry can reclaim definitively blocked job');
select ok((select not delivery_allowed from public.service_resolve_instagram_booking_card_payload(
 (select outbox_id from ig_stop_outcomes where label='ig_blocked'),'fixture-ig-retry')),
 'reclaimed old Instagram job still cannot send after reactivation');

-- Existing paid WhatsApp templates may never be used to falsely confirm payment.
update public.clients set phone='+447700901629' where id='f7211111-1111-4111-8111-111111111111';
update public.artist_integrations set is_enabled=false where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_type='whatsapp';
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
 select 'a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}'::jsonb,true
 where not exists(select 1 from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_type='whatsapp' and integration_key='vladimir-production');
update public.artist_integrations set is_enabled=true where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_type='whatsapp' and integration_key='vladimir-production';
update crm_private.booking_card_artist_settings set whatsapp_enabled=true,instagram_enabled=false,
 whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4',whatsapp_tattoo_template_status='APPROVED',
 whatsapp_consultation_template_name='booking_card_consultation_v3',whatsapp_consultation_template_status='APPROVED'
 where artist_id='a1111111-1111-4111-8111-111111111111';
insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at)
 values('a1111111-1111-4111-8111-111111111111','booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','en_GB','APPROVED','123456789012345',now())
 on conflict(artist_id,kind) do update set template_name=excluded.template_name,template_language=excluded.template_language,
 approval_status=excluded.approval_status,provider_template_id=excluded.provider_template_id,verified_at=excluded.verified_at;
insert into public.communication_conversations(id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
 values('f7681111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production',
 '447700901629','f7211111-1111-4111-8111-111111111111','linked','open');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp)
 values('f7681111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Hello',now()+interval '1 second');
select results_eq($$select channel,outcome from crm_private.resolve_booking_card_channel(
 'f7211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111')$$,
 $$values ('whatsapp'::text,'selected'::text)$$,'the fixture really selects WhatsApp');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into manual_booking_result
select 'wa_no_template',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '125 days 11 hours',
 date_trunc('day',now())+interval '125 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from crm_private.booking_card_deliveries d join crm_private.booking_cards b on b.id=d.booking_card_id
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='wa_no_template')),0,
 'no unapproved WhatsApp paid template or sibling-channel fallback is sent');
select is((select x.outcome from crm_private.booking_card_channel_decisions x join crm_private.booking_cards b on b.id=x.booking_card_id
 where b.session_id=(select (payload->>'appointment_id')::uuid from manual_booking_result where label='wa_no_template') and b.superseded_at is null),
 'delivery_unavailable','missing truthful approved WhatsApp template is visible as unavailable');
select * from finish(true);
rollback;
