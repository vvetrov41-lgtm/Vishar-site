-- M05 candidate; install only in a disposable database until reviewed.
-- Existing finance-scoped report is the authority for account/date coverage,
-- currency and selected artist. No additional provider reads or writes.
create function public.get_marketing_ad_spend_report(
  p_artist_id uuid default null, p_since date default null,
  p_until date default null, p_campaign text default null
) returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  v_base jsonb;
  a jsonb;
  v_ads jsonb;
  v_total numeric;
  v_expected numeric;
  v_conflict boolean;
  v_accounts jsonb := '[]'::jsonb;
begin
  if crm_private.jwt_role() is distinct from 'authenticated' or auth.uid() is null
    or (p_artist_id is not null and (
      crm_private.has_artist_capability(p_artist_id,'view_enquiries') is distinct from true
      or crm_private.has_artist_capability(p_artist_id,'view_finance') is distinct from true
    )) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  -- This also validates bounded dates/campaign and returns only authorised accounts.
  v_base := public.get_marketing_spend_report(p_artist_id,p_since,p_until,p_campaign);
  for a in select value from jsonb_array_elements(v_base->'accounts') loop
    -- Keep unavailable/incomplete distinct from a fully covered zero-spend period.
    v_ads := '[]'::jsonb;
    v_total := null;
    v_expected := (a->>'spend_minor')::numeric;
    v_conflict := false;
    if v_expected is not null then
      select coalesce(jsonb_agg(jsonb_build_object(
          'campaign_id',c.campaign_id,'adset_id',c.adset_id,'ad_id',c.ad_id,
          'spend_minor',c.spend_minor) order by c.spend_minor desc,c.ad_id,c.adset_id,c.campaign_id),'[]'::jsonb),
        coalesce(sum(c.spend_minor),0),
        count(*)<>count(distinct c.ad_id)
      into v_ads,v_total,v_conflict
      from (
        select r->>'campaign_id' campaign_id,r->>'adset_id' adset_id,r->>'ad_id' ad_id,
          sum((r->>'spend_minor')::bigint)::numeric spend_minor
        from crm_private.marketing_spend_days d cross join lateral jsonb_array_elements(d.rows) r
        where d.artist_id=(a->>'artist_id')::uuid and 'act_'||d.ad_account_id=a->>'account_id'
          and d.timezone_name=a->>'timezone' and d.currency=a->>'currency'
          and d.day between (a->>'since')::date and (a->>'until')::date
          and (p_campaign is null or r->>'campaign_id'=p_campaign)
        group by r->>'campaign_id',r->>'adset_id',r->>'ad_id'
      ) c;
    end if;
    -- Do not return a partial or incorrectly attributed breakdown if source
    -- totals or identity disagree. Current inventory is not historical evidence.
    if v_conflict or v_total is distinct from v_expected then
      a := jsonb_set(a,'{status}',to_jsonb('breakdown_unavailable'::text));
      a := jsonb_set(a,'{spend_minor}','null'::jsonb);
      v_ads := '[]'::jsonb;
    end if;
    v_accounts := v_accounts || jsonb_build_array(
      (a - 'campaigns' - 'cohort') || jsonb_build_object('ads',v_ads,'grain','ad'));
  end loop;
  return jsonb_build_object('date_basis','meta_account_local','grain','ad',
    'campaign_id',p_campaign,'accounts',v_accounts);
end;
$$;
revoke all on function public.get_marketing_ad_spend_report(uuid,date,date,text) from public,anon,service_role;
grant execute on function public.get_marketing_ad_spend_report(uuid,date,date,text) to authenticated;
