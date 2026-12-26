-- Synthetic-only end-to-end group confirmation. This rolls back and never contacts Meta/Google/Gmail.
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);

insert into auth.users(id,email) values
 ('c7111111-1111-4111-8111-111111111111','group-cards-owner@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('c7111111-1111-4111-8111-111111111111','group-cards-owner@example.test','Group Cards Owner','owner',true);
update public.artist_memberships set access_level='owner',can_view_finance=true,
 can_manage_finance=true,can_manage_sessions=true,can_manage_integrations=true,is_active=true
where profile_id='c7111111-1111-4111-8111-111111111111'
 and artist_id='a1111111-1111-4111-8111-111111111111';

insert into public.clients(id,full_name,email,phone) values
 ('c7121111-1111-4111-8111-111111111111','Synthetic Group Card','group-card-client@example.test','+447700900611');
insert into public.enquiries(
 id,client_id,artist_id,reference_number,idempotency_key,intake_fingerprint,status,
 intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at
) values (
 'c7171111-1111-4111-8111-111111111111','c7121111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111','PENDING',
 'c7172222-2222-4222-8222-222222222222',repeat('7',64),'accepted','complete',
 'Synthetic Group Card','group-card-client@example.test','2026-08-05',now()
);
insert into public.projects(id,client_id,enquiry_id,artist_id,title,status,currency) values
 ('c7131111-1111-4111-8111-111111111111',
 'c7121111-1111-4111-8111-111111111111',
 'c7171111-1111-4111-8111-111111111111',
 'a1111111-1111-4111-8111-111111111111','Group confirmation fixture','active','GBP');
insert into crm_private.gmail_thread_contexts(artist_id,client_id,enquiry_id,provider_thread_id,subject,created_at,updated_at)
values ('a1111111-1111-4111-8111-111111111111',
 'c7121111-1111-4111-8111-111111111111',
 'c7171111-1111-4111-8111-111111111111','group-card-synthetic-thread','Tattoo booking',now(),now());

insert into public.sessions(id,client_id,project_id,artist_id,appointment_type,status,
 start_at,end_at,duration_hours,price,currency) values
 ('c7141111-1111-4111-8111-111111111111','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '80 days 11 hours',
 date_trunc('day',now())+interval '80 days 18 hours',7,980,'GBP'),
 ('c7142222-2222-4222-8222-222222222222','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','confirmed',date_trunc('day',now())+interval '81 days 11 hours',
 date_trunc('day',now())+interval '81 days 18 hours',7,910,'GBP'),
 ('c7143333-3333-4333-8333-333333333333','c7121111-1111-4111-8111-111111111111',
 'c7131111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
 'tattoo_session','proposed',date_trunc('day',now())+interval '82 days 11 hours',
 date_trunc('day',now())+interval '82 days 18 hours',7,560,'GBP');

select is((select count(*)::int from crm_private.booking_cards where
 project_id='c7131111-1111-4111-8111-111111111111'),0,
 'unpaid sessions produce no confirmation cards');


select set_config('request.jwt.claims',
 '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
-- An ordinary project-status update is not a grouped payment receipt.
-- Requesting a deposit remains allowed; marking it paid would synthesize
-- separate per-session confirmations without one ledger credit or group.
select lives_ok($$select public.update_project_deposit(
  'c7131111-1111-4111-8111-111111111111',300,'requested')$$,
  'legacy request status remains available for a multi-session project');
select throws_ok($$select public.update_project_deposit(
  'c7131111-1111-4111-8111-111111111111',300,'paid')$$,
  '23514','use one grouped session deposit receipt for multiple confirmed future tattoo sessions',
  'legacy paid status cannot replace a grouped receipt');
select is((select deposit_status::text from public.projects where
  id='c7131111-1111-4111-8111-111111111111'),'requested',
  'refused marker leaves project request unchanged');
select is((select count(*)::int from crm_private.booking_cards where
  project_id='c7131111-1111-4111-8111-111111111111'),0,
  'refused marker creates no cards');

-- Exactly two future confirmed dates above. Preserve the existing three-date
-- grouped receipt coverage after confirming its third date.
update public.sessions set status='confirmed'
  where id='c7143333-3333-4333-8333-333333333333';

select ok(has_function_privilege('authenticated','public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)','EXECUTE')
  and not has_function_privilege('anon','public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)','EXECUTE')
  and not has_function_privilege('service_role','public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)','EXECUTE'),
  'only signed-in operators may invoke the grouped receipt');
select throws_ok($$select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,301,'studio_direct')$$,
 '22023',null,'wrong total rejected before ledger write');

create temporary table grouped_manual_result as
 select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct') as payload;
select is((select payload->>'confirmed' from grouped_manual_result),'true','one receipt confirmed');
select is((select payload->>'replayed' from grouped_manual_result),'false','new receipt is not replay');
select is((select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct')->>'replayed'),'true','identical receipt replays');
select throws_ok($$select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'cash')$$,
 '22023',null,'changed payment method cannot replay');
select throws_ok($$select public.record_grouped_session_deposit_receipt(
 'c7152222-2222-4222-8222-222222222222','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct')$$,
 '23514',null,'second grouped receipt cannot cover the same sessions');
select throws_ok($$select public.record_session_receipt(
 'c7141111-1111-4111-8111-111111111111','c7153333-3333-4333-8333-333333333333','deposit',100,'studio_direct')$$,
 '23514',null,'a solo receipt cannot duplicate a grouped deposit');

select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*) from public.payment_transactions t join public.payment_requests r on r.id=t.payment_request_id
 where r.project_id='c7131111-1111-4111-8111-111111111111'),1::bigint,'one canonical ledger credit');
select is((select sum(t.amount) from public.payment_transactions t join public.payment_requests r on r.id=t.payment_request_id
 where r.project_id='c7131111-1111-4111-8111-111111111111'),300::numeric,'ledger credits exactly the received transfer');
select is((select count(*) from public.session_deposit_groups g join public.payment_requests r on r.id=g.payment_request_id
 where g.project_id='c7131111-1111-4111-8111-111111111111' and g.allocation_source='manual_receipt'
 and g.policy_id is null and g.policy_version is null and r.provider is null and r.status='paid'),1::bigint,
 'one paid manual group without invented policy or provider');
select results_eq($$select m.amount from public.session_deposit_group_members m join public.session_deposit_groups g on g.id=m.group_id
 where g.project_id='c7131111-1111-4111-8111-111111111111' order by m.session_id$$,
 $$values (100::numeric(12,2)),(120::numeric(12,2)),(80::numeric(12,2))$$,'exact manual allocations');
select is((select count(*) from public.sessions where project_id='c7131111-1111-4111-8111-111111111111' and payment_status='deposit_paid'),
 3::bigint,'each session reflects its paid deposit');
select is((select count(*) from crm_private.booking_card_groups g join public.session_deposit_groups pg on pg.id=g.group_id
 where pg.project_id='c7131111-1111-4111-8111-111111111111'),1::bigint,'one grouped card');
select is((select count(*) from crm_private.booking_card_deliveries d join crm_private.booking_cards b on b.id=d.booking_card_id
 where b.project_id='c7131111-1111-4111-8111-111111111111'),1::bigint,'only one booking-card delivery');
select is((select count(*) from public.email_messages m where m.project_id='c7131111-1111-4111-8111-111111111111'
 and m.template_key='deposit_confirmation'),0::bigint,'no separate generic deposit confirmation');
select ok((select m.body like '%deposit £100, due at this session £880%'
 and m.body like '%deposit £120, due at this session £790%'
 and m.body like '%deposit £80, due at this session £480%'
 and m.body like '%Remaining balance across the booked dates: £2,150%'
 from public.email_messages m join crm_private.booking_cards b on b.id=m.booking_card_id
 where b.project_id='c7131111-1111-4111-8111-111111111111'), 'one email lists exact amounts and aggregate remaining');
-- A single future date still follows the established legacy path. No new
-- payment ledger is written by this compatibility operation.
insert into public.projects(id,client_id,artist_id,title,status,currency) values
  ('c7132222-2222-4222-8222-222222222222','c7121111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111','Synthetic single date','active','GBP');
insert into public.sessions(id,client_id,project_id,artist_id,appointment_type,status,
  start_at,end_at,duration_hours,price,currency) values
  ('c7144444-4444-4444-8444-444444444444','c7121111-1111-4111-8111-111111111111',
   'c7132222-2222-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111',
   'tattoo_session','confirmed',date_trunc('day',now())+interval '84 days 11 hours',
   date_trunc('day',now())+interval '84 days 18 hours',7,980,'GBP');
select set_config('request.jwt.claims',
  '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select lives_ok($$select public.update_project_deposit(
  'c7132222-2222-4222-8222-222222222222',250,'paid')$$,
  'single-date legacy paid marker remains compatible');
select is((select deposit_status::text from public.projects where
  id='c7132222-2222-4222-8222-222222222222'),'paid',
  'single-date project is marked paid');
select * from finish();
rollback;
