-- SOURCE CANDIDATE ONLY: no migration, route, grant or production execution.
-- A future protected caller must resolve the registered property and an immutable
-- owner-observed source-mapping receipt; never accept the receipt from a browser.
-- UK reporting dates become exact UTC instant bounds (including DST).
-- This is one selected website source, never the artist or whole-domain total.
create function crm_private.geo_conversion_crm_aggregate_candidate(
  p_artist uuid, p_property text, p_source_selector uuid, p_observed_origin text,
  p_mapping_observed_at timestamptz, p_start date, p_end date
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private as $$
declare
  prop crm_private.marketing_geo_property_candidate%rowtype;
  src public.booking_sources%rowtype;
  from_utc timestamptz; until_utc timestamptz;
  observed_at timestamptz := statement_timestamp(); counts jsonb;
  origin_host text;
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
  if p_source_selector is null or p_observed_origin is null or p_observed_origin !~ '^https://([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' then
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
    return jsonb_build_object('schema','geo-crm-conversion-v1','property',p_property,
      'start',p_start,'end',p_end,'timezone','Europe/London','from_utc',from_utc,'until_utc',until_utc,
      'observed_at',observed_at,'origin',p_observed_origin,'source_selector_sha256',
      encode(sha256(convert_to(p_source_selector::text,'UTF8')),'hex'),'mapping_observed_at',p_mapping_observed_at,
      'scope','selected_website_source','status','unknown',
      'reason','source_mapping_not_valid_for_period','counts',null);
  end if;
  -- Canonical eligible enquiry and distinct session lineage from statistics_core.
  with cohort as (
    select e.id,e.client_id from public.enquiries e
    where e.artist_id=p_artist and e.booking_source_id=src.id
      and e.created_at>=from_utc and e.created_at<until_utc
      and e.excluded_from_analytics=false and e.archived_at is null and e.intake_state='complete'
  ), booked as (
    select distinct coalesce(s.enquiry_id,p.enquiry_id) as enquiry_id
    from public.statistics_sessions s
    left join public.statistics_projects p on p.id=s.project_id and p.artist_id=p_artist
    where s.artist_id=p_artist and s.appointment_type::text in ('tattoo_session','touch_up')
      and s.status::text not in ('draft','cancelled')
  )
  select jsonb_build_object('enquiries',count(*)::int,
    'distinct_clients',count(distinct c.client_id)::int,
    'enquiries_without_client',count(*) filter(where c.client_id is null)::int,
    'cohort_enquiries_with_tattoo_booking',count(*) filter(where b.enquiry_id is not null)::int)
  into counts from cohort c left join booked b on b.enquiry_id=c.id;
  return jsonb_build_object('schema','geo-crm-conversion-v1','property',p_property,
    'start',p_start,'end',p_end,'timezone','Europe/London','from_utc',from_utc,'until_utc',until_utc,
    'observed_at',observed_at,'origin',p_observed_origin,'source_selector_sha256',
      encode(sha256(convert_to(p_source_selector::text,'UTF8')),'hex'),'mapping_observed_at',p_mapping_observed_at,
      'scope','selected_website_source','status','observed',
    'reason',null,'counts',counts);
end $$;
revoke all on function crm_private.geo_conversion_crm_aggregate_candidate(uuid,text,uuid,text,timestamptz,date,date)
  from public,anon,authenticated,service_role;
