-- Disposable pgTAP fixtures only. Never run against live data.
begin;
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values
 ('f1461000-0000-4000-8000-000000000001','incident-a@example.test'),
 ('f1461000-0000-4000-8000-000000000002','incident-b@example.test');
insert into public.profiles(id,email,role,is_active) values
 ('f1461000-0000-4000-8000-000000000001','incident-a@example.test','booking_manager',true),
 ('f1461000-0000-4000-8000-000000000002','incident-b@example.test','booking_manager',true);
insert into public.artists(id,slug,display_name,is_active) values
 ('f1462000-0000-4000-8000-000000000001','incident-a','Fixture A',true),
 ('f1462000-0000-4000-8000-000000000002','incident-b','Fixture B',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active) values
 ('f1461000-0000-4000-8000-000000000001','f1462000-0000-4000-8000-000000000001','artist',true,false,true,false,true),
 ('f1461000-0000-4000-8000-000000000002','f1462000-0000-4000-8000-000000000002','artist',true,false,true,false,true);
delete from crm_private.meta_ad_account_identity where ad_account_id in ('2128002004809955','899170029105750');
insert into crm_private.meta_ad_account_identity(artist_id,ad_account_id,timezone_name,verified_at) values
 ('f1462000-0000-4000-8000-000000000001','2128002004809955','Africa/Cairo',now()-interval '6 hours'),
 ('f1462000-0000-4000-8000-000000000002','899170029105750','Europe/London',now()-interval '1 hour');
insert into crm_private.marketing_spend_days(artist_id,ad_account_id,day,currency,timezone_name,extracted_at,partial,rows,spend_minor) values
 ('f1462000-0000-4000-8000-000000000001','2128002004809955',current_date-1,'GBP','Africa/Cairo',now()-interval '5 hours',false,'[]',0),
 ('f1462000-0000-4000-8000-000000000002','899170029105750',current_date-1,'GBP','Africa/Cairo',now()-interval '5 hours',false,'[]',0);
set local role service_role;
select is(public.service_notify_marketing_spend_outage('act_899170029105750'),0,'bootstrap grace even with incompatible old cache');
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),1,'one stale account notification');
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),0,'same episode does not repeat');
select throws_ok($$select public.service_notify_marketing_spend_outage('act_1')$$,'22023',null,'unknown account denied');
reset role;
select is((select count(*)::integer from public.notifications where dedupe_key like 'marketing_spend:%' and recipient_profile_id='f1461000-0000-4000-8000-000000000001' and artist_id='f1462000-0000-4000-8000-000000000001'),1,'recipient belongs to failed account only');
select is((select count(*)::integer from public.notifications where dedupe_key like 'marketing_spend:%' and recipient_profile_id='f1461000-0000-4000-8000-000000000002'),0,'other artist not notified');
update crm_private.marketing_spend_days set extracted_at=now() where artist_id='f1462000-0000-4000-8000-000000000001';
set local role service_role;
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),0,'fresh zero spend proves recovery');
reset role;
-- Simulate a later independently successful refresh followed by a new outage.
update crm_private.marketing_spend_days set extracted_at=now()-interval '4 hours' where artist_id='f1462000-0000-4000-8000-000000000001';
set local role service_role;
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),1,'new extraction epoch permits one new incident');
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),0,'new incident also deduplicated');
reset role;
update crm_private.meta_ad_account_identity set verified_at=now() where ad_account_id='2128002004809955';
set local role service_role;
select is(public.service_notify_marketing_spend_outage('act_2128002004809955'),0,'reverification starts new grace period');
reset role;
delete from crm_private.meta_ad_account_identity where ad_account_id='899170029105750';
set local role service_role;
select is(public.service_notify_marketing_spend_outage('act_899170029105750'),0,'removed registry identity cannot notify');
reset role;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1461000-0000-4000-8000-000000000001"}',true);
set local role authenticated;
select throws_ok($$select public.service_notify_marketing_spend_outage('act_2128002004809955')$$,'42501',null,'authenticated actor cannot invoke backend incident RPC');
reset role;
select * from finish();
rollback;
