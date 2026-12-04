\set ON_ERROR_STOP on
-- Canonical migration must already be installed on the disposable CI database.
-- All fixtures roll back.
begin;
do $$
begin
  if has_table_privilege('anon','crm_private.marketing_spend_days','SELECT')
    or has_table_privilege('authenticated','crm_private.marketing_spend_days','SELECT')
    or has_table_privilege('service_role','crm_private.marketing_spend_days','INSERT')
    or has_function_privilege('anon','public.service_store_marketing_spend_snapshot(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.service_store_marketing_spend_snapshot(jsonb)','EXECUTE')
    or has_function_privilege('authenticated','crm_private.store_marketing_spend_snapshot(jsonb)','EXECUTE')
    or not has_function_privilege('service_role','public.service_store_marketing_spend_snapshot(jsonb)','EXECUTE')
    or has_function_privilege('anon','public.service_marketing_spend_identity(text)','EXECUTE')
    or has_function_privilege('authenticated','public.service_marketing_spend_identity(text)','EXECUTE')
    or not has_function_privilege('service_role','public.service_marketing_spend_identity(text)','EXECUTE') then
    raise exception 'spend ACL regression';
  end if;
end $$;
-- Ensure both account mappings in this disposable fixture, regardless of seed.
insert into crm_private.meta_ad_account_identity(artist_id,ad_account_id,timezone_name,verified_at)
values ('a1111111-1111-4111-8111-111111111111','2128002004809955','Africa/Cairo',now()),
       ('a2222222-2222-4222-8222-222222222222','899170029105750','Europe/London',now())
on conflict (artist_id) do update set ad_account_id=excluded.ad_account_id,
  timezone_name=excluded.timezone_name,verified_at=excluded.verified_at;
set local role service_role;
do $$
declare
  z text := 'Africa/Cairo';
  a text := 'act_2128002004809955';
  t timestamptz := date_trunc('milliseconds',statement_timestamp())-interval '2 minutes';
  d date := (t at time zone z)::date;
  s jsonb;
  n jsonb;
  r jsonb;
  bad jsonb;
begin
  if ((t+interval '1 minute') at time zone z)::date<>d then t:=t-interval '1 minute'; end if;
  d:=(t at time zone z)::date;
  if public.service_marketing_spend_identity(a) is distinct from jsonb_build_object('account_id',a,'currency','GBP','timezone',z)
     or public.service_marketing_spend_identity('act_899170029105750') is distinct from jsonb_build_object('account_id','act_899170029105750','currency','GBP','timezone','Europe/London')
     or public.service_marketing_spend_identity('act_999999999999999') is not null
     or public.service_marketing_spend_identity('invalid') is not null then raise exception 'account identity lookup'; end if;
  r:=jsonb_build_object('date',d-1,'campaign_id','3001','adset_id','2001','ad_id','1001','spend_minor',1276);
  s:=jsonb_build_object('version',1,'account_id',a,'currency','GBP','timezone',z,
    'date_basis','meta_account_local','since',d-1,'until',d,'complete',true,
    'extracted_at',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'partial_today',true,'rows',jsonb_build_array(r));
  if public.service_store_marketing_spend_snapshot(s)<>'applied' then raise exception 'first store'; end if;
  if public.service_store_marketing_spend_snapshot(s)<>'duplicate' then raise exception 'replay'; end if;
  if public.service_store_marketing_spend_snapshot(jsonb_set(s,'{rows,0,spend_minor}','1310'))<>'stale' then
    raise exception 'same-time conflict';
  end if;
  n:=jsonb_set(jsonb_set(s,'{rows,0,spend_minor}','1310'),'{extracted_at}',
    to_jsonb(to_char((t+interval '1 minute') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  if public.service_store_marketing_spend_snapshot(n)<>'applied' then raise exception 'correction'; end if;
  if public.service_store_marketing_spend_snapshot(s)<>'stale' then raise exception 'old snapshot'; end if;
  -- A wider older snapshot must not fill an uncovered date or replace newer days.
  if public.service_store_marketing_spend_snapshot(jsonb_set(s,'{since}',to_jsonb(d-2)))<>'stale' then
    raise exception 'partial stale application';
  end if;
  for bad in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_set(n,'{rows}',jsonb_build_array(r,r)),
    jsonb_set(n,'{timezone}','"Europe/London"'),
    jsonb_set(n,'{account_id}','"act_999999999999999"'),
    jsonb_set(n,'{complete}','false'),
    jsonb_set(n,'{rows,0,spend_minor}','-1'),
    jsonb_set(n,'{rows,0,ad_id}','1001'),
    jsonb_set(n,'{rows,0,creative_id}','"4001"'),
    jsonb_set(n,'{partial_today}','false')
  )) loop
    begin
      perform public.service_store_marketing_spend_snapshot(bad);
      raise exception 'invalid snapshot accepted';
    exception when sqlstate '22023' then null;
    end;
  end loop;
  -- V2 is accepted only with explicitly named (or null) metadata. V1 above
  -- remains supported for rolling deployments. Names never change amounts.
  n:=jsonb_set(jsonb_set(jsonb_set(n,'{version}','2'),'{rows,0,campaign_name}',to_jsonb('Cover-up test campaign'::text)),'{extracted_at}',
    to_jsonb(to_char((t+interval '1 minute 1 millisecond') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  if public.service_store_marketing_spend_snapshot(n)<>'applied' then raise exception 'v2 names'; end if;
  if public.service_store_marketing_spend_snapshot(n)<>'duplicate' then raise exception 'v2 replay'; end if;
  for bad in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_set(n,'{version}','3'),
    n #- '{rows,0,campaign_name}',
    jsonb_set(n,'{rows,0,campaign_name}','123'),
    jsonb_set(n,'{rows,0,campaign_name}',to_jsonb(repeat('x',201))),
    jsonb_set(n,'{rows,0,campaign_name}',to_jsonb('   '::text))
  )) loop
    begin
      perform public.service_store_marketing_spend_snapshot(bad);
      raise exception 'invalid named snapshot accepted';
    exception when sqlstate '22023' then null;
    end;
  end loop;
  -- Independently mapped account uses its own timezone and current-day coverage.
  bad:=jsonb_build_object('version',1,'account_id','act_899170029105750','currency','GBP','timezone','Europe/London',
    'date_basis','meta_account_local','since',(t at time zone 'Europe/London')::date,
    'until',(t at time zone 'Europe/London')::date,'complete',true,
    'extracted_at',to_char(t at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'partial_today',true,'rows','[]'::jsonb);
  if public.service_store_marketing_spend_snapshot(bad)<>'applied' then raise exception 'independent account'; end if;
end $$;
reset role;
do $$
declare
  v_count int; v_sum bigint; v_empty int;
begin
  select count(*),sum(spend_minor),count(*) filter(where rows='[]'::jsonb and spend_minor=0 and partial)
    into v_count,v_sum,v_empty from crm_private.marketing_spend_days
    where ad_account_id='2128002004809955' and artist_id='a1111111-1111-4111-8111-111111111111';
  if v_count<>2 or v_sum<>1310 or v_empty<>1 then
    raise exception 'wrong cache totals, empty day or stale range';
  end if;
  if (select count(*) from crm_private.marketing_spend_days where ad_account_id='899170029105750'
      and artist_id='a2222222-2222-4222-8222-222222222222' and spend_minor=0)<>1 then
    raise exception 'wrong account mapping';
  end if;
end $$;
-- Authenticated report reads only the scope the caller can view, and never
-- conflates uncovered dates with zero spend or invents a cost per booking.
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values
 ('11111111-aaaa-4111-8111-111111111111','spend-owner@example.test'),
 ('22222222-aaaa-4222-8222-222222222222','spend-manager@example.test'),
 ('33333333-aaaa-4333-8333-333333333333','spend-nonstaff@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('11111111-aaaa-4111-8111-111111111111','spend-owner@example.test','Spend owner','owner',true),
 ('22222222-aaaa-4222-8222-222222222222','spend-manager@example.test','Spend manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
values('22222222-aaaa-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111','manager',false,false,true,true,true);
-- Disposable OAuth clients exercise the real GPT and finance ceilings.
insert into crm_private.gpt_action_clients
  (id,artist_id,integration_key,display_name,oauth_client_id,is_active,can_read_enquiries,can_manage_finance)
values
  ('11111111-bbbb-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111',
    'spend-test-finance','Spend test finance','spend-test-finance',true,true,true),
  ('22222222-bbbb-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111',
    'spend-test-read','Spend test read','spend-test-read',true,true,false);
create temporary table spend_test_dates as
  select min(day) as closed_day,max(day) as partial_day from crm_private.marketing_spend_days
  where ad_account_id='2128002004809955';
grant select on spend_test_dates to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"11111111-aaaa-4111-8111-111111111111","role":"authenticated"}',true);
do $$
declare
  a uuid := 'a1111111-1111-4111-8111-111111111111';
  d date;
  p date;
  r jsonb;
begin
  select closed_day,partial_day into d,p from spend_test_dates;
  r := public.get_marketing_spend_report(a,d,d,'3001')->'accounts'->0;
  if r->>'status' is distinct from 'complete'
     or (r->>'spend_minor')::numeric is distinct from 1310
     or r->'campaigns'->0->>'campaign_name' is distinct from 'Cover-up test campaign'
     or r->>'timezone' is distinct from 'Africa/Cairo'
     or r->'cohort'->'cost_per_guide_linked_booking_gbp' is distinct from 'null'::jsonb
     or (r->'cohort'->>'confirmed_receipts_gbp')::numeric is distinct from 0
     or (r->'cohort'->>'guide_linked_receipts_to_spend')::numeric is distinct from 0 then
    raise exception 'complete campaign projection: %',r;
  end if;
  r := public.get_marketing_spend_report(a,d,d,'9999')->'accounts'->0;
  if (r->>'spend_minor')::numeric is distinct from 0 or r->'cohort' is distinct from 'null'::jsonb then
    raise exception 'zero denominator';
  end if;
  r := public.get_marketing_spend_report(a,d-1,d,'3001')->'accounts'->0;
  if r->>'status' is distinct from 'incomplete' or r->'spend_minor' is distinct from 'null'::jsonb
     or r->'cohort' is distinct from 'null'::jsonb then raise exception 'incomplete coverage'; end if;
  r := public.get_marketing_spend_report(a,d-2,d-2,null)->'accounts'->0;
  if r->>'status' is distinct from 'unavailable' or r->'spend_minor' is distinct from 'null'::jsonb then
    raise exception 'missing coverage'; end if;
  r := public.get_marketing_spend_report(a,p,p,null)->'accounts'->0;
  if r->>'status' is distinct from 'partial_today' or (r->>'spend_minor')::numeric is distinct from 0
     or r->'cohort' is distinct from 'null'::jsonb then raise exception 'partial day'; end if;
end $$;
-- Exercise actual OAuth context and selected artist, not a mocked permission.
select set_config('request.jwt.claims','{"sub":"11111111-aaaa-4111-8111-111111111111","role":"authenticated","client_id":"spend-test-finance"}',true);
do $$
declare
  d date;
  p date;
  s timestamptz;
  e timestamptz;
  r jsonb;
begin
  select closed_day,partial_day into d,p from spend_test_dates;
  s:=d::timestamp at time zone 'Africa/Cairo';
  e:=(d+1)::timestamp at time zone 'Africa/Cairo';
  r:=public.gpt_get_marketing_hub('attribution',s,e,null,'fb','3001');
  if r->>'spend_status' is distinct from 'complete'
    or (r->'spend'->>'spend_minor')::numeric is distinct from 1310
    or r->'spend'->>'scope' is distinct from 'whole_campaign'
    or r->'spend'->>'account_id' is distinct from 'act_2128002004809955'
    or r->'spend' ? 'cohort' then raise exception 'MCP spend projection: %',r; end if;
  r:=public.gpt_get_marketing_hub('attribution',s+interval '1 hour',e);
  if r->>'spend_status' is distinct from 'account_local_dates_required'
    or r->'spend' is distinct from 'null'::jsonb then raise exception 'unaligned dates'; end if;
  r:=public.gpt_get_marketing_hub('attribution',s,e,null,'email','3001');
  if r->>'spend_status' is distinct from 'unsupported_spend_scope'
    or r->'spend' is distinct from 'null'::jsonb then raise exception 'non-Meta source'; end if;
  r:=public.gpt_get_marketing_hub('attribution',s,e,'11111111-cccc-4111-8111-111111111111',null,'3001');
  if r->>'spend_status' is distinct from 'unsupported_spend_scope'
    or r->'spend' is distinct from 'null'::jsonb then raise exception 'guide allocation'; end if;
  r:=public.gpt_get_marketing_hub('attribution',s-interval '1 day',e);
  if r->>'spend_status' is distinct from 'incomplete'
    or r->'spend'->'spend_minor' is distinct from 'null'::jsonb then raise exception 'coverage'; end if;
  r:=public.gpt_get_marketing_hub('attribution',p::timestamp at time zone 'Africa/Cairo',(p+1)::timestamp at time zone 'Africa/Cairo');
  if r->>'spend_status' is distinct from 'partial_today'
    or (r->'spend'->>'spend_minor')::numeric is distinct from 0 then raise exception 'partial zero'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"11111111-aaaa-4111-8111-111111111111","role":"authenticated","client_id":"spend-test-read"}',true);
do $$
declare r jsonb;
begin
  r:=public.gpt_get_marketing_hub('attribution');
  if r->>'spend_status' is distinct from 'finance_unavailable'
    or r->'spend' is distinct from 'null'::jsonb then raise exception 'GPT finance ceiling bypass'; end if;
end $$;
select set_config('request.jwt.claims','{"sub":"22222222-aaaa-4222-8222-222222222222","role":"authenticated"}',true);
do $$
begin
  if public.get_marketing_spend_report(null,null,null,null)->'accounts' is distinct from '[]'::jsonb then
    raise exception 'finance restricted scope returned spend';
  end if;
  begin
    perform public.get_marketing_spend_report('a1111111-1111-4111-8111-111111111111',null,null,null);
    raise exception 'finance restriction bypass';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.get_marketing_spend_report('a2222222-2222-4222-8222-222222222222',null,null,null);
    raise exception 'cross artist restriction bypass';
  exception when sqlstate '42501' then null;
  end;
end $$;
select set_config('request.jwt.claims','{"sub":"33333333-aaaa-4333-8333-333333333333","role":"authenticated"}',true);
do $$
begin
  if public.get_marketing_spend_report(null,null,null,null)->'accounts' is distinct from '[]'::jsonb then
    raise exception 'nonstaff scope returned spend';
  end if;
end $$;
reset role;
rollback;

-- Run the isolated candidate in a new rollback-only transaction.
\ir ad-spend-report-candidate-test.sql
