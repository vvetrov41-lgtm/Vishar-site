-- Candidate only. No production migration or callable grants.
-- One explicitly selected artist/account/ad. The current registry is the
-- authority for ownership, time zone and the verification epoch.
create function crm_private.marketing_creative_observation_read_candidate(
 p_artist_id uuid, p_account_id text, p_ad_id text, p_since date, p_until date
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog
as $$
declare
 v_zone text; v_epoch timestamptz; v_today date;
 v_start timestamptz; v_end timestamptz;
 v_items jsonb; v_truncated boolean;
begin
 if crm_private.jwt_role() is distinct from 'authenticated' or auth.uid() is null
    or p_artist_id is null
    or crm_private.has_artist_capability(p_artist_id,'view_enquiries') is distinct from true
    or crm_private.has_artist_capability(p_artist_id,'view_finance') is distinct from true then
   raise exception 'not_authorized' using errcode='42501';
 end if;
 if coalesce(p_account_id,'') !~ '^act_[1-9][0-9]{1,24}$'
    or coalesce(p_ad_id,'') !~ '^[1-9][0-9]{1,24}$'
    or p_since is null or p_until is null or not isfinite(p_since) or not isfinite(p_until)
    or p_until<p_since or p_until-p_since>30 then
   raise exception 'invalid_observation_period' using errcode='22023';
 end if;
 select i.timezone_name,i.verified_at into v_zone,v_epoch
 from crm_private.meta_ad_account_identity i
 where i.artist_id=p_artist_id and i.ad_account_id=substr(p_account_id,5)
 and isfinite(i.verified_at) and i.verified_at<=statement_timestamp()
 and exists(select 1 from pg_timezone_names z where z.name=i.timezone_name);
 if not found then
   raise exception 'not_authorized' using errcode='42501';
 end if;
 v_today:=(statement_timestamp() at time zone v_zone)::date;
 if p_since<v_today-90 or p_until>v_today then
   raise exception 'invalid_observation_period' using errcode='22023';
 end if;
 -- UTC prefilter is deliberately conservative: civil dates may repeat or skip at midnight.
 v_start:=(p_since::timestamp at time zone 'UTC')-interval '1 day';
 v_end:=((p_until+1)::timestamp at time zone 'UTC')+interval '1 day';
 with bounded as (
   select f.source,f.event_type,f.observed_event_at,f.attempt_started_at,f.detail,
          f.old_creative_id,f.new_creative_id,f.first_observed_at,f.last_observed_at,
          row_number() over(order by f.observed_event_at desc,f.source,f.event_type,
            f.attempt_started_at nulls last,f.detail,f.old_creative_id nulls last,f.new_creative_id nulls last) as n
   from crm_private.marketing_creative_observation_facts f
   where f.artist_id=p_artist_id and f.ad_account_id=substr(p_account_id,5)
     and f.ad_id=p_ad_id and f.timezone_name=v_zone and f.verified_at=v_epoch
     and f.observed_event_at>=v_start and f.observed_event_at<v_end
     and (f.observed_event_at at time zone v_zone)::date between p_since and p_until
   order by n limit 101
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'source',source,'event_type',event_type,
   'at',to_char(observed_event_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'attempt_started_at',to_char(attempt_started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'detail',detail,'old_creative_id',old_creative_id,'new_creative_id',new_creative_id,
   'first_observed_at',to_char(first_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'last_observed_at',to_char(last_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 ) order by n) filter(where n<=100),'[]'::jsonb),count(*)>100
 into v_items,v_truncated from bounded;
 -- Absence of observations is not absence of changes. Neither evidence source
 -- establishes delivery time, coverage or money allocated to a creative.
 return jsonb_build_object('version',1,'account_id',p_account_id,'ad_id',p_ad_id,
   'timezone',v_zone,'since',p_since,'until',p_until,
   'status',case when jsonb_array_length(v_items)>0 then 'observations_present' else 'no_observations' end,
   'history_complete',false,'truncated',v_truncated,'observations',v_items);
end $$;
revoke all on function crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date)
 from public,anon,authenticated,service_role;
