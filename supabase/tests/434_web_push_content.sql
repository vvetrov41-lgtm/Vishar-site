-- Isolated pgTAP after Web Push content migration; fixture setup derived from 432. Never production.
begin;
select no_plan();
insert into auth.users(id,email) values ('f4320000-0000-4000-8000-000000000001','regular-owner@example.test'),('f4320000-0000-4000-8000-000000000002','regular-other@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f4320000-0000-4000-8000-000000000001','regular-owner@example.test','Push Owner','booking_manager',true),
 ('f4320000-0000-4000-8000-000000000002','regular-other@example.test','Push Other','read_only',true);
insert into public.artists(id,slug,display_name,timezone,default_currency,is_active) values
 ('f4320000-0000-4000-8000-000000000010','regular-fixture','Regular Fixture','Europe/London','GBP',true),
 ('f4320000-0000-4000-8000-000000000011','regular-other-artist','Other Artist','Europe/London','GBP',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active) values
 ('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','manager',false,false,true,true,true),
 ('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000011','manager',false,false,true,true,true),
 ('f4320000-0000-4000-8000-000000000002','f4320000-0000-4000-8000-000000000010','manager',false,false,true,true,true);
insert into auth.sessions(id,user_id,created_at,updated_at,not_after) values
 ('f4320000-0000-4000-8000-000000000020','f4320000-0000-4000-8000-000000000001',now(),now(),now()+interval '1 hour'),
 ('f4320000-0000-4000-8000-000000000021','f4320000-0000-4000-8000-000000000002',now(),now(),now()+interval '1 hour');
insert into auth.refresh_tokens(token,user_id,revoked,session_id,created_at,updated_at) values
 ('regular-fixture-owner','f4320000-0000-4000-8000-000000000001',false,'f4320000-0000-4000-8000-000000000020',now(),now()),
 ('regular-fixture-other','f4320000-0000-4000-8000-000000000002',false,'f4320000-0000-4000-8000-000000000021',now(),now());
insert into crm_private.web_push_pilot(profile_id,artist_id,enabled,until_at,key_version,max_day)
values ('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010',true,clock_timestamp()+interval '1 hour','f4320000-0000-4000-8000-000000000030',1);
-- Real owner profiles keep their normal notification preferences enabled.
insert into public.notification_preferences(profile_id,channel,is_enabled)
values ('f4320000-0000-4000-8000-000000000001','telegram',true),
 ('f4320000-0000-4000-8000-000000000001','email',true);
insert into crm_private.telegram_destinations(id,destination_kind,profile_id,chat_id,chat_type,safe_label,connected_by_profile_id,connected_at)
values ('f4320000-0000-4000-8000-000000000050','profile','f4320000-0000-4000-8000-000000000001','700432','private','Web Push test Telegram destination','f4320000-0000-4000-8000-000000000001',now()-interval '1 minute');
create temporary table push_receipts(name text primary key, receipt jsonb);
grant all on push_receipts to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
insert into push_receipts values ('device',public.service_web_push_register('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','f4320000-0000-4000-8000-000000000020','aal1',repeat('a',64),repeat('x',100),'f4320000-0000-4000-8000-000000000030'));
reset role;
update crm_private.web_push_pilot p
set test_only=false,test_notification_id=null,regular_device_id=d.id,regular_device_version=d.version,regular_since=clock_timestamp()
from crm_private.web_push_devices d
where p.profile_id='f4320000-0000-4000-8000-000000000001' and d.profile_id=p.profile_id and d.revoked_at is null;

-- Exact final permit can carry fixed metadata only. A different notification cannot consume it.
update public.profiles set ui_language='ru' where id='f4320000-0000-4000-8000-000000000001';
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,body,entity_type,entity_id,status,dedupe_key,created_at,scheduled_at)
values ('f4320000-0000-4000-8000-000000000046','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010',
 'appointment.attendance_confirmed','synthetic private title','synthetic private body','session','f4320000-0000-4000-8000-000000000090','pending','content-fixture:current',clock_timestamp(),clock_timestamp());
set local role service_role;
insert into push_receipts values ('lease',public.service_web_push_reserve());
select is((select receipt->>'notificationId' from push_receipts where name='lease'),'f4320000-0000-4000-8000-000000000046','exact current event reserved');
select ok((select not (receipt ? 'payload') from push_receipts where name='lease'),'reserve carries no content');
select ok((select public.service_web_push_spend((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,'f4320000-0000-4000-8000-000000000047') is null from push_receipts where name='lease'),'wrong notification denied');
insert into push_receipts select 'permit',public.service_web_push_spend((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'notificationId')::uuid) from push_receipts where name='lease';
select is((select receipt->'payload' from push_receipts where name='permit'),
 '{"v":2,"kind":"attendance_confirmed","route":"session","lang":"ru","entity":"f4320000-0000-4000-8000-000000000090"}'::jsonb,'only fixed metadata from spent event');
select ok((select public.service_web_push_spend((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'notificationId')::uuid) is null from push_receipts where name='lease'),'duplicate spend refused');
reset role;
select * from finish();
rollback;
