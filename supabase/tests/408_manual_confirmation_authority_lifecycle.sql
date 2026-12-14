-- #1629: missing authorization lifecycle regressions only; rollback fixtures, no provider calls.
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



-- Two same-client projects with no originating enquiry isolate project_id
-- changes from enquiry_id changes. A third belongs to a different client.
insert into public.clients(id,full_name,email)
values('f7211111-1111-4111-8111-111111111112','Scope Test Other Client','scope-other@example.test');
insert into public.projects(id,client_id,artist_id,title,status,currency) values
 ('f7511111-1111-4111-8111-111111111112','f7211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','Original scope','active','GBP'),
 ('f7511111-1111-4111-8111-111111111113','f7211111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','Different same-client project','active','GBP'),
 ('f7511111-1111-4111-8111-111111111114','f7211111-1111-4111-8111-111111111112','a1111111-1111-4111-8111-111111111111','Different client project','active','GBP');
update crm_private.booking_card_artist_settings set manual_confirmation_enabled_from=now()-interval '1 minute'
 where artist_id='a1111111-1111-4111-8111-111111111111';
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

create temporary table lifecycle_bookings(label text primary key, payload jsonb);
grant insert,select on lifecycle_bookings to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
insert into lifecycle_bookings
select 'project',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '60 days 11 hours',
 date_trunc('day',now())+interval '60 days 18 hours','confirmed',
 null,'f7511111-1111-4111-8111-111111111112',null,980);
insert into lifecycle_bookings
select 'client',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '65 days 11 hours',
 date_trunc('day',now())+interval '65 days 18 hours','confirmed',
 null,'f7511111-1111-4111-8111-111111111112',null,980);
insert into lifecycle_bookings
select 'cancel',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '70 days 11 hours',
 date_trunc('day',now())+interval '70 days 18 hours','confirmed',
 null,'f7511111-1111-4111-8111-111111111112',null,980);
insert into lifecycle_bookings
select 'move',public.schedule_appointment_with_price(
 'a1111111-1111-4111-8111-111111111111','f7211111-1111-4111-8111-111111111111',
 'tattoo_session',date_trunc('day',now())+interval '75 days 11 hours',
 date_trunc('day',now())+interval '75 days 18 hours','confirmed',
 null,'f7511111-1111-4111-8111-111111111112',null,980);

reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary table original_scope as
select r.label,b.session_id,b.id card_id,b.calendar_version,m.confirmed_at,m.confirmed_by
from lifecycle_bookings r join crm_private.booking_cards b on b.session_id=(r.payload->>'appointment_id')::uuid
join crm_private.manual_tattoo_booking_confirmations m on m.session_id=b.session_id
where b.superseded_at is null and b.card_kind='tattoo_manual_confirmed';
grant select on original_scope to authenticated;
select is((select count(*)::int from original_scope),4,'all four scenarios begin with actual authenticated manual authority and card');

-- The scope-change trigger must protect even privileged internal writes.
-- A legitimate project reassignment must not implicitly carry the authorization.
update public.sessions set project_id='f7511111-1111-4111-8111-111111111113'
 where id=(select session_id from original_scope where label='project');
select ok((select s.project_id='f7511111-1111-4111-8111-111111111113' and s.client_id='f7211111-1111-4111-8111-111111111111'
 and s.enquiry_id is null and s.status='confirmed' from public.sessions s join original_scope f on f.session_id=s.id where f.label='project'),
 'same-client project-only reassignment actually occurred');
select is((select count(*)::int from crm_private.manual_tattoo_booking_confirmations m join original_scope f on f.session_id=m.session_id where f.label='project'),0,
 'project change revokes manual authority');
select is((select reason from crm_private.booking_card_eligibility((select session_id from original_scope where label='project'))),
 'deposit_not_paid_for_session','changed project cannot qualify without new authority');
select ok(not crm_private.manual_booking_card_send_allowed((select card_id from original_scope where label='project')),
 'old project card cannot send');
update public.sessions set project_id='f7511111-1111-4111-8111-111111111112'
 where id=(select session_id from original_scope where label='project');
select is((select reason from crm_private.booking_card_eligibility((select session_id from original_scope where label='project'))),
 'deposit_not_paid_for_session','restoring old project does not restore authority');

-- Change the client together with its matching project to satisfy the
-- existing relational scope constraints; no real customer is involved.
update public.sessions set client_id='f7211111-1111-4111-8111-111111111112',project_id='f7511111-1111-4111-8111-111111111114'
 where id=(select session_id from original_scope where label='client');
select ok((select s.client_id='f7211111-1111-4111-8111-111111111112' and s.project_id='f7511111-1111-4111-8111-111111111114'
 and s.status='confirmed' from public.sessions s join original_scope f on f.session_id=s.id where f.label='client'),
 'client and matching project reassignment actually occurred');
select is((select count(*)::int from crm_private.manual_tattoo_booking_confirmations m join original_scope f on f.session_id=m.session_id where f.label='client'),0,
 'client reassignment revokes manual authority');
select is((select reason from crm_private.booking_card_eligibility((select session_id from original_scope where label='client'))),
 'deposit_not_paid_for_session','different client cannot inherit confirmation');
select ok(not crm_private.manual_booking_card_send_allowed((select card_id from original_scope where label='client')),
 'old recipient card cannot send');
update public.sessions set client_id='f7211111-1111-4111-8111-111111111111',project_id='f7511111-1111-4111-8111-111111111112'
 where id=(select session_id from original_scope where label='client');
select is((select reason from crm_private.booking_card_eligibility((select session_id from original_scope where label='client'))),
 'deposit_not_paid_for_session','restoring original client and project cannot revive authority');

-- Existing tests cover card cancellation; missing coverage is authority
-- deletion, terminal reconfirm rejection, and explicit new authorization.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.set_appointment_status((select session_id from original_scope where label='cancel'),'cancelled');
select throws_ok($$select public.set_appointment_status((select session_id from original_scope where label='cancel'),'confirmed')$$,
 '42501',null,'public status RPC rejects reconfirming a terminal cancelled appointment');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::int from crm_private.manual_tattoo_booking_confirmations m join original_scope f on f.session_id=m.session_id where f.label='cancel'),0,
 'cancellation removes the actual authority marker');
-- Test privileged/internal reopen as a defensive case, not an advertised
-- user-facing workflow. Direct confirmed status does not mint authority.
update public.sessions set status='confirmed',cancelled_at=null,calendar_version=calendar_version+1
 where id=(select session_id from original_scope where label='cancel');
select is((select reason from crm_private.booking_card_eligibility((select session_id from original_scope where label='cancel'))),
 'deposit_not_paid_for_session','internal direct reopen to confirmed has no manual authority');
select ok(not crm_private.manual_booking_card_send_allowed((select card_id from original_scope where label='cancel')),
 'old cancelled card remains blocked after reopen');
-- Normal explicit confirmation path after a synthetic internal restoration
-- to proposed; the existing public terminal-transition policy stays intact.
update public.sessions set status='proposed',calendar_version=calendar_version+1
 where id=(select session_id from original_scope where label='cancel');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.set_appointment_status((select session_id from original_scope where label='cancel'),'confirmed');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select ok((select m.confirmed_at>f.confirmed_at and m.confirmed_by=f.confirmed_by from crm_private.manual_tattoo_booking_confirmations m
 join original_scope f on f.session_id=m.session_id where f.label='cancel'),'explicit confirmation mints fresh authority, not the cancelled marker');
select is((select count(*)::int from crm_private.booking_cards b join original_scope f on f.session_id=b.session_id where f.label='cancel'
 and b.superseded_at is null and b.id<>f.card_id and crm_private.manual_booking_card_send_allowed(b.id)),1,
 'fresh confirmation has one new eligible card');
select ok(not crm_private.manual_booking_card_send_allowed((select card_id from original_scope where label='cancel')),
 'fresh authority never revives the cancelled card');

-- Same client/project reschedule retains the original explicit authority,
-- but invalidates the old snapshot and produces one current eligible card.
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.reschedule_appointment((select session_id from original_scope where label='move'),
 date_trunc('day',now())+interval '76 days 11 hours',date_trunc('day',now())+interval '76 days 18 hours');
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select ok((select m.confirmed_at=f.confirmed_at and m.confirmed_by=f.confirmed_by from crm_private.manual_tattoo_booking_confirmations m
 join original_scope f on f.session_id=m.session_id where f.label='move'),'same-client reschedule preserves exact authority marker');
select ok(not crm_private.manual_booking_card_send_allowed((select card_id from original_scope where label='move')),
 'reschedule blocks old version');
select is((select count(*)::int from crm_private.booking_cards b join original_scope f on f.session_id=b.session_id where f.label='move'
 and b.superseded_at is null and b.id<>f.card_id and b.calendar_version=f.calendar_version+1
 and b.start_at=date_trunc('day',now())+interval '76 days 11 hours'
 and b.end_at=date_trunc('day',now())+interval '76 days 18 hours'
 and crm_private.manual_booking_card_send_allowed(b.id)),1,'one eligible rescheduled card has new date/version');
select is((select count(*)::int from public.integration_outbox o join original_scope f on o.dedupe_key='email:booking_card:'||f.card_id::text
 where f.label='move' and o.status='dead'),1,'old rescheduled email job is withdrawn');
select * from finish(true);
rollback;
