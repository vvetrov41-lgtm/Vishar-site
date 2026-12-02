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
rollback;
