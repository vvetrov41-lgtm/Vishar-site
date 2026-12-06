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
 'c7171111-1111-4111-8111-111111111111','group-card-synthetic-thread','Tattoo booking',now()-interval '2 days',now()-interval '2 days');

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
 'tattoo_session','confirmed',date_trunc('day',now())+interval '82 days 11 hours',
 date_trunc('day',now())+interval '82 days 18 hours',7,560,'GBP');

select is((select count(*)::int from crm_private.booking_cards where
 project_id='c7131111-1111-4111-8111-111111111111'),0,
 'unpaid sessions produce no confirmation cards');



-- Synthetic real inbound routing. No actual provider request.
select public.service_set_instagram_integration(
 'a1111111-1111-4111-8111-111111111111','vladimir-instagram','17841400000000001',
 'vladimir.synthetic',array['instagram_business_basic','instagram_business_manage_messages']);
update crm_private.booking_card_artist_settings
set email_enabled=true,whatsapp_enabled=false,instagram_enabled=true,appointment_start_from=null
where artist_id='a1111111-1111-4111-8111-111111111111';
select public.record_communication_inbound_message(
 'a1111111-1111-4111-8111-111111111111','instagram','vladimir-instagram','900000000011',
 'ig_mid_GROUPTEST00000001',now()-interval '1 minute','text','Hi, ready to book','[]'::jsonb,null);
update public.communication_conversations set client_id='c7121111-1111-4111-8111-111111111111',link_state='linked'
where artist_id='a1111111-1111-4111-8111-111111111111' and channel='instagram' and external_contact_id='900000000011';

select set_config('request.jwt.claims',
 '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
-- Prove the fixture really selects the intended channel before recording money.
select results_eq($group_test$select channel,outcome from crm_private.resolve_booking_card_channel(
 'c7121111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111')$group_test$,
 $group_expected$values ('instagram'::text,'selected'::text)$group_expected$,'real latest inbound selects instagram');
select lives_ok($group_receipt$select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct')$group_receipt$,
 'one grouped receipt is accepted');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary view grouped_channel_cards as select b.* from crm_private.booking_cards b
where b.project_id='c7131111-1111-4111-8111-111111111111' and b.superseded_at is null;

select results_eq($$select d.channel::text from crm_private.booking_card_deliveries d join grouped_channel_cards b on b.id=d.booking_card_id$$,
 $$values ('instagram'::text)$$,'one grouped card through instagram, no email or sibling channel');

select ok((select p.message_text like '%price £980, deposit £100, due £880%'
 and p.message_text like '%price £910, deposit £120, due £790%'
 and p.message_text like '%price £560, deposit £80, due £480%'
 and p.message_text like '%Total remaining across all dates: £2,150%'
 and p.message_text like '%Cancel booking: https://%'
 and p.message_text like '%Confirm all sessions: https://%'
 and p.message_text like '%Need another time: https://%'
 and p.message_text like '%Get directions: https://%'
 and p.message_text like '%How to prepare: https://%'
 and char_length(p.message_text)<=1000
 from crm_private.booking_card_instagram_payloads p join grouped_channel_cards b on b.id=p.booking_card_id),
 'Instagram payload has three individual prices, paid shares and due amounts within provider limit');
select * from finish();
rollback;
