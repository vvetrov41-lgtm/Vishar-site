-- Private arrival guides. Synthetic rows only, rolled back; no provider is contacted.
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);

-- Artist B sends private-guide consultations, artist A sends the public map.
create temporary table f as select
  'a1111111-1111-4111-8111-111111111111'::uuid as a,
  'a2222222-2222-4222-8222-222222222222'::uuid as b,
  'https://a.example.test/arrival/'||repeat('1',32)||'/' as shared_a,
  'https://b.example.test/arrival/'||repeat('2',32)||'/' as shared_b,
  'https://booking.example.test/appointments/arrival/' as base,
  date_trunc('day',now())+interval '30 days 11 hours' as t0;
grant select on f to public;
create function pg_temp.link(p_text text) returns text language sql as
 $$select substring(p_text from 'https://booking[.]example[.]test/appointments/arrival/[0-9a-f]{64}')$$;
create function pg_temp.token(p_text text) returns text language sql as
 $$select right(pg_temp.link(p_text),64)$$;
create function pg_temp.opens(p_token text, p_image integer default null) returns text language plpgsql as $$
declare r record; begin
  select * into r from public.service_resolve_private_arrival_guide(p_token,p_image);
  return r.guide_ref||':'||r.content_version;
exception when insufficient_privilege then return 'unavailable'; end $$;
create function pg_temp.card_email(p_session uuid) returns text language sql as $$
  select m.body||' '||m.html_body from public.email_messages m
  join crm_private.booking_cards c on c.id=m.booking_card_id
  where c.session_id=p_session and c.superseded_at is null $$;

grant execute on function pg_temp.link(text),pg_temp.token(text) to public;
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,external_account_label,is_enabled)
select x.id,'email','google','arrival-mail-'||left(x.id::text,2),'arrival@example.test',true
from (select a id from f union select b from f) x
where not exists (select 1 from public.artist_integrations i where i.artist_id=x.id
  and i.integration_type='email' and i.provider='google' and i.is_enabled);
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,external_account_label,is_enabled)
select a,'whatsapp','meta_cloud_api','vladimir-production','Synthetic WhatsApp',true from f
where not exists (select 1 from public.artist_integrations i where i.artist_id=f.a
  and i.integration_type='whatsapp' and i.is_enabled);
select public.service_set_instagram_integration(a,'vladimir-instagram','17841400000000001',
  'arrival.synthetic',array['instagram_business_basic','instagram_business_manage_messages']) from f;
update crm_private.booking_card_artist_settings s set
  email_enabled=true,instagram_enabled=(s.artist_id=f.a),whatsapp_enabled=false,
  appointment_start_from=null,appointment_created_from=null,
  client_action_base_url='https://booking.vishartattoo.com/appointments/respond/',
  studio_name='Synthetic Studio',studio_address='1 Example Street',
  studio_map_url='https://maps.app.goo.gl/synthetic',
  arrival_guide_url=case when s.artist_id=f.a then f.shared_a else f.shared_b end,
  preparation_guide_url='https://example.test/faq/'
from f where s.artist_id in (f.a,f.b);

insert into public.clients(id,full_name,email,phone,preferred_contact)
select ('f42100'||n||'-0000-4000-8000-000000000001')::uuid,'Synthetic '||n,'arrival-'||n||'@example.test',
  case when n='07' then '+447700900421' end,
  case n when '07' then 'WhatsApp' when '08' then 'Instagram' else 'Email' end
from unnest(array['01','02','03','04','05','06','07','08','09']) n;
-- A Gmail thread makes Email the conversation channel of clients 01-05.
create temporary table mail_clients as select x.artist,x.n from f,
  lateral (values (f.b,'01'),(f.b,'02'),(f.b,'03'),(f.b,'04'),(f.a,'05')) x(artist,n);
insert into public.enquiries(id,client_id,artist_id,reference_number,idempotency_key,intake_fingerprint,status,
  intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at)
select ('f42103'||n||'-0000-4000-8000-000000000001')::uuid,('f42100'||n||'-0000-4000-8000-000000000001')::uuid,artist,
  'PENDING',gen_random_uuid(),repeat(md5(n),2),'accepted','complete','Synthetic '||n,'arrival-'||n||'@example.test','2026-08-05',now()
from mail_clients;
insert into crm_private.gmail_thread_contexts(artist_id,client_id,enquiry_id,provider_thread_id,subject,created_at,updated_at)
select artist,('f42100'||n||'-0000-4000-8000-000000000001')::uuid,('f42103'||n||'-0000-4000-8000-000000000001')::uuid,
  'arrival-thread-'||n,'Consultation',now(),now() from mail_clients;

-- 1. Default OFF: nothing configured, nothing changes.
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at)
select 'f4210101-0000-4000-8000-000000000001',b,'f4210001-0000-4000-8000-000000000001',
  'in_person_consultation','confirmed',t0,t0+interval '30 minutes' from f;
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at)
select 'f4210102-0000-4000-8000-000000000001',b,'f4210002-0000-4000-8000-000000000001',
  'in_person_consultation','proposed',t0+interval '1 hour',t0+interval '90 minutes' from f;
select ok(position((select shared_b from f) in pg_temp.card_email('f4210101-0000-4000-8000-000000000001'))>0,
  'OFF: the booking email keeps the shared guide');
select is((select count(*)::int from crm_private.private_arrival_settings),0,'OFF: the migration configures nobody');
select is((select count(*)::int from crm_private.private_arrival_admissions)
  +(select count(*)::int from crm_private.private_arrival_capabilities),0,'OFF: no admission and no capability');

-- 2. The cutover is guarded.
insert into crm_private.private_arrival_settings(artist_id,link_base_url,enabled,image_count)
select x.id,f.base,true,2 from f, lateral (values (f.a),(f.b)) x(id);
select throws_ok($$update crm_private.private_arrival_settings set cutover_at=now()+interval '1 hour',legacy_cutoff_at=now()+interval '60 days'$$,
  '23514',null,'a cutover needs published content');
select throws_ok($$update crm_private.private_arrival_settings set content_version=1,cutover_at=now()-interval '1 hour',legacy_cutoff_at=now()+interval '60 days'$$,
  '23514',null,'a cutover cannot be backdated');
select throws_ok($$update crm_private.private_arrival_settings set content_version=1,cutover_at=now()+interval '1 hour'$$,
  '23514',null,'a cutover needs a finite end for the shared guide');
select lives_ok($$update crm_private.private_arrival_settings set content_version=1,cutover_at=now()+interval '1 hour',legacy_cutoff_at=now()+interval '60 days'$$,
  'a scheduled cutover is accepted');
select throws_ok($$update crm_private.private_arrival_settings set cutover_at=null,legacy_cutoff_at=null$$,
  '23514',null,'a cutover is one-way');
select is(crm_private.private_arrival_cohort((select b from f),array['f4210101-0000-4000-8000-000000000001']::uuid[]),
  'shared','before the cutover every booking keeps the shared guide');

-- now() is frozen in this transaction, so move the epoch instead of the clock.
alter table crm_private.private_arrival_settings disable trigger private_arrival_settings_guard;
update crm_private.private_arrival_settings set cutover_at=now()-interval '1 day';
alter table crm_private.private_arrival_settings enable trigger private_arrival_settings_guard;
update public.sessions set created_at=now()-interval '10 days'
where id in ('f4210101-0000-4000-8000-000000000001','f4210102-0000-4000-8000-000000000001');
update crm_private.booking_cards set created_at=now()-interval '10 days'
where session_id='f4210101-0000-4000-8000-000000000001';

-- 3. New booking: personal link only, hash-only custody.
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at)
select 'f4210103-0000-4000-8000-000000000001',b,'f4210003-0000-4000-8000-000000000001',
  'in_person_consultation','confirmed',t0+interval '2 hours',t0+interval '150 minutes' from f;
create temporary table n1 as select pg_temp.card_email('f4210103-0000-4000-8000-000000000001') as mail;
grant select on n1 to public;
select ok(pg_temp.link(mail) is not null and mail !~ '[.][a-z]+/arrival/','new booking: personal link, no shared guide') from n1;
select is((select count(*)::int from regexp_matches(mail,'appointments/arrival/[0-9a-f]{64}','g')),2,
  'text and HTML carry the link') from n1;
select is((select count(distinct x[1])::int from regexp_matches(mail,'appointments/arrival/([0-9a-f]{64})','g') x),1,
  'and it is the same link') from n1;
select is((select count(*)::int from crm_private.private_arrival_capabilities k, n1
  where k.token_hash=encode(extensions.digest(pg_temp.token(mail),'sha256'),'hex')
    and k.token_hash<>pg_temp.token(mail)
    and k.expires_at=(select t0+interval '150 minutes'+interval '120 minutes' from f)),1,
  'only the hash is stored; it expires at the end plus the grace');
select is((select count(*)::int from crm_private.appointment_client_action_tokens t, n1
  where t.token_hash=encode(extensions.digest(pg_temp.token(mail),'sha256'),'hex')),0,'it is not an action token');

-- 4. Repeat, asset and identity boundaries.
set local role service_role;
create temporary table answers as select g.* from pg_temp.n1,
  lateral public.service_resolve_private_arrival_guide(pg_temp.token(mail)) g;
select is((select count(*)::int from (select g.* from pg_temp.n1, generate_series(1,3),
  lateral public.service_resolve_private_arrival_guide(pg_temp.token(mail)) g) x),3,'opening is repeatable');
reset role;
select is((select a.guide_ref from answers a),(select p.guide_ref from crm_private.private_arrival_settings p, f
  where p.artist_id=f.b),'the link opens its own artist guide');
select isnt(pg_temp.opens(pg_temp.token(mail),2),'unavailable','a declared image opens') from n1;
select is(pg_temp.opens(pg_temp.token(mail),3),'unavailable','an undeclared image does not') from n1;
select is(pg_temp.opens(pg_temp.token(mail),0),'unavailable','nor does image zero') from n1;
select is(pg_temp.opens(repeat('0',64)),'unavailable','an unknown token gives the same answer');
select is(pg_temp.opens(null),'unavailable','so does a missing one');
select ok(not has_function_privilege('anon','public.service_resolve_private_arrival_guide(text,integer)','execute')
  and not has_function_privilege('authenticated','public.service_resolve_private_arrival_guide(text,integer)','execute')
  and not has_table_privilege('service_role','crm_private.private_arrival_capabilities','select')
  and not has_table_privilege('authenticated','crm_private.private_arrival_settings','select'),
  'no API role reads custody; only the backend resolves');
update crm_private.private_arrival_capabilities k set artist_id=(select a from f)
from n1 where k.token_hash=encode(extensions.digest(pg_temp.token(n1.mail),'sha256'),'hex');
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','a link never opens for another artist') from n1;
update crm_private.private_arrival_capabilities k set artist_id=(select b from f)
from n1 where k.token_hash=encode(extensions.digest(pg_temp.token(n1.mail),'sha256'),'hex');

-- 5. A repeated dispatch neither resends nor mints.
create temporary table before_retry as select count(*) n from crm_private.private_arrival_capabilities;
select crm_private.dispatch_booking_card_once(c.id) from crm_private.booking_cards c
where c.session_id='f4210103-0000-4000-8000-000000000001' and c.superseded_at is null;
select crm_private.create_booking_card_email(c.id,repeat('a',64),repeat('b',64)) from crm_private.booking_cards c
where c.session_id='f4210103-0000-4000-8000-000000000001' and c.superseded_at is null;
select is((select count(*)::int from public.email_messages where client_id='f4210003-0000-4000-8000-000000000001'),1,'one email after a retry');
select is((select count(*) from crm_private.private_arrival_capabilities),(select n from before_retry),'and no extra capability');

-- 6. Earlier bookings.
update public.sessions set start_at=start_at+interval '1 day',end_at=end_at+interval '1 day',calendar_version=calendar_version+1
where id='f4210101-0000-4000-8000-000000000001';
select ok(position((select shared_b from f) in pg_temp.card_email('f4210101-0000-4000-8000-000000000001'))>0
  and pg_temp.link(pg_temp.card_email('f4210101-0000-4000-8000-000000000001')) is null,
  'an earlier booking keeps the shared guide after a reschedule');
update public.sessions set status='confirmed' where id='f4210102-0000-4000-8000-000000000001';
select is((select d.outcome from crm_private.booking_card_channel_decisions d join crm_private.booking_cards c on c.id=d.booking_card_id
  where c.session_id='f4210102-0000-4000-8000-000000000001' and c.superseded_at is null),'delivery_unavailable',
  'an earlier booking with no snapshot from before the cutover is held');
select is((select count(*)::int from public.email_messages where client_id='f4210002-0000-4000-8000-000000000001'),0,'and nothing was sent');
select is(crm_private.private_arrival_cohort((select b from f),
  array['f4210101-0000-4000-8000-000000000001','f4210103-0000-4000-8000-000000000001']::uuid[]),'private',
  'one new booking makes a grouped message private');
update crm_private.private_arrival_settings set legacy_cutoff_at=now()+interval '20 days' where artist_id=(select b from f);
select is(crm_private.private_arrival_cohort((select b from f),array['f4210101-0000-4000-8000-000000000001']::uuid[]),
  'hold','the shared guide is not sent for a visit past the cutoff');
select is((select count(*)::int from crm_private.private_arrival_admissions
  where session_id in ('f4210101-0000-4000-8000-000000000001','f4210102-0000-4000-8000-000000000001')),0,'no earlier booking is admitted');

-- 7. Revocation: reschedule, venue, switch, expiry, cancellation.
update public.sessions set start_at=start_at+interval '2 days',end_at=end_at+interval '2 days',calendar_version=calendar_version+1
where id='f4210103-0000-4000-8000-000000000001';
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','a reschedule closes the old link') from n1;
create temporary table n2 as select pg_temp.card_email('f4210103-0000-4000-8000-000000000001') as mail;
select isnt(pg_temp.opens(pg_temp.token(mail)),'unavailable','and the new card carries a working one') from n2;
update crm_private.private_arrival_settings set enabled=false where artist_id=(select b from f);
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','the switch closes links') from n2;
update crm_private.private_arrival_settings set enabled=true,link_epoch=1 where artist_id=(select b from f);
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','turning the switch on again does not bring a closed link back') from n2;
create temporary table n2b as select crm_private.issue_private_arrival_link((select b from f),
  array['f4210103-0000-4000-8000-000000000001']::uuid[]) as mail;
select isnt(pg_temp.opens(pg_temp.token(mail)),'unavailable','a link issued after that works') from n2b;
update crm_private.booking_card_artist_settings set studio_address='2 Example Street' where artist_id=(select b from f);
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','a venue change closes links') from n2b;
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at)
select 'f4210104-0000-4000-8000-000000000001',b,'f4210004-0000-4000-8000-000000000001',
  'in_person_consultation','confirmed',t0+interval '4 hours',t0+interval '270 minutes' from f;
select is((select d.outcome from crm_private.booking_card_channel_decisions d join crm_private.booking_cards c on c.id=d.booking_card_id
  where c.session_id='f4210104-0000-4000-8000-000000000001'),'delivery_unavailable',
  'a new booking is held, not given the shared guide, until the new venue is published');
update crm_private.private_arrival_settings set content_version=config_version where artist_id=(select b from f);
create temporary table n3 as select crm_private.issue_private_arrival_link((select b from f),
  array['f4210103-0000-4000-8000-000000000001']::uuid[]) as mail
union all select crm_private.issue_private_arrival_link((select b from f),
  array['f4210104-0000-4000-8000-000000000001']::uuid[]);
select is((select count(*)::int from n3 where pg_temp.opens(pg_temp.token(mail))<>'unavailable'),2,'published again, links work');
update crm_private.private_arrival_capabilities k set created_at=now()-interval '2 hours',expires_at=now()-interval '1 second'
from crm_private.private_arrival_capability_sessions m
where m.capability_id=k.id and m.session_id='f4210104-0000-4000-8000-000000000001';
select is((select count(*)::int from n3 where pg_temp.opens(pg_temp.token(mail))<>'unavailable'),1,'an expired link is closed');
update public.sessions set status='cancelled',cancelled_at=now() where id='f4210103-0000-4000-8000-000000000001';
select is((select count(*)::int from n3 where pg_temp.opens(pg_temp.token(mail))<>'unavailable'),0,'a cancellation closes the link');
select is(crm_private.issue_private_arrival_link((select b from f),array['f4210103-0000-4000-8000-000000000001']::uuid[]),
  null::text,'nothing is issued for a cancelled booking');
select is(crm_private.issue_private_arrival_link((select a from f),array['f4210104-0000-4000-8000-000000000001']::uuid[]),
  null::text,'nor for another artist booking');

-- 8. The public consultation map is not an arrival guide.
insert into public.sessions(id,artist_id,client_id,appointment_type,status,start_at,end_at)
select 'f4210105-0000-4000-8000-000000000001',a,'f4210005-0000-4000-8000-000000000001',
  'in_person_consultation','confirmed',t0+interval '6 hours',t0+interval '390 minutes' from f;
select ok(pg_temp.card_email('f4210105-0000-4000-8000-000000000001') like '%Get directions%'
  and pg_temp.link(pg_temp.card_email('f4210105-0000-4000-8000-000000000001')) is null
  and position((select shared_a from f) in pg_temp.card_email('f4210105-0000-4000-8000-000000000001'))=0,
  'artist A consultation keeps the map and mints nothing');

-- 9. Lifecycle reminders: Email, WhatsApp with fallback, Instagram.
insert into public.projects(id,client_id,artist_id,title)
select ('f42102'||n||'-0000-4000-8000-000000000001')::uuid,('f42100'||n||'-0000-4000-8000-000000000001')::uuid,a,'Synthetic '||n
from f, unnest(array['06','07','08','09']) n;
insert into public.communication_conversations(artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
select a,'whatsapp',(select i.integration_key from public.artist_integrations i where i.artist_id=f.a
  and i.integration_type='whatsapp' and i.is_enabled limit 1),'447700900421','f4210007-0000-4000-8000-000000000001','linked','open' from f;
select public.record_communication_inbound_message(a,'instagram','vladimir-instagram','900000042108',
  'ig_mid_ARRIVAL000001',now()-interval '30 minutes','text','Hi','[]'::jsonb,null) from f;
update public.communication_conversations set client_id='f4210008-0000-4000-8000-000000000001',link_state='linked'
where channel='instagram' and external_contact_id='900000042108';
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,status,start_at,end_at)
select ('f42101'||x.n||'-0000-4000-8000-000000000001')::uuid,a,('f42100'||x.n||'-0000-4000-8000-000000000001')::uuid,
  ('f42102'||x.n||'-0000-4000-8000-000000000001')::uuid,'tattoo_session','confirmed',t0+x.shift,t0+x.shift+interval '1 hour'
from f, (values ('06',interval '5 days'),('07',interval '6 days'),('08',interval '7 days'),('09',interval '8 days')) x(n,shift);
select is((select string_agg(crm_private.enrol_booked_session_in_lifecycle(s.id,'arrival_test'),',')
  from public.sessions s where s.project_id::text like 'f42102%'),'enrolled,enrolled,enrolled,enrolled','reminders are scheduled');
update crm_private.lifecycle_whatsapp_template_registry set approval_status='APPROVED',
  provider_template_id='123456789012345',verified_at=now(),
  template_name=case purpose when 'session_reminder_72h' then 'vishar_lifecycle_reminder_72h_v4'
    when 'session_reminder_24h' then 'vishar_lifecycle_reminder_24h_v4' else template_name end
where artist_id=(select a from f);
set local role service_role;
select public.service_set_lifecycle_whatsapp_delivery_enabled((select a from pg_temp.f),true);
select count(*) from public.service_run_automation_tick(500);
reset role;
update public.sessions s set start_at=x.at,end_at=x.at+interval '1 hour',calendar_version=calendar_version+1
from (select n,date_bin('5 minutes',now(),'2000-01-01'::timestamptz)+h as at from (values
  ('06',interval '17 hours'),('07',interval '19 hours'),('08',interval '21 hours'),('09',interval '71 hours')) v(n,h)) x
where s.id=('f42101'||x.n||'-0000-4000-8000-000000000001')::uuid;
update public.clients set preferred_contact='WhatsApp' where id='f4210009-0000-4000-8000-000000000001';
insert into public.communication_conversations(artist_id,channel,integration_key,external_contact_id,client_id,link_state,state)
select a,'whatsapp',(select i.integration_key from public.artist_integrations i where i.artist_id=f.a
  and i.integration_type='whatsapp' and i.is_enabled limit 1),'447700900422','f4210009-0000-4000-8000-000000000001','linked','open' from f;
set local role service_role;
select count(*) from public.service_run_automation_tick(500);
select count(*) from public.service_run_automation_tick(500);
reset role;
create temporary table reminders as select right(split_part(m.client_id::text,'-',1),2) n,m.body||' '||m.html_body as mail
from public.email_messages m where m.template_key='session_reminder_24h' and m.client_id::text like 'f42100%';
select results_eq($$select n from reminders order by n$$,$$values ('06'),('07')$$,
  '24h: one Email each for the Email client and for the WhatsApp client');
select is((select count(*)::int from reminders where pg_temp.opens(pg_temp.token(mail))<>'unavailable'
  and mail !~ '[.][a-z]+/arrival/'),2,'both carry a working personal link and no shared guide');
select is((select count(*)::int from crm_private.lifecycle_whatsapp_payloads p
  where p.session_id='f4210107-0000-4000-8000-000000000001'),0,'24h: the approved static template is not used for a new booking');
select is((select string_agg(p.purpose,',') from crm_private.lifecycle_whatsapp_payloads p
  where p.session_id='f4210109-0000-4000-8000-000000000001'),'session_reminder_72h','72h on WhatsApp has no arrival link and is unchanged');
select ok((select count(*)=1 and bool_and(pg_temp.opens(pg_temp.token(p.message_text))<>'unavailable'
    and p.message_text !~ '[.][a-z]+/arrival/' and p.message_text like '%How to prepare: https://example.test/faq/%')
  from crm_private.lifecycle_instagram_payloads p where p.session_id='f4210108-0000-4000-8000-000000000001'
    and p.purpose='session_reminder_24h'),'24h on Instagram carries the personal link once');

-- 10. WhatsApp guard, and a link shared by several visits.
select throws_ok($$insert into crm_private.lifecycle_whatsapp_payloads(automation_job_id,communication_message_id,
    artist_id,session_id,purpose,template_name,template_language,body_parameters,members)
  select gen_random_uuid(),gen_random_uuid(),a,'f4210107-0000-4000-8000-000000000001','session_reminder_24h',
    'vishar_lifecycle_reminder_24h_v5','en_GB','[]','[]' from f$$,'23514',
  'approved WhatsApp template carries the shared arrival link','the payload guard refuses a static template');
select throws_ok($$insert into crm_private.booking_card_whatsapp_payloads(booking_card_id,template_name)
  select id,'booking_card_consultation_v2' from crm_private.booking_cards
  where session_id='f4210104-0000-4000-8000-000000000001' and superseded_at is null$$,'23514',
  'approved WhatsApp template carries the shared arrival link','for a booking card too');
update public.sessions set client_id='f4210006-0000-4000-8000-000000000001',project_id='f4210206-0000-4000-8000-000000000001'
where id='f4210107-0000-4000-8000-000000000001';
create temporary table g as select crm_private.issue_private_arrival_link((select a from f),
  array['f4210106-0000-4000-8000-000000000001','f4210107-0000-4000-8000-000000000001']::uuid[]) as mail;
select isnt(pg_temp.opens(pg_temp.token(mail)),'unavailable','one link serves every visit in the message') from g;
update public.sessions set status='cancelled',cancelled_at=now() where id='f4210107-0000-4000-8000-000000000001';
select is(pg_temp.opens(pg_temp.token(mail)),'unavailable','and closes when one of them is cancelled') from g;

-- 11. A deleted visit, an archived client, and the bound under a visit lock.
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,status,start_at,end_at)
select ('f42101'||n||'-0000-4000-8000-000000000001')::uuid,a,'f4210006-0000-4000-8000-000000000001',
  'f4210206-0000-4000-8000-000000000001','tattoo_session','confirmed',
  t0+interval '40 days'+n::int*interval '1 day',t0+interval '40 days 1 hour'+n::int*interval '1 day'
from f, unnest(array['11','12','13']) n;
create temporary table d as select 1 as n,crm_private.issue_private_arrival_link((select a from f),
  array['f4210112-0000-4000-8000-000000000001','f4210111-0000-4000-8000-000000000001']::uuid[]) as mail
union all select 2,crm_private.issue_private_arrival_link((select a from f),
  array['f4210113-0000-4000-8000-000000000001','f4210111-0000-4000-8000-000000000001']::uuid[]);
select is((select count(*)::int from d where pg_temp.opens(pg_temp.token(mail))<>'unavailable'),2,'two grouped links work');
select is((select count(*)::int from public.sessions s where s.xmax::text=pg_current_xact_id()::text
  and s.id::text ~ '^f421011[123]'),3,'issuing holds a lock on every visit it names');
update public.clients set archived_at=now() where id='f4210006-0000-4000-8000-000000000001';
select is((select count(*)::int from d where pg_temp.opens(pg_temp.token(mail))<>'unavailable'),0,'an archived client opens nothing');
update public.clients set archived_at=null where id='f4210006-0000-4000-8000-000000000001';
delete from public.sessions where id='f4210112-0000-4000-8000-000000000001';
select is((select pg_temp.opens(pg_temp.token(mail)) from d where n=1),'unavailable',
  'deleting one visit closes the link for the whole group');
select isnt((select pg_temp.opens(pg_temp.token(mail)) from d where n=2),'unavailable','a link without that visit stays open');
delete from crm_private.private_arrival_capability_sessions where session_id='f4210113-0000-4000-8000-000000000001';
select is((select pg_temp.opens(pg_temp.token(mail)) from d where n=2),'unavailable','a missing visit is refused even without the revocation mark');
create temporary table bound as select i,crm_private.issue_private_arrival_link((select a from f),
  array['f4210111-0000-4000-8000-000000000001']::uuid[]) as mail from generate_series(1,13) i;
select is((select count(mail)::int||'/'||count(*) filter (where pg_temp.opens(pg_temp.token(mail))<>'unavailable') from bound),
  '11/11','the bound stops new links and closes none already sent');

select * from finish();
rollback;
