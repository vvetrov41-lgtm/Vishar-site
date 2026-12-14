-- #1629: first live deposit after stop and supersession; no provider calls.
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

update public.artist_integrations set external_account_label=(
 select mailbox_email from crm_private.resend_correspondence_routes where artist_id='a1111111-1111-4111-8111-111111111111')
 where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='email' and provider='google';
update crm_private.resend_correspondence_routes set mode='test',
 test_recipient_sha256=array[encode(sha256(convert_to('price-contract@example.test','UTF8')),'hex')]
 where artist_id='a1111111-1111-4111-8111-111111111111';
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=now()-interval '1 minute'
 where artist_id='a1111111-1111-4111-8111-111111111111';
create temporary table late_stop_sessions(label text primary key, payload jsonb);
grant insert,select on late_stop_sessions to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into late_stop_sessions
select 'unsent',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '210 days 11 hours',
 date_trunc('day',now())+interval '210 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into late_stop_sessions
select 'reserved',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '211 days 11 hours',
 date_trunc('day',now())+interval '211 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into late_stop_sessions
select 'expired_claim',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '212 days 11 hours',
 date_trunc('day',now())+interval '212 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);
insert into late_stop_sessions
select 'backdated',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '213 days 11 hours',
 date_trunc('day',now())+interval '213 days 18 hours','confirmed',
 'f7311111-1111-4111-8111-111111111111','f7511111-1111-4111-8111-111111111111',null,980);

reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table late_stop_jobs as
 select r.label,b.id card_id,b.session_id,o.id outbox_id,m.subject
 from late_stop_sessions r join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
 join public.email_messages m on m.booking_card_id=b.id
 join public.integration_outbox o on o.email_message_id=m.id
 where b.card_kind='tattoo_manual_confirmed' and b.superseded_at is null;
grant select on late_stop_jobs to authenticated;
select is((select count(*)::int from late_stop_jobs),4,'all scenarios have original manual cards');
update public.integration_outbox set next_attempt_at=now()+interval '1 day' where id in(select outbox_id from late_stop_jobs);
update public.integration_outbox set next_attempt_at=now()-interval '1 day' where id in(select outbox_id from late_stop_jobs where label in ('reserved','expired_claim'));
select is((select count(*)::int from public.claim_email_outbox('fixture-stop-before',2,120) q join late_stop_jobs j on j.outbox_id=q.outbox_id where q.job_valid),2,'two pre-stop valid claims');
select is((select count(*)::int from public.integration_outbox o join late_stop_jobs j on j.outbox_id=o.id where o.manual_confirmation_email_authorized_at is not null),2,'only positive pre-stop claims carry possible handoff evidence');
select is((select public.service_reserve_resend_correspondence(outbox_id,'fixture-stop-before',repeat('a',64),subject)->>'reserved' from late_stop_jobs where label='reserved'),'true','actual Resend reservation');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=null where artist_id='a1111111-1111-4111-8111-111111111111';
update crm_private.resend_correspondence_attempts set prepared_at=now()-interval '11 minutes' where outbox_id=(select outbox_id from late_stop_jobs where label='reserved');
update public.integration_outbox set lease_expires_at=now()-interval '1 minute' where id in(select outbox_id from late_stop_jobs where label in ('reserved','expired_claim'));
select is(public.service_expire_resend_correspondence_reservations(),1,'expired reserved attempt records uncertainty');
update public.integration_outbox set next_attempt_at=now()-interval '2 days' where id=(select outbox_id from late_stop_jobs where label='unsent');
select is((select count(*)::int from public.claim_email_outbox('fixture-stop-after',2,120) q join late_stop_jobs j on j.outbox_id=q.outbox_id where not q.job_valid),2,'never-authorized and expired prior claim both denied after stop');
select public.record_email_outbox_result(outbox_id,'fixture-stop-after',false,null,'gmail_email_job_invalid') from late_stop_jobs where label in ('unsent','expired_claim');
select is((select count(*)::int from public.integration_outbox o join late_stop_jobs j on j.outbox_id=o.id where j.label='unsent' and o.manual_confirmation_email_authorized_at is null and o.status='dead'),1,'invalid first lease remains provably never authorized');
select is((select count(*)::int from public.integration_outbox o join late_stop_jobs j on j.outbox_id=o.id where j.label='expired_claim' and o.manual_confirmation_email_authorized_at is not null and o.status='dead'),1,'later invalid lease cannot erase earlier positive authorization');
select crm_private.sync_booking_card(session_id) from late_stop_jobs;
select is((select count(*)::int from crm_private.booking_cards b join late_stop_jobs j on b.id=j.card_id where b.superseded_at is not null and not crm_private.manual_booking_card_send_allowed(b.id)),4,'stopped manual cards explicitly superseded');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.record_session_receipt(session_id,
 case label when 'unsent' then 'f7411111-1111-4111-8111-111111111201'::uuid when 'reserved' then 'f7411111-1111-4111-8111-111111111202'::uuid else 'f7411111-1111-4111-8111-111111111203'::uuid end,
 'deposit',250,'cash') from late_stop_jobs where label<>'backdated';
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111204','deposit',250,'cash',now()-interval '1 day') from late_stop_jobs where label='backdated';
-- replay the same request, not another financial transaction.
select public.record_session_receipt(session_id,'f7411111-1111-4111-8111-111111111201','deposit',250,'cash') from late_stop_jobs where label='unsent';
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from public.payment_transactions where idempotency_key in ('f7411111-1111-4111-8111-111111111201','f7411111-1111-4111-8111-111111111202','f7411111-1111-4111-8111-111111111203','f7411111-1111-4111-8111-111111111204')),4,'four actual ledger receipts, replay does not duplicate funds');
select is((select count(*)::int from crm_private.booking_cards b join late_stop_jobs j on j.session_id=b.session_id where j.label<>'backdated' and b.superseded_at is null and b.card_kind='tattoo_deposit_paid' and b.deposit_paid=250 and b.remaining_balance=730),3,'three current accurate paid snapshots for live receipts');
select is((select count(*)::int from crm_private.booking_cards b join late_stop_jobs j on j.session_id=b.session_id join public.integration_outbox o on o.dedupe_key='email:booking_card:'||b.id::text where j.label='unsent' and b.superseded_at is null and b.card_kind='tattoo_deposit_paid' and o.status='pending'),1,'known unsent produces exactly one ordinary paid email');
select is((select count(*)::int from crm_private.booking_card_deliveries d join crm_private.booking_cards b on b.id=d.booking_card_id join late_stop_jobs j on j.session_id=b.session_id where j.label in ('reserved','expired_claim') and b.superseded_at is null and d.channel='email' and d.status='skipped' and d.skip_reason='prior_manual_confirmation_uncertain'),2,'unknown reservation and expired prior authorization retain honest suppression');
select is((select count(*)::int from public.integration_outbox o join crm_private.booking_cards b on o.dedupe_key='email:booking_card:'||b.id::text join late_stop_jobs j on j.session_id=b.session_id where j.label in ('reserved','expired_claim','backdated') and b.card_kind='tattoo_deposit_paid'),0,'unknown and historical receipts never enqueue a replacement');
select is((select count(*)::int from crm_private.booking_cards b join late_stop_jobs j on j.session_id=b.session_id where j.label='backdated' and b.card_kind='tattoo_deposit_paid'),0,'backdated receipt retains original no-notification guard');
select is((select count(*)::int from crm_private.booking_cards b join late_stop_jobs j on b.id=j.card_id where b.superseded_at is not null and not crm_private.manual_booking_card_send_allowed(b.id)),4,'no original card revived');
select * from finish(true);
rollback;
