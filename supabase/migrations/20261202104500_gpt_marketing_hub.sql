begin;

create function public.gpt_get_marketing_hub(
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
      'spend', null, 'bookings', v_report->'metrics'->'bookings'
    )
  end;
end;
$$;

revoke all on function public.gpt_get_marketing_hub(text, timestamptz, timestamptz, uuid, text, text, uuid, integer) from public, anon, service_role;
grant execute on function public.gpt_get_marketing_hub(text, timestamptz, timestamptz, uuid, text, text, uuid, integer) to authenticated;

commit;
