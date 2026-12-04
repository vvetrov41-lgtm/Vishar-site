\set ON_ERROR_STOP on
-- Disposable database only. Install candidate in same transaction, roll back.
begin;
\ir ad-spend-report-candidate.sql
do $$
begin
 if has_function_privilege('anon','public.get_marketing_ad_spend_report(uuid,date,date,text)','EXECUTE')
 or has_function_privilege('service_role','public.get_marketing_ad_spend_report(uuid,date,date,text)','EXECUTE')
 or not has_function_privilege('authenticated','public.get_marketing_ad_spend_report(uuid,date,date,text)','EXECUTE') then
  raise exception 'ad report ACL regression';
 end if;
end $$;
insert into crm_private.meta_ad_account_identity(artist_id,ad_account_id,timezone_name,verified_at)
values ('a1111111-1111-4111-8111-111111111111','2128002004809955','Africa/Cairo',now()),
 ('a2222222-2222-4222-8222-222222222222','899170029105750','Europe/London',now())
on conflict (artist_id) do update set ad_account_id=excluded.ad_account_id,timezone_name=excluded.timezone_name,verified_at=excluded.verified_at;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values
 ('11111111-aaaa-4111-8111-111111111111','ad-report-owner@example.test'),
 ('22222222-aaaa-4222-8222-222222222222','ad-report-manager@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('11111111-aaaa-4111-8111-111111111111','ad-report-owner@example.test','Ad report owner','owner',true),
 ('22222222-aaaa-4222-8222-222222222222','ad-report-manager@example.test','Ad report manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
values('22222222-aaaa-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111','manager',false,false,true,true,true);
set local role service_role;
do $$
declare
 a record; d date; t timestamptz:=date_trunc('milliseconds',statement_timestamp())-interval '1 minute';
 r jsonb;
begin
 for a in select * from (values ('act_2128002004809955','Africa/Cairo',false),('act_899170029105750','Europe/London',true)) x(account_id,zone,other_account) loop
  d:=(t at time zone a.zone)::date;
  r:=case when a.other_account then jsonb_build_array(jsonb_build_object('date',d-1,'campaign_id','3001','adset_id','2001','ad_id','1001','spend_minor',999))
   else jsonb_build_array(
    jsonb_build_object('date',d-1,'campaign_id','3001','adset_id','2001','ad_id','1001','spend_minor',614),
    jsonb_build_object('date',d-1,'campaign_id','3001','adset_id','2001','ad_id','1002','spend_minor',5501),
    jsonb_build_object('date',d-2,'campaign_id','3001','adset_id','2001','ad_id','1001','spend_minor',100))
   end;
  if public.service_store_marketing_spend_snapshot(jsonb_build_object('version',1,'account_id',a.account_id,'currency','GBP','timezone',a.zone,
    'date_basis','meta_account_local','since',d-2,'until',d,'complete',true,'extracted_at',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'partial_today',true,'rows',r))<>'applied' then raise exception 'fixture store'; end if;
 end loop;
end $$;
reset role;
create temporary table ad_test_dates as select max(day) as today from crm_private.marketing_spend_days where ad_account_id='2128002004809955';
grant select on ad_test_dates to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-aaaa-4111-8111-111111111111","role":"authenticated"}',true);
do $$
declare a uuid:='a1111111-1111-4111-8111-111111111111'; d date; r jsonb;
begin
 select today into d from ad_test_dates;
 r:=public.get_marketing_ad_spend_report(a,d-2,d-1,null)->'accounts'->0;
 if r->>'status' is distinct from 'complete' or (r->>'spend_minor')::numeric is distinct from 6215
  or jsonb_array_length(r->'ads')<>2 or r->'ads'->0->>'ad_id' is distinct from '1002'
  or (r->'ads'->1->>'spend_minor')::numeric is distinct from 714
  or r ? 'cohort' or r ? 'campaigns' then raise exception 'wrong breakdown: %',r; end if;
 r:=public.get_marketing_ad_spend_report(a,d-1,d-1,'3001')->'accounts'->0;
 if (r->>'spend_minor')::numeric is distinct from 6115 then raise exception 'campaign filter'; end if;
 r:=public.get_marketing_ad_spend_report(a,d-1,d-1,'9999')->'accounts'->0;
 if (r->>'spend_minor')::numeric is distinct from 0 or r->'ads' is distinct from '[]'::jsonb then raise exception 'zero result'; end if;
 r:=public.get_marketing_ad_spend_report(a,d-3,d-1,null)->'accounts'->0;
 if r->>'status' is distinct from 'incomplete' or r->'spend_minor' is distinct from 'null'::jsonb or r->'ads' is distinct from '[]'::jsonb then raise exception 'incomplete result'; end if;
 r:=public.get_marketing_ad_spend_report(a,d,d,null)->'accounts'->0;
 if r->>'status' is distinct from 'partial_today' or (r->>'spend_minor')::numeric is distinct from 0 then raise exception 'partial result'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"22222222-aaaa-4222-8222-222222222222","role":"authenticated"}',true);
do $$
begin
 if public.get_marketing_ad_spend_report()->'accounts' is distinct from '[]'::jsonb then raise exception 'finance restriction bypass'; end if;
 begin
  perform public.get_marketing_ad_spend_report('a2222222-2222-4222-8222-222222222222',null,null,null);
  raise exception 'cross artist restriction bypass';
 exception when sqlstate '42501' then null; end;
end $$;
reset role;
rollback;
