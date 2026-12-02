-- Account-local spend read; no guide/campaign spend allocation is inferred.
-- Only the authenticated artist finance scope can read monetary aggregates.
create function public.get_marketing_spend_report(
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
    select coalesce(jsonb_agg(jsonb_build_object('campaign_id',c.campaign_id,'spend_minor',c.spend_minor)
      order by c.spend_minor desc,c.campaign_id),'[]'::jsonb),coalesce(sum(c.spend_minor),0)
      into v_campaigns,v_spend
      from (
        select r->>'campaign_id' as campaign_id,sum((r->>'spend_minor')::bigint)::numeric as spend_minor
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
