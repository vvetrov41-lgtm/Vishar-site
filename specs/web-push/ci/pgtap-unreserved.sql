-- Copy into supabase/tests only when UNRESERVED.sql receives its reviewed slot.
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
create temporary table push_receipts(name text primary key, receipt jsonb);
grant all on push_receipts to service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select ok(public.service_web_push_context('f4300000-0000-4000-8000-000000000002','f4300000-0000-4000-8000-000000000021','aal1') is null,'foreign unadmitted actor refused');
select ok(public.service_web_push_context('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000021','aal1') is null,'owner with foreign session refused');
select is(public.service_web_push_context('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000020','aal1')->>'eligible','true','owner exact current context');
insert into push_receipts values ('device',public.service_web_push_register('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','f4300000-0000-4000-8000-000000000020','aal1',repeat('a',64),repeat('x',100),'f4300000-0000-4000-8000-000000000030'));
select is((select receipt->>'sessionId' from push_receipts where name='device'),'f4300000-0000-4000-8000-000000000020','register receipt exact session');
select ok(public.service_web_push_register('f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','f4300000-0000-4000-8000-000000000020','aal1',repeat('b',64),repeat('x',100),'f4300000-0000-4000-8000-000000000030') is null,'one device bound in pilot');
select ok(public.service_web_push_reserve() is null,'no admitted event no claim');
reset role;
insert into public.notifications(id,recipient_profile_id,artist_id,notification_type,title,status,dedupe_key,created_at,scheduled_at)
values ('f4300000-0000-4000-8000-000000000040','f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','system.web_push_test','Synthetic Push','pending','push-fixture:exact',clock_timestamp(),clock_timestamp()),
 ('f4300000-0000-4000-8000-000000000041','f4300000-0000-4000-8000-000000000001','f4300000-0000-4000-8000-000000000010','system.web_push_test','Other synthetic','pending','push-fixture:other',clock_timestamp(),clock_timestamp());
update crm_private.web_push_pilot set test_notification_id='f4300000-0000-4000-8000-000000000040' where profile_id='f4300000-0000-4000-8000-000000000001';
set local role service_role;
insert into push_receipts values ('lease',public.service_web_push_reserve());
select is((select receipt->>'notificationId' from push_receipts where name='lease'),'f4300000-0000-4000-8000-000000000040','only exact admitted event');
select ok(public.service_web_push_reserve() is null,'durable one reservation, other event not admitted');
reset role;
create function pg_temp.spend_push() returns jsonb language sql as $$
 select public.service_web_push_spend((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'notificationId')::uuid) from push_receipts where name='lease'
$$;
grant execute on function pg_temp.spend_push() to service_role;
update public.notifications set scheduled_at=clock_timestamp()+interval '1 hour' where id='f4300000-0000-4000-8000-000000000040';
set local role service_role;
select ok(pg_temp.spend_push() is null,'post-reservation scheduling drift denies spend');
reset role;
update public.notifications set scheduled_at=clock_timestamp() where id='f4300000-0000-4000-8000-000000000040';
set local role service_role;
select is(pg_temp.spend_push()->>'authorized','true','exact live permit');
select ok(pg_temp.spend_push() is null,'no double spend');
insert into push_receipts select 'terminal',public.service_web_push_terminal((receipt->>'leaseId')::uuid,(receipt->>'deviceId')::uuid,(receipt->>'deviceVersion')::uuid,(receipt->>'actorProfileId')::uuid,(receipt->>'artistId')::uuid,(receipt->>'notificationId')::uuid,'endpoint_gone') from push_receipts where name='lease';
select is((select receipt->>'state' from push_receipts where name='terminal'),'endpoint_gone','exact terminal acknowledgment');
reset role;
select ok((select cipher is null and revoked_at is not null from crm_private.web_push_devices where profile_id='f4300000-0000-4000-8000-000000000001'),'410 removes encrypted payload, retains tombstone');
select is((select count(*)::int from crm_private.web_push_attempts where profile_id='f4300000-0000-4000-8000-000000000001'),1,'attempt persists after revocation');
select is((select status::text from public.notifications where id='f4300000-0000-4000-8000-000000000040'),'pending','provider result never marks in-app delivered');
select * from finish();
rollback;
