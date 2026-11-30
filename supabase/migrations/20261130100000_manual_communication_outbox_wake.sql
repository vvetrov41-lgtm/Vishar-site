-- Extend the existing authenticated wake hint RPC to authorized manual communication jobs.
-- No provider call, new queue, or change to existing delivery leases.
create or replace function public.get_booking_outbox_wake_hints()
returns table(lane text, due_ms bigint)
language plpgsql
stable
security definer
set search_path=pg_catalog,crm_private
as $$
declare
  v_gpt boolean := nullif(btrim(auth.jwt()->>'client_id'),'') is not null;
  v_artist uuid;
  v_sessions boolean := true;
  v_finance boolean := true;
  v_communications boolean := true;
begin
  if auth.uid() is null then
    raise exception 'CRM authentication required' using errcode='42501';
  end if;
  -- The browser uses ordinary MFA-aware memberships; OAuth clients must also
  -- satisfy the active artist selector and their own independent ceilings.
  if v_gpt then
    select c.artist_id, coalesce(g.can_manage_appointments,false), coalesce(g.can_manage_finance,false), coalesce(g.can_manage_communications,false)
      into v_artist,v_sessions,v_finance,v_communications
    from crm_private.require_gpt_client_context() c
    join crm_private.gpt_action_clients g on g.id=c.gpt_client_id;
    if not found or v_artist is null then
      raise exception 'CRM artist context required' using errcode='42501';
    end if;
  end if;
  return query
  with eligible as (
    select case o.kind::text
      when 'calendar_create' then 'calendar'
      when 'calendar_update' then 'calendar'
      when 'calendar_cancel' then 'calendar'
      when 'approved_email' then 'email'
      when 'whatsapp_message' then 'whatsapp'
      when 'instagram_message' then 'instagram' end as lane,
      floor(extract(epoch from greatest(o.next_attempt_at,now()))*1000)::bigint as due_ms
    from public.integration_outbox o
    where o.status::text='pending'
      and o.created_at>=now()-interval '10 minutes'
      and o.next_attempt_at<=now()+interval '5 minutes'
      and (not v_gpt or o.artist_id=v_artist)
      and (
        (o.kind::text in ('calendar_create','calendar_update','calendar_cancel')
          and v_sessions and public.can_manage_artist_sessions(o.artist_id))
        or (o.dedupe_key like '%:booking_card:%'
          and o.kind::text in ('approved_email','whatsapp_message','instagram_message')
          and ((v_sessions and public.can_manage_artist_sessions(o.artist_id))
            or (v_finance and public.can_manage_artist_finance(o.artist_id))))
        or (v_communications
          and ((o.kind::text='whatsapp_message' and o.dedupe_key like 'whatsapp:send:%')
            or (o.kind::text='instagram_message' and o.dedupe_key like 'instagram:send:%'))
          and public.can_manage_artist(o.artist_id)
          and exists (
            select 1 from public.communication_messages m
            where m.id=o.communication_message_id
              and m.artist_id=o.artist_id and m.created_by=auth.uid()
              and m.channel::text=case o.kind::text when 'whatsapp_message' then 'whatsapp' else 'instagram' end
              and m.direction::text='outbound' and m.origin::text='crm'
              and m.status::text='queued' and m.message_type='text'
          ))
      )
  )
  select distinct e.lane,e.due_ms from eligible e
  order by e.due_ms,e.lane limit 32;
end
$$;
revoke all on function public.get_booking_outbox_wake_hints() from public,anon,authenticated,service_role;
grant execute on function public.get_booking_outbox_wake_hints() to authenticated;
