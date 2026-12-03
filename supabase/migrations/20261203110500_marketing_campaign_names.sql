-- Backward-compatible named spend snapshots; provider labels are observations, not historical identity.
create or replace function crm_private.store_marketing_spend_snapshot(p_snapshot jsonb)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_account text;
  v_artist uuid;
  v_zone text;
  v_from date;
  v_until date;
  v_extracted timestamptz;
  v_today date;
  v_day date;
  v_rows jsonb;
  v_total bigint;
  v_prior crm_private.marketing_spend_days%rowtype;
  v_changed boolean := false;
  r jsonb;
begin
  if current_setting('role', true) is distinct from 'service_role'
     and session_user <> 'service_role' then
    raise exception 'service only' using errcode = '42501';
  end if;
  if jsonb_typeof(p_snapshot) is distinct from 'object'
     or not (p_snapshot ?& array['version','account_id','currency','timezone','date_basis','since','until','complete','extracted_at','partial_today','rows'])
     or (select count(*) from jsonb_object_keys(p_snapshot)) <> 11
     or coalesce(p_snapshot->'version','null'::jsonb) not in ('1'::jsonb,'2'::jsonb)
     or p_snapshot->'complete' is distinct from 'true'::jsonb
     or p_snapshot->>'currency' is distinct from 'GBP'
     or p_snapshot->>'date_basis' is distinct from 'meta_account_local'
     or coalesce(p_snapshot->>'account_id','') !~ '^act_[1-9][0-9]{1,24}$'
     or coalesce(p_snapshot->>'since','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p_snapshot->>'until','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(p_snapshot->>'extracted_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
     or jsonb_typeof(p_snapshot->'rows') is distinct from 'array'
     or jsonb_array_length(p_snapshot->'rows') > 5000 then
    raise exception 'invalid spend snapshot' using errcode = '22023';
  end if;
  v_account := substr(p_snapshot->>'account_id',5);
  v_from := (p_snapshot->>'since')::date;
  v_until := (p_snapshot->>'until')::date;
  v_extracted := (p_snapshot->>'extracted_at')::timestamptz;
  if v_until < v_from or v_until-v_from > 30
     or v_extracted < statement_timestamp()-interval '15 minutes'
     or v_extracted > statement_timestamp()+interval '1 minute' then
    raise exception 'invalid spend interval' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('marketing_spend:'||v_account,0));
  select artist_id, timezone_name into v_artist,v_zone
    from crm_private.meta_ad_account_identity
    where ad_account_id = v_account for share;
  if not found or v_zone is distinct from p_snapshot->>'timezone' then
    raise exception 'unverified spend account' using errcode = '22023';
  end if;
  v_today := (v_extracted at time zone v_zone)::date;
  if v_until > v_today or p_snapshot->'partial_today' is distinct from to_jsonb(v_until=v_today) then
    raise exception 'invalid spend day boundary' using errcode = '22023';
  end if;
  for r in select value from jsonb_array_elements(p_snapshot->'rows') loop
    if jsonb_typeof(r) is distinct from 'object'
       or not (r ?& array['date','campaign_id','adset_id','ad_id','spend_minor'])
       or (select count(*) from jsonb_object_keys(r)) <> (case when p_snapshot->'version'='2'::jsonb then 6 else 5 end)
       or (p_snapshot->'version'='2'::jsonb and (
         not (r ? 'campaign_name') or (r->'campaign_name' is distinct from 'null'::jsonb and (
           jsonb_typeof(r->'campaign_name') is distinct from 'string'
           or char_length(r->>'campaign_name') not between 1 and 200
           or btrim(r->>'campaign_name')=''
           or r->>'campaign_name' ~ '[[:cntrl:]]'
         ))
       ))
       or coalesce(r->>'date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or (r->>'date')::date not between v_from and v_until
       or jsonb_typeof(r->'campaign_id') is distinct from 'string'
       or jsonb_typeof(r->'adset_id') is distinct from 'string'
       or jsonb_typeof(r->'ad_id') is distinct from 'string'
       or coalesce(r->>'campaign_id','') !~ '^[1-9][0-9]{1,24}$'
       or coalesce(r->>'adset_id','') !~ '^[1-9][0-9]{1,24}$'
       or coalesce(r->>'ad_id','') !~ '^[1-9][0-9]{1,24}$'
       or jsonb_typeof(r->'spend_minor') is distinct from 'number'
       or coalesce(r->>'spend_minor','') !~ '^[0-9]{1,14}$' then
      raise exception 'invalid spend row' using errcode = '22023';
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(p_snapshot->'rows') x
      group by x->>'date',x->>'ad_id' having count(*)>1)
     or exists(select 1 from jsonb_array_elements(p_snapshot->'rows') x
      group by x->>'ad_id' having count(distinct (x->>'campaign_id',x->>'adset_id'))>1)
     or (select coalesce(sum((x->>'spend_minor')::numeric),0) from jsonb_array_elements(p_snapshot->'rows') x)>9007199254740991 then
    raise exception 'invalid spend rows' using errcode = '22023';
  end if;

  -- First pass checks every date, including dates where Meta returned no rows.
  -- Equal extraction timestamp with different contents is a conflict, not a retry.
  for v_day in select v_from+i from generate_series(0,v_until-v_from) i loop
    select coalesce(jsonb_agg(x order by x->>'ad_id'),'[]'::jsonb),
           coalesce(sum((x->>'spend_minor')::bigint),0)::bigint
      into v_rows,v_total from jsonb_array_elements(p_snapshot->'rows') x
      where (x->>'date')::date=v_day;
    select * into v_prior from crm_private.marketing_spend_days
      where artist_id=v_artist and ad_account_id=v_account and day=v_day;
    if found then
      if v_prior.extracted_at>v_extracted then return 'stale'; end if;
      if v_prior.extracted_at=v_extracted then
        if v_prior.rows is distinct from v_rows or v_prior.spend_minor<>v_total
          or v_prior.timezone_name<>v_zone or v_prior.partial<>(v_day=v_today) then
          return 'stale';
        end if;
      else v_changed:=true;
      end if;
    else v_changed:=true;
    end if;
  end loop;
  if not v_changed then return 'duplicate'; end if;
  for v_day in select v_from+i from generate_series(0,v_until-v_from) i loop
    select coalesce(jsonb_agg(x order by x->>'ad_id'),'[]'::jsonb),
           coalesce(sum((x->>'spend_minor')::bigint),0)::bigint
      into v_rows,v_total from jsonb_array_elements(p_snapshot->'rows') x
      where (x->>'date')::date=v_day;
    insert into crm_private.marketing_spend_days
      (artist_id,ad_account_id,day,currency,timezone_name,extracted_at,partial,rows,spend_minor)
    values(v_artist,v_account,v_day,'GBP',v_zone,v_extracted,v_day=v_today,v_rows,v_total)
    on conflict (artist_id,ad_account_id,day) do update set
      currency=excluded.currency,timezone_name=excluded.timezone_name,
      extracted_at=excluded.extracted_at,partial=excluded.partial,
      rows=excluded.rows,spend_minor=excluded.spend_minor
    where marketing_spend_days.extracted_at<excluded.extracted_at;
  end loop;
  return 'applied';
end;
$$;
revoke all on function crm_private.store_marketing_spend_snapshot(jsonb) from public, anon, authenticated;
grant execute on function crm_private.store_marketing_spend_snapshot(jsonb) to service_role;

-- Account-local spend read; no guide/campaign spend allocation is inferred.
-- Only the authenticated artist finance scope can read monetary aggregates.
create or replace function public.get_marketing_spend_report(
  p_artist_id uuid default null,
  p_since date default null,
  p_until date default null,
  p_campaign text default null
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  a record;
  d_from date;
  d_to date;
  today date;
  v_days integer;
  v_covered integer;
  v_partial boolean;
  v_stale boolean;
  v_spend numeric;
  v_campaigns jsonb;
  v_extract timestamptz;
  v_cohort jsonb;
  v_metrics jsonb;
  v_receipts numeric;
  v_bookings bigint;
  v_accounts jsonb := '[]'::jsonb;
  v_status text;
begin
  if crm_private.jwt_role() is distinct from 'authenticated' or auth.uid() is null
     or (p_artist_id is not null and (
       crm_private.has_artist_capability(p_artist_id,'view_enquiries') is distinct from true
       or crm_private.has_artist_capability(p_artist_id,'view_finance') is distinct from true)) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if (p_campaign is not null and p_campaign !~ '^[1-9][0-9]{1,24}$')
     or (p_since is not null and p_until is not null and (p_until<p_since or p_until-p_since>30)) then
    raise exception 'invalid_spend_filter' using errcode = '22023';
  end if;
  for a in
    select i.artist_id,i.ad_account_id,i.timezone_name,t.display_name
    from crm_private.meta_ad_account_identity i join public.artists t on t.id=i.artist_id
    where (p_artist_id is null or i.artist_id=p_artist_id)
      and crm_private.has_artist_capability(i.artist_id,'view_enquiries')
      and crm_private.has_artist_capability(i.artist_id,'view_finance')
    order by i.artist_id
  loop
    today := (statement_timestamp() at time zone a.timezone_name)::date;
    d_to := coalesce(p_until,today);
    d_from := coalesce(p_since,d_to-7);
    if d_to<d_from or d_to-d_from>30 or d_to>today then
      raise exception 'invalid_spend_filter' using errcode = '22023';
    end if;
    v_days := d_to-d_from+1;
    select count(*)::int, coalesce(bool_or(d.partial),false),
           coalesce(bool_or(d.extracted_at < statement_timestamp()-interval '3 hours'
             and d.day >= today-7),false), min(d.extracted_at)
      into v_covered,v_partial,v_stale,v_extract
      from crm_private.marketing_spend_days d
      where d.artist_id=a.artist_id and d.ad_account_id=a.ad_account_id
        and d.timezone_name=a.timezone_name and d.currency='GBP' and d.day between d_from and d_to;
    select coalesce(jsonb_agg(jsonb_build_object('campaign_id',c.campaign_id,'campaign_name',c.campaign_name,'spend_minor',c.spend_minor)
      order by c.spend_minor desc,c.campaign_id),'[]'::jsonb),coalesce(sum(c.spend_minor),0)
      into v_campaigns,v_spend
      from (
        select r->>'campaign_id' as campaign_id,sum((r->>'spend_minor')::bigint)::numeric as spend_minor,
          (array_agg(r->>'campaign_name' order by d.extracted_at desc,d.day desc,r->>'ad_id')
            filter (where r->>'campaign_name' is not null))[1] as campaign_name
        from crm_private.marketing_spend_days d cross join lateral jsonb_array_elements(d.rows) r
        where d.artist_id=a.artist_id and d.ad_account_id=a.ad_account_id
          and d.timezone_name=a.timezone_name and d.currency='GBP' and d.day between d_from and d_to
          and (p_campaign is null or r->>'campaign_id'=p_campaign)
        group by r->>'campaign_id'
      ) c;
    v_status := case when v_covered=0 then 'unavailable' when v_covered<>v_days then 'incomplete'
      when v_stale then 'stale' when v_partial or d_to=today then 'partial_today' else 'complete' end;
    v_cohort := null;
    -- Campaign cost is not a cost allocated to an individual guide. Match
    -- consented guide-request cohorts to the exact same account-local dates,
    -- with every guide included and no test contacts. Future receipts can
    -- accrue to that cohort. This is guide-linked receipts / campaign cost,
    -- not a measure of all campaign revenue or profit.
    if p_campaign is not null and v_status='complete' and v_spend>0 and v_spend<=9007199254740991 then
      v_metrics := public.get_marketing_hub(a.artist_id,
        d_from::timestamp at time zone a.timezone_name,
        (d_to+1)::timestamp at time zone a.timezone_name,
        null,null,p_campaign,false,null,0)->'metrics';
      if jsonb_typeof(v_metrics->'receipts')='array'
         and not exists(select 1 from jsonb_array_elements(v_metrics->'receipts') x where x->>'currency'<>'GBP') then
        select coalesce(sum((x->>'total')::numeric),0) into v_receipts
          from jsonb_array_elements(v_metrics->'receipts') x;
        v_bookings := (v_metrics->>'bookings')::bigint;
        v_cohort := jsonb_build_object('bookings',v_bookings,'confirmed_receipts_gbp',v_receipts,
          'cost_per_guide_linked_booking_gbp',case when v_bookings>0 then round(v_spend/100/v_bookings,2) end,
          'guide_linked_receipts_to_spend',round(v_receipts/(v_spend/100),4));
      end if;
    end if;
    v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
      'artist_id',a.artist_id,'artist_name',a.display_name,'account_id','act_'||a.ad_account_id,
      'currency','GBP','timezone',a.timezone_name,'since',d_from,'until',d_to,'status',v_status,
      'covered_days',v_covered,'expected_days',v_days,'oldest_extracted_at',v_extract,
      'spend_minor',case when v_covered=v_days and v_spend<=9007199254740991 then v_spend end,
      'campaigns',case when v_covered=v_days and v_spend<=9007199254740991 then v_campaigns else '[]'::jsonb end,
      'cohort',v_cohort));
  end loop;
  return jsonb_build_object('date_basis','meta_account_local','campaign_id',p_campaign,'accounts',v_accounts);
end;
$$;
revoke all on function public.get_marketing_spend_report(uuid,date,date,text) from public,anon,service_role;
grant execute on function public.get_marketing_spend_report(uuid,date,date,text) to authenticated;
