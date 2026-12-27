-- SOURCE CANDIDATE ONLY: no migration, route, grant or production execution.
-- A protected owner caller must supply the verified source-mapping receipt
-- and the exact private geo-lead-source-v1 config bytes used by the GA4 producer.
-- This returns aggregate-only existing GEO contract, never enquiry/client rows.
create function crm_private.geo_conversion_crm_aggregate_candidate(
  p_artist uuid, p_property text, p_source_selector uuid, p_observed_origin text,
  p_mapping_observed_at timestamptz, p_start date, p_end date, p_config_text text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private as $$
declare
  prop crm_private.marketing_geo_property_candidate%rowtype;
  src public.booking_sources%rowtype;
  from_utc timestamptz; until_utc timestamptz;
  observed_at timestamptz := statement_timestamp();
  origin_host text; raw_config json; config jsonb; config_sha text;
  daily jsonb; clients integer; cohort_booked integer;
begin
  if not crm_private.marketing_geo_owner_candidate(auth.uid(),p_artist) then
    raise exception 'not_authorized' using errcode='42501';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end-p_start > 92
    or p_end >= (observed_at at time zone 'Europe/London')::date then
    raise exception 'invalid_closed_period' using errcode='22023';
  end if;
  from_utc := p_start::timestamp at time zone 'Europe/London';
  until_utc := (p_end+1)::timestamp at time zone 'Europe/London';
  if p_source_selector is null or p_observed_origin is null
    or p_observed_origin !~ '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
    raise exception 'invalid_origin' using errcode='22023';
  end if;
  origin_host := regexp_replace(substring(p_observed_origin from 9),'^www\.','');
  -- Same registry lock as existing property admission/read.
  perform pg_advisory_xact_lock_shared(hashtextextended('marketing-geo-v1:registry',0));
  select * into prop from crm_private.marketing_geo_property_candidate
    where property=p_property and enabled and artist_id=p_artist for share;
  if not found or not (prop.domains ? origin_host) then
    raise exception 'not_admitted' using errcode='42501';
  end if;
  -- Public selector is immutable; the enquiry FK uses the internal source row.
  select * into src from public.booking_sources
    where public_source_id=p_source_selector and artist_id=p_artist
      and source_kind='external' and is_active and allowed_origin=p_observed_origin
    for share;
  if not found or p_mapping_observed_at is null or p_mapping_observed_at > from_utc
    or src.created_at > p_mapping_observed_at or src.updated_at > p_mapping_observed_at then
    return jsonb_build_object('status','unknown','reason','source_mapping_not_valid_for_period',
      'aggregate',null,'booking_cohort',null);
  end if;
  -- Existing offline source_config() hashes exact file bytes. Validate that
  -- exact private file against the resolved INTERNAL source id before hashing.
  -- This candidate supports exactly one selected source, never a whole artist.
  if p_config_text is null or octet_length(p_config_text)>16384 then
    raise exception 'invalid_source_config' using errcode='22023';
  end if;
  raw_config:=p_config_text::json;
  if json_typeof(raw_config) is distinct from 'object'
    or (select count(*) from json_object_keys(raw_config))<>4
    or (select count(distinct key) from json_object_keys(raw_config) as keys(key))<>4 then
    raise exception 'invalid_source_config' using errcode='22023';
  end if;
  config:=raw_config::jsonb;
  if not (config ?& array['schema','site','ga4_property','booking_source_ids'])
    or config->>'schema' is distinct from 'geo-lead-source-v1'
    or config->>'site' is distinct from origin_host
    or jsonb_typeof(config->'ga4_property') is distinct from 'string'
    or not ((config->>'ga4_property') ~ '^properties/[1-9][0-9]{0,19}$')
    or config->'booking_source_ids' is distinct from jsonb_build_array(src.id::text) then
    raise exception 'invalid_source_config' using errcode='22023';
  end if;
  config_sha:=encode(sha256(convert_to(p_config_text,'UTF8')),'hex');
  -- Match the existing CRM lead producer: RLS-preserving statistics_enquiries
  -- excludes analytics-marked rows; complete intake only. Archived historical
  -- submissions remain part of acquisition counts, not today's workload.
  with cohort as (
    select e.id,e.client_id,(e.created_at at time zone 'Europe/London')::date as day
    from public.statistics_enquiries e
    where e.artist_id=p_artist and e.booking_source_id=src.id
      and e.created_at>=from_utc and e.created_at<until_utc and e.intake_state='complete'
  ), dates as (
    select p_start+n as day from generate_series(0,p_end-p_start) n
  ), booked as (
    select distinct coalesce(s.enquiry_id,p.enquiry_id) as enquiry_id
    from public.statistics_sessions s
    left join public.statistics_projects p on p.id=s.project_id and p.artist_id=p_artist
    where s.artist_id=p_artist and s.appointment_type::text in ('tattoo_session','touch_up')
      and s.status::text not in ('draft','cancelled')
  )
  select (select jsonb_object_agg(d.day::text,(select count(*) from cohort c where c.day=d.day)) from dates d),
    case when count(*) filter(where c.client_id is null)=0 then count(distinct c.client_id)::int else null end,
    count(*) filter(where b.enquiry_id is not null)::int
  into daily,clients,cohort_booked from cohort c left join booked b on b.enquiry_id=c.id;
  return jsonb_build_object('status','observed','reason',null,'aggregate',
    jsonb_build_object('schema','geo-lead-aggregate-v1','side','crm','site',origin_host,
      'timezone','Europe/London','start_date',p_start,'end_date',p_end,
      'definition',jsonb_build_object('form','booking_form','test_and_excluded_removed',true),
      'days',daily,'distinct_clients',clients,
      'receipt',jsonb_build_object('config_sha256',config_sha,'completeness','single_source_database_aggregate',
        'exported_at',observed_at,'source_selector_sha256',encode(sha256(convert_to(p_source_selector::text,'UTF8')),'hex'),
        'mapping_observed_at',p_mapping_observed_at,'from_utc',from_utc,'until_utc',until_utc)),
    'booking_cohort',jsonb_build_object('definition','period_enquiries_with_non_cancelled_non_draft_tattoo_session_at_snapshot',
      'as_of',observed_at,'count',cohort_booked));
end $$;
revoke all on function crm_private.geo_conversion_crm_aggregate_candidate(uuid,text,uuid,text,timestamptz,date,date,text)
  from public,anon,authenticated,service_role;
