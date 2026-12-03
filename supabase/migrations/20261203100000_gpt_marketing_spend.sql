begin;

create or replace function public.gpt_get_marketing_hub(
  p_view text,
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_magnet_id uuid default null,
  p_source text default null,
  p_campaign text default null,
  p_contact_id uuid default null,
  p_offset integer default 0
) returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_actor record;
  v_report jsonb;
  v_spend jsonb;
  v_spend_status text := 'not_requested';
  v_zone text;
  v_from date;
  v_to date;
  v_today date;
begin
  select * into v_actor from crm_private.require_gpt_domain_context('crm_read', 'view_enquiries');
  if p_view not in ('overview', 'guides', 'guide', 'contacts', 'contact', 'sequence', 'attribution')
     or p_view is null or (p_view = 'contact') is distinct from (p_contact_id is not null)
     or (p_view = 'guide' and p_magnet_id is null) then
    raise exception 'invalid_marketing_view' using errcode = '22023';
  end if;

  if p_view in ('contacts', 'contact') then
    perform crm_private.require_gpt_domain_context('crm_read', 'view_clients');
  end if;

  v_report := public.get_marketing_hub(
    v_actor.artist_id, p_since, p_until, p_magnet_id, p_source, p_campaign, false, p_contact_id, p_offset
  );

  -- Preserve both the CRM and finance ceilings; return only the selected artist.
  if p_view = 'attribution' then
    begin
      perform crm_private.require_gpt_domain_context('finance', 'view_finance');
      if p_magnet_id is not null or (p_source is not null and
          (p_source not in ('fb','facebook','ig','instagram','meta') or p_campaign is null))
          or (p_campaign is not null and p_campaign !~ '^[1-9][0-9]{1,24}$') then
        v_spend_status := 'unsupported_spend_scope';
      else
        select timezone_name into v_zone from crm_private.meta_ad_account_identity
          where artist_id = v_actor.artist_id;
        if v_zone is null then
          v_spend_status := 'account_unavailable';
        else
          v_today := (statement_timestamp() at time zone v_zone)::date;
          -- Explicit timestamps must bound whole account-local days.
          if p_since is null and p_until is null then
            v_from := v_today-7;
            v_to := v_today;
          elsif p_since is not null and p_until is not null
            and isfinite(p_since) and isfinite(p_until)
            and (p_since at time zone v_zone)::time = time '00:00'
            and (p_until at time zone v_zone)::time = time '00:00' then
            v_from := (p_since at time zone v_zone)::date;
            v_to := (p_until at time zone v_zone)::date-1;
          end if;
          if v_from is null or v_to is null or v_to<v_from
              or v_to>v_today or v_to-v_from>30 then
            v_spend_status := 'account_local_dates_required';
          else
            v_spend := (public.get_marketing_spend_report(v_actor.artist_id,
              v_from,v_to,p_campaign)->'accounts'->0) - 'cohort';
            if v_spend is not null then
              v_spend := v_spend || jsonb_build_object('date_basis','meta_account_local',
                'scope',case when p_campaign is null then 'whole_account' else 'whole_campaign' end);
              v_spend_status := v_spend->>'status';
            else
              v_spend_status := 'account_unavailable';
            end if;
          end if;
        end if;
      end if;
    exception when insufficient_privilege then
      v_spend := null;
      v_spend_status := 'finance_unavailable';
      v_zone := null;
    end;
  end if;

  return case p_view
    when 'overview' then jsonb_build_object('metrics', v_report->'metrics')
    when 'guides' then jsonb_build_object('guides', v_report->'guides')
    when 'guide' then jsonb_build_object(
      'guide', (select guide from jsonb_array_elements(v_report->'guides') guide where guide->>'id' = p_magnet_id::text),
      'metrics', v_report->'metrics'
    )
    when 'contacts' then jsonb_build_object('contacts', v_report->'recipients', 'has_more', v_report->'has_more')
    when 'contact' then jsonb_build_object('contacts', v_report->'recipients', 'history', v_report->'history')
    when 'sequence' then jsonb_build_object(
      'sequence', v_report->'sequence',
      'guides', (select coalesce(jsonb_agg(guide), '[]'::jsonb) from jsonb_array_elements(v_report->'guides') guide
        where p_magnet_id is null or guide->>'id' = p_magnet_id::text)
    )
    when 'attribution' then jsonb_build_object(
      'sources', (select coalesce(jsonb_agg(source), '[]'::jsonb) from jsonb_array_elements(v_report->'sources') source
        where (p_source is null or source->>'source' = p_source) and (p_campaign is null or source->>'campaign' = p_campaign)),
      'spend', v_spend, 'spend_status', v_spend_status, 'spend_timezone', v_zone,
      'bookings', v_report->'metrics'->'bookings'
    )
  end;
end;
$$;

revoke all on function public.gpt_get_marketing_hub(text, timestamptz, timestamptz, uuid, text, text, uuid, integer) from public, anon, service_role;
grant execute on function public.gpt_get_marketing_hub(text, timestamptz, timestamptz, uuid, text, text, uuid, integer) to authenticated;

commit;
