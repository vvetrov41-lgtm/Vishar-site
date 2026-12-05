-- Additive artist-scoped activity history. Keep the legacy three-argument RPC
-- and its grants unchanged. Release through the guarded database workflow.
create function public.gpt_list_activity_filtered(
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_limit integer default 30,
  p_client_id uuid default null,
  p_enquiry_id uuid default null,
  p_project_id uuid default null,
  p_session_id uuid default null,
  p_event_type text default null,
  p_before_at timestamptz default null,
  p_before_id uuid default null
)
returns table (
  activity_id uuid, occurred_at timestamptz, event_type text,
  actor_kind text, actor_name text, client_id uuid,
  enquiry_id uuid, project_id uuid, session_id uuid
)
language plpgsql stable security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_artist_id uuid;
  v_limit integer;
begin
  select c.artist_id into v_artist_id
  from crm_private.require_gpt_operational_context('crm') c;
  if v_artist_id is null then
    raise exception 'active artist scope required' using errcode = '42501';
  end if;
  if (p_from is not null and not isfinite(p_from))
     or (p_to is not null and not isfinite(p_to))
     or (p_before_at is not null and not isfinite(p_before_at)) then
    raise exception 'activity timestamps must be finite' using errcode = '22023';
  end if;
  if p_from is not null and p_to is not null and p_to <= p_from then
    raise exception 'activity range end must be after its start' using errcode = '22023';
  end if;
  if p_from is not null and p_to is not null and p_to - p_from > interval '366 days' then
    raise exception 'activity range may not exceed 366 days' using errcode = '22023';
  end if;
  if (p_before_at is null) <> (p_before_id is null) then
    raise exception 'both activity cursor fields required' using errcode = '22023';
  end if;
  if p_event_type is not null and (length(p_event_type) not between 1 and 128 or p_event_type !~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$') then
    raise exception 'invalid activity event type' using errcode = '22023';
  end if;
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 50);
  return query
  select a.id, a.occurred_at, a.event_type, a.actor_kind, p.display_name,
         a.client_id, a.enquiry_id, a.project_id, a.session_id
  from public.activity_log a
  left join public.profiles p on p.id = a.actor_profile_id
  where a.artist_id = v_artist_id
    and (p_from is null or a.occurred_at >= p_from)
    and (p_to is null or a.occurred_at < p_to)
    and (p_client_id is null or a.client_id = p_client_id)
    and (p_enquiry_id is null or a.enquiry_id = p_enquiry_id)
    and (p_project_id is null or a.project_id = p_project_id)
    and (p_session_id is null or a.session_id = p_session_id)
    and (p_event_type is null or a.event_type = p_event_type)
    and (p_before_at is null or (a.occurred_at, a.id) < (p_before_at, p_before_id))
  order by a.occurred_at desc, a.id desc
  limit v_limit;
end;
$function$;

revoke all on function public.gpt_list_activity_filtered(
  timestamptz,timestamptz,integer,uuid,uuid,uuid,uuid,text,timestamptz,uuid
) from public, anon, authenticated, service_role;
grant execute on function public.gpt_list_activity_filtered(
  timestamptz,timestamptz,integer,uuid,uuid,uuid,uuid,text,timestamptz,uuid
) to authenticated;
