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



-- Rollback-only provider metadata, never actual approval or a real send.
update public.artist_integrations set is_enabled=false
where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp';
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
select 'a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}'::jsonb,true
where not exists(select 1 from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp' and integration_key='vladimir-production');
update public.artist_integrations set is_enabled=true
where artist_id='a1111111-1111-4111-8111-111111111111' and integration_type='whatsapp' and integration_key='vladimir-production';
update crm_private.booking_card_artist_settings
set email_enabled=true,whatsapp_enabled=true,instagram_enabled=false,
 whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4',whatsapp_tattoo_template_status='APPROVED',
 whatsapp_consultation_template_name='booking_card_consultation_v3',whatsapp_consultation_template_status='APPROVED',
 whatsapp_template_language='en_GB',appointment_start_from=null
where artist_id='a1111111-1111-4111-8111-111111111111';
insert into crm_private.whatsapp_template_proposals(artist_id,kind,template_name,template_language,approval_status,provider_template_id,verified_at)
values ('a1111111-1111-4111-8111-111111111111','booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','en_GB','APPROVED','123456789012345',now())
on conflict(artist_id,kind) do update set template_name=excluded.template_name,template_language=excluded.template_language,
 approval_status=excluded.approval_status,provider_template_id=excluded.provider_template_id,verified_at=excluded.verified_at;
insert into public.communication_conversations(id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
values ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','vladimir-production','447700900611','c7121111-1111-4111-8111-111111111111','linked','open');
insert into public.communication_messages(conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp)
values ('c7181111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','text','Hello',now()-interval '1 minute');

select set_config('request.jwt.claims',
 '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
-- Prove the fixture really selects the intended channel before recording money.
select results_eq($group_test$select channel,outcome from crm_private.resolve_booking_card_channel(
 'c7121111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111')$group_test$,
 $group_expected$values ('whatsapp'::text,'selected'::text)$group_expected$,'real latest inbound selects whatsapp');
select lives_ok($group_receipt$select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct')$group_receipt$,
 'one grouped receipt is accepted');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temporary view grouped_channel_cards as select b.* from crm_private.booking_cards b
where b.project_id='c7131111-1111-4111-8111-111111111111' and b.superseded_at is null;

select results_eq($$select d.channel::text from crm_private.booking_card_deliveries d join grouped_channel_cards b on b.id=d.booking_card_id$$,
 $$values ('whatsapp'::text)$$,'one grouped card through whatsapp, no email or sibling channel');

select ok((select jsonb_array_length(p.body_parameters)=6
 and p.body_parameters->>3='£300'
 and p.body_parameters->>4='Total remaining across all dates'
 and p.body_parameters->>5 like '%£2,150 total; per session:%price £980, deposit £100, due £880%'
 and p.body_parameters->>5 like '%price £910, deposit £120, due £790%'
 and p.body_parameters->>5 like '%price £560, deposit £80, due £480%'
 and p.body_parameters->>5 !~ E'[\n\r\t]'
 from crm_private.booking_card_whatsapp_payloads p join grouped_channel_cards b on b.id=p.booking_card_id),
 'WhatsApp live-equivalent v4 six-variable payload has a clearly labelled total and per-date amounts');
select * from finish();
rollback;
