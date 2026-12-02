begin;

alter table crm_private.lead_magnet_requests
  add column pdf_token uuid not null default gen_random_uuid() unique;

create function public.service_lead_magnet_pdf_token(p_request_id uuid)
returns uuid language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if crm_private.is_service_backend() is distinct from true then
    raise exception 'backend_only' using errcode = '42501';
  end if;
  return (select pdf_token from crm_private.lead_magnet_requests where id = p_request_id);
end;
$$;
revoke all on function public.service_lead_magnet_pdf_token(uuid) from public, anon, authenticated;
grant execute on function public.service_lead_magnet_pdf_token(uuid) to service_role;

create table crm_private.lead_magnet_pdf_issues (
  enrolment_id uuid not null references crm_private.lead_magnet_enrolments(id) on delete cascade,
  asset_version text not null,
  channel text not null check (channel in ('website', 'email')),
  issued_at timestamptz not null default now(),
  primary key (enrolment_id, asset_version, channel)
);
alter table crm_private.lead_magnet_pdf_issues enable row level security;
revoke all on crm_private.lead_magnet_pdf_issues from public, anon, authenticated;

create function public.service_issue_lead_magnet_pdf(p_id uuid, p_channel text)
returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_enrolment uuid;
  v_version text;
  v_download text;
begin
  if crm_private.is_service_backend() is distinct from true then
    raise exception 'backend_only' using errcode = '42501';
  end if;

  if p_channel = 'website' then
    select enrolment_id, asset_version, download_url into v_enrolment, v_version, v_download
    from crm_private.lead_magnet_requests where pdf_token = p_id;
  elsif p_channel = 'email' then
    select enrolment_id, asset_version, download_url into v_enrolment, v_version, v_download
    from crm_private.lead_magnet_delivery_jobs where id = p_id and step = 0;
  end if;

  -- The Worker pins the origin before redirecting. The database checks the
  -- stored asset path and immutable version before recording an issue.
  if v_version is null or v_version !~ '^v[0-9]+$' or v_download is null
     or v_download !~ ('^https://[a-zA-Z0-9.-]+/assets/lead-magnets/cover-up-guide-' || v_version || '[.]pdf$') then
    return null;
  end if;

  insert into crm_private.lead_magnet_pdf_issues (enrolment_id, asset_version, channel)
  values (v_enrolment, v_version, p_channel) on conflict do nothing;
  return v_download;
end;
$$;
revoke all on function public.service_issue_lead_magnet_pdf(uuid, text) from public, anon, authenticated;
grant execute on function public.service_issue_lead_magnet_pdf(uuid, text) to service_role;

-- Shared with the two verified owner-pilot identities in workers/lib/lead-magnets/pilot.mjs.
create function crm_private.is_lead_magnet_test_contact(p_email text)
returns boolean language sql immutable strict set search_path = pg_catalog as $$
  select encode(sha256(convert_to(lower(btrim(p_email)), 'UTF8')), 'hex') in (
    '918d8f75c40628ecfab40fbd12cb12417baf1df6f198282f0bee5cdcf5d5f88f',
    '0cc27496a8eda14eae43332b11ee85b56cc996e5e5cded076021d97034a6bd94'
  );
$$;
revoke all on function crm_private.is_lead_magnet_test_contact(text) from public, anon, authenticated;

create function public.get_marketing_hub(
  p_artist_id uuid default null,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_magnet_id uuid default null,
  p_source text default null,
  p_campaign text default null,
  p_include_test boolean default false,
  p_contact_id uuid default null,
  p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_result jsonb;
begin
  if crm_private.jwt_role() is distinct from 'authenticated'
     or (p_artist_id is not null and crm_private.has_artist_capability(p_artist_id, 'view_enquiries') is distinct from true) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  if p_offset is null or p_offset not between 0 and 100000
     or length(p_source) > 160 or length(p_campaign) > 160 or p_since >= p_until then
    raise exception 'invalid_filter' using errcode = '22023';
  end if;

  with magnets as (
    select m.id, m.artist_id, a.display_name as artist_name, m.slug, m.asset_version, m.active, m.nurture_enabled
    from crm_private.lead_magnets m
    join public.artists a on a.id = m.artist_id
    where (p_artist_id is null or m.artist_id = p_artist_id)
      and crm_private.has_artist_capability(m.artist_id, 'view_enquiries')
  ), enrolments as (
    select e.id, e.artist_id, e.magnet_id, c.id as contact_id, c.first_name, c.email,
      e.marketing_enabled and c.marketing_suppressed_at is null as subscribed,
      e.consent_recorded_at, c.marketing_suppressed_at,
      crm_private.is_lead_magnet_test_contact(c.email) as test_contact
    from magnets m
    join crm_private.lead_magnet_enrolments e on e.magnet_id = m.id and e.artist_id = m.artist_id
    join crm_private.lead_magnet_contacts c on c.id = e.contact_id and c.artist_id = e.artist_id
    where (p_magnet_id is null or m.id = p_magnet_id)
      and (p_contact_id is null or c.id = p_contact_id)
      and (p_include_test is true or not crm_private.is_lead_magnet_test_contact(c.email))
  ), period_requests as (
    select r.id, r.enrolment_id, r.created_at, r.marketing_opt_in, r.asset_version,
      coalesce(r.attribution->>'utm_source', 'unattributed') as source,
      coalesce(r.attribution->>'utm_campaign', '') as campaign,
      r.attribution->>'utm_content' as creative,
      coalesce(r.attribution->>'consent_version' = 'guide-attribution-v1', false) as attribution_consent
    from crm_private.lead_magnet_requests r
    join enrolments e on e.id = r.enrolment_id and e.artist_id = r.artist_id
    where (p_since is null or r.created_at >= p_since) and (p_until is null or r.created_at < p_until)
  ), matched_requests as (
    select * from period_requests
    where (p_source is null or source = p_source) and (p_campaign is null or campaign = p_campaign)
  ), cohort as (
    select e.*, r.created_at as last_request, r.source, r.campaign, r.creative
    from enrolments e
    join lateral (
      select created_at, source, campaign, creative from matched_requests
      where enrolment_id = e.id order by created_at desc, id desc limit 1
    ) r on true
  ), jobs as (
    select j.id, j.enrolment_id, j.step, j.status, j.due_at, j.sent_at, j.attempts, j.asset_version, j.error_code
    from crm_private.lead_magnet_delivery_jobs j
    join cohort e on e.id = j.enrolment_id and e.artist_id = j.artist_id
  ), issues as (
    select d.enrolment_id, d.asset_version, d.channel, d.issued_at
    from crm_private.lead_magnet_pdf_issues d
    join cohort e on e.id = d.enrolment_id
    where (p_since is null or d.issued_at >= p_since) and (p_until is null or d.issued_at < p_until)
  ), recipients as (
    select e.id as enrolment_id, e.magnet_id, e.contact_id, e.first_name, e.email, e.subscribed,
      e.consent_recorded_at, e.marketing_suppressed_at, e.test_contact, e.last_request,
      e.source, e.campaign, e.creative
    from cohort e
    order by e.last_request desc, e.id
    limit 26 offset p_offset
  )
  select jsonb_build_object(
    'guides', coalesce((select jsonb_agg(to_jsonb(m) order by m.artist_name, m.slug) from magnets m), '[]'::jsonb),
    'metrics', jsonb_build_object(
      'requests', (select count(*) from matched_requests),
      'recipients', (select count(distinct contact_id) from cohort),
      'subscribers', (select count(distinct contact_id) from cohort where subscribed),
      'sent', (select count(distinct e.contact_id) from jobs j join cohort e on e.id = j.enrolment_id
        where j.step = 0 and j.status = 'sent'),
      'pdf_issues', (select count(*) from issues)
    ),
    'sources', coalesce((select jsonb_agg(to_jsonb(s) order by s.requests desc, s.source, s.campaign)
      from (select source, campaign, count(*) as requests from period_requests
        group by source, campaign order by requests desc, source, campaign limit 100) s), '[]'::jsonb),
    'recipients', coalesce((select jsonb_agg(to_jsonb(r) order by r.last_request desc, r.enrolment_id)
      from (select * from recipients order by last_request desc, enrolment_id limit 25) r), '[]'::jsonb),
    'has_more', (select count(*) > 25 from recipients),
    'sequence', coalesce((select jsonb_agg(to_jsonb(s) order by s.step, s.status)
      from (select step, status, count(*) as count from jobs group by step, status) s), '[]'::jsonb),
    'history', case when p_contact_id is null then null else jsonb_build_object(
      'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.id desc) from (
        select id, enrolment_id, created_at, marketing_opt_in, asset_version, attribution_consent
        from matched_requests order by created_at desc, id desc limit 100) r), '[]'::jsonb),
      'jobs', coalesce((select jsonb_agg(to_jsonb(j) order by j.due_at desc, j.id desc) from (
        select * from jobs order by due_at desc, id desc limit 100) j), '[]'::jsonb),
      'issues', coalesce((select jsonb_agg(to_jsonb(i) order by i.issued_at desc) from (
        select * from issues order by issued_at desc limit 100) i), '[]'::jsonb)
    ) end
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_marketing_hub(uuid, timestamptz, timestamptz, uuid, text, text, boolean, uuid, integer) from public, anon, service_role;
grant execute on function public.get_marketing_hub(uuid, timestamptz, timestamptz, uuid, text, text, boolean, uuid, integer) to authenticated;
commit;
