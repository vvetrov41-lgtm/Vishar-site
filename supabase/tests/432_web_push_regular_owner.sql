-- Ordinary owner mode; normal isolated pgTAP after canonical migration.
-- No production data. Run in normal isolated local Supabase pgTAP, transaction rollback.
begin;
select no_plan();
select is((select count(*)::int from crm_private.web_push_pilot),0,'no seeded owner authority');
select is((select count(*)::int from crm_private.web_push_devices),0,'no seeded subscription');
select is((select count(*)::int from crm_private.web_push_attempts),0,'no seeded attempts');
select ok(c.relrowsecurity,'RLS on '||c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='crm_private' and c.relname in ('web_push_pilot','web_push_devices','web_push_attempts');
select ok(not has_table_privilege(r,t,'SELECT,INSERT,UPDATE,DELETE') and not has_any_column_privilege(r,t,'SELECT,INSERT,UPDATE,REFERENCES'),'no direct privilege: '||r||'/'||t)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['crm_private.web_push_pilot','crm_private.web_push_devices','crm_private.web_push_attempts']) t;
select ok(not has_function_privilege('anon',p.oid,'EXECUTE') and not has_function_privilege('authenticated',p.oid,'EXECUTE') and has_function_privilege('service_role',p.oid,'EXECUTE'),'only backend RPC: '||p.proname)
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'service_web_push_%';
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
select ok(public.service_web_push_context('f4320000-0000-4000-8000-000000000002','f4320000-0000-4000-8000-000000000021','aal1') is null,'foreign unadmitted actor refused');
select ok(public.service_web_push_context('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000021','aal1') is null,'owner with foreign session refused');
select is(public.service_web_push_context('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000020','aal1')->>'eligible','true','owner exact current context with Telegram and email enabled');
insert into push_receipts values ('device',public.service_web_push_register('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','f4320000-0000-4000-8000-000000000020','aal1',repeat('a',64),repeat('x',100),'f4320000-0000-4000-8000-000000000030'));
select is((select receipt->>'sessionId' from push_receipts where name='device'),'f4320000-0000-4000-8000-000000000020','register receipt exact session with Telegram and email enabled');
select ok(public.service_web_push_register('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','f4320000-0000-4000-8000-000000000020','aal1',repeat('b',64),repeat('x',100),'f4320000-0000-4000-8000-000000000030') is null,'one device bound in pilot');
select ok(public.service_web_push_reserve() is null,'no admitted event no claim');
reset role;
select ok(not has_function_privilege('anon','crm_private.web_push_event_admitted(crm_private.web_push_pilot,crm_private.web_push_devices,public.notifications)','EXECUTE')
  and not has_function_privilege('authenticated','crm_private.web_push_event_admitted(crm_private.web_push_pilot,crm_private.web_push_devices,public.notifications)','EXECUTE')
  and not has_function_privilege('service_role','crm_private.web_push_event_admitted(crm_private.web_push_pilot,crm_private.web_push_devices,public.notifications)','EXECUTE'),'ordinary predicate is private');
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,status,dedupe_key,created_at,scheduled_at)
values ('f4320000-0000-4000-8000-000000000040','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','appointment.client_response','Pre-admission fixture','pending','regular-fixture:old',clock_timestamp(),clock_timestamp());
set local role service_role;
select ok(public.service_web_push_reserve() is null,'ordinary event cannot be claimed while test-only');
reset role;
select throws_ok($$update crm_private.web_push_pilot set test_only=false where profile_id='f4320000-0000-4000-8000-000000000001'$$,'23514',null,'ordinary admission requires explicit device/version/time');
-- Simulate the later protected, explicit owner admission (never in production seeds).
update crm_private.web_push_pilot p
set test_only=false,test_notification_id=null,regular_device_id=d.id,regular_device_version=d.version,regular_since=clock_timestamp()
from crm_private.web_push_devices d
where p.profile_id='f4320000-0000-4000-8000-000000000001' and d.profile_id=p.profile_id and d.revoked_at is null;
select throws_ok($$insert into crm_private.web_push_pilot(profile_id,artist_id,enabled,starts_at,until_at,key_version,max_day,test_only,regular_device_id,regular_device_version,regular_since)
values('f4320000-0000-4000-8000-000000000002','f4320000-0000-4000-8000-000000000010',true,clock_timestamp()-interval '1 second',clock_timestamp()+interval '1 hour','f4320000-0000-4000-8000-000000000030',1,false,gen_random_uuid(),gen_random_uuid(),clock_timestamp())$$,'23505',null,'second simultaneous ordinary owner refused');
-- A deliberately fabricated second device under the same actor cannot be
-- admitted by the real register RPC and is purged if already present.
insert into crm_private.web_push_devices(id,profile_id,artist_id,session_id,assurance,endpoint_sha,cipher,key_version)
values ('f4320000-0000-4000-8000-000000000060','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','f4320000-0000-4000-8000-000000000020','aal1',repeat('e',64),repeat('x',100),'f4320000-0000-4000-8000-000000000030');
set local role service_role;
select is(public.service_web_push_purge(),1,'unadmitted device ciphertext purged; admitted device preserved');
select ok(public.service_web_push_register('f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','f4320000-0000-4000-8000-000000000020','aal1',repeat('c',64),repeat('x',100),'f4320000-0000-4000-8000-000000000030') is null,'ordinary mode cannot register another device');
reset role;
select ok((select revoked_at is null and cipher is not null from crm_private.web_push_devices where id=(select (receipt->>'deviceId')::uuid from push_receipts where name='device')),'exact enrolled device remains active');
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,status,dedupe_key,created_at,scheduled_at)
values
 ('f4320000-0000-4000-8000-000000000041','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000011','appointment.client_response','Other artist fixture','pending','regular-fixture:wrong-artist',clock_timestamp(),clock_timestamp()),
 ('f4320000-0000-4000-8000-000000000042','f4320000-0000-4000-8000-000000000002','f4320000-0000-4000-8000-000000000010','appointment.client_response','Other recipient fixture','pending','regular-fixture:wrong-recipient',clock_timestamp(),clock_timestamp()),
 ('f4320000-0000-4000-8000-000000000043','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','system.web_push_test','Synthetic fixture','pending','regular-fixture:test',clock_timestamp(),clock_timestamp()),
 ('f4320000-0000-4000-8000-000000000044','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','client_ai.next_action','Stale recommendation fixture','pending','regular-fixture:stale',clock_timestamp(),clock_timestamp()),
 ('f4320000-0000-4000-8000-000000000045','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','appointment.client_response','Dismissed fixture','dismissed','regular-fixture:dismissed',clock_timestamp(),clock_timestamp());
set local role service_role;
select ok(public.service_web_push_reserve() is null,'backlog, wrong artist/recipient, synthetic, stale source and dismissed events all refused');
reset role;
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,status,dedupe_key,created_at,scheduled_at)
values ('f4320000-0000-4000-8000-000000000046','f4320000-0000-4000-8000-000000000001','f4320000-0000-4000-8000-000000000010','appointment.client_response','Current owner fixture','pending','regular-fixture:current',clock_timestamp(),clock_timestamp());
insert into public.notification_preferences(profile_id,channel,is_enabled)
values('f4320000-0000-4000-8000-000000000001','in_app',false);
set local role service_role;
select ok(public.service_web_push_reserve() is null,'explicit disabled in-app preference is not converted into push');
reset role;
delete from public.notification_preferences where profile_id='f4320000-0000-4000-8000-000000000001' and channel='in_app';
update crm_private.web_push_pilot set regular_device_version=gen_random_uuid() where profile_id='f4320000-0000-4000-8000-000000000001';
set local role service_role;
select ok(public.service_web_push_reserve() is null,'device version mismatch denies reservation');
reset role;
update crm_private.web_push_pilot p set regular_device_version=d.version from crm_private.web_push_devices d where p.profile_id='f4320000-0000-4000-8000-000000000001' and d.id=p.regular_device_id;
set local role service_role;
insert into push_receipts values ('lease',public.service_web_push_reserve());
select is((select receipt->>'notificationId' from push_receipts where name='lease'),'f4320000-0000-4000-8000-000000000046','only current owner event reserved with Telegram/email still enabled');
select ok(public.service_web_push_reserve() is null,'durable one reservation / daily budget; no second claim');
reset role;
create function pg_temp.spend_regular() returns jsonb language sql as $$
 select public.service_web_push_spend((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'notificationId')::uuid) from push_receipts where name='lease'
$$;
grant execute on function pg_temp.spend_regular() to service_role;
insert into public.notification_preferences(profile_id,channel,is_enabled) values('f4320000-0000-4000-8000-000000000001','in_app',false);
set local role service_role;
select ok(pg_temp.spend_regular() is null,'disabled preference after reservation denies actual spend');
reset role;
delete from public.notification_preferences where profile_id='f4320000-0000-4000-8000-000000000001' and channel='in_app';
update crm_private.web_push_pilot set regular_device_version=gen_random_uuid() where profile_id='f4320000-0000-4000-8000-000000000001';
set local role service_role;
select ok(pg_temp.spend_regular() is null,'device binding drift after reservation denies spend');
reset role;
update crm_private.web_push_pilot p set regular_device_version=d.version from crm_private.web_push_devices d where p.profile_id='f4320000-0000-4000-8000-000000000001' and d.id=p.regular_device_id;
set local role service_role;
select is(pg_temp.spend_regular()->>'authorized','true','current exact ordinary permit');
select ok(pg_temp.spend_regular() is null,'no duplicate ordinary spend');
insert into push_receipts select 'revoke',public.service_web_push_revoke((receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'sessionId')::uuid,'aal1',(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,receipt->>'endpointSha256') from push_receipts where name='device';
select is((select receipt->>'revoked' from push_receipts where name='revoke'),'true','existing control revokes ordinary delivery');
select ok(public.service_web_push_reserve() is null,'revoked device no further reservation');
reset role;
select is((select count(*)::int from public.notification_preferences where profile_id='f4320000-0000-4000-8000-000000000001' and channel in ('telegram','email') and is_enabled),2,'existing other channels unchanged');
select * from finish();
rollback;
