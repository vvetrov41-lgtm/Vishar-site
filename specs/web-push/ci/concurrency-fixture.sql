-- Disposable database only; no provider.
insert into auth.users(id,email) values ('f4300000-0000-4000-8000-000000000001','push-owner@example.test'),('f4300000-0000-4000-8000-000000000002','push-other@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f4300000-0000-4000-8000-000000000001','push-owner@example.test','Push Owner','booking_manager',true),
 ('f4300000-0000-4000-8000-000000000002','push-other@example.test','Push Other','read_only',true);
insert into public.artists(id,slug,display_name,timezone,default_currency,is_active) values
 ('f4300000-0000-4000-8000-000000000010','push-fixture','Push Fixture','Europe/London','GBP',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active) values
 ('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','manager',false,false,true,true,true);
insert into auth.sessions(id,user_id,created_at,updated_at,not_after) values
 ('f4300000-0000-4000-8000-000000000020','f4300000-0000-4000-8000-000000000001',now(),now(),now()+interval '1 hour'),
 ('f4300000-0000-4000-8000-000000000021','f4300000-0000-4000-8000-000000000002',now(),now(),now()+interval '1 hour');
insert into auth.refresh_tokens(token,user_id,revoked,session_id,created_at,updated_at) values
 ('push-fixture-owner','f4300000-0000-4000-8000-000000000001',false,'f4300000-0000-4000-8000-000000000020',now(),now()),
 ('push-fixture-other','f4300000-0000-4000-8000-000000000002',false,'f4300000-0000-4000-8000-000000000021',now(),now());
insert into crm_private.web_push_pilot(profile_id,artist_id,enabled,until_at,key_version,max_day)
values ('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010',true,clock_timestamp()+interval '1 hour','f4300000-0000-4000-8000-000000000030',1);
select set_config('request.jwt.claims','{"role":"service_role"}',false);
select public.service_web_push_register('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','f4300000-0000-4000-8000-000000000020','aal1',repeat('a',64),repeat('x',100),'f4300000-0000-4000-8000-000000000030');
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,status,dedupe_key,created_at,scheduled_at)
values ('f4300000-0000-4000-8000-000000000040','f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','system.web_push_test','Synthetic Push','pending','push-fixture:exact',clock_timestamp(),clock_timestamp()),
 ('f4300000-0000-4000-8000-000000000041','f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','system.web_push_test','Other synthetic','pending','push-fixture:other',clock_timestamp(),clock_timestamp());
update crm_private.web_push_pilot set test_notification_id='f4300000-0000-4000-8000-000000000040' where profile_id='f4300000-0000-4000-8000-000000000001';
