set check_function_bodies=on;
create function crm_private.enquiry_reply_states(p_enquiry_ids uuid[], p_as_of timestamptz default null)
returns table(enquiry_id uuid, answered boolean, first_reply_at timestamptz, first_reply_source text, attested_at timestamptz, attestation_source text)
language sql stable security definer set search_path to 'pg_catalog','public','crm_private' as $f$
  with w as materialized (
    select e.id as enquiry_id, e.artist_id, e.client_id, e.created_at as opened_at,
      (select min(n.created_at) from public.enquiries n
       where n.artist_id = e.artist_id and n.client_id = e.client_id and n.id <> e.id
         and n.archived_at is null and n.intake_state = 'complete' and n.created_at > e.created_at) as closed_at
    from (select distinct u.id from unnest(p_enquiry_ids) as u(id)) ids
    join public.enquiries e on e.id = ids.id
  ), conversations as materialized (
    select w.enquiry_id, c.id from w join public.communication_conversations c
      on c.client_id = w.client_id and c.artist_id = w.artist_id
    union
    select w.enquiry_id, c.id from w join public.communication_conversations c
      on c.enquiry_id = w.enquiry_id and c.artist_id = w.artist_id
  ), evidence as (
    select w.enquiry_id, coalesce(m.provider_timestamp, m.sent_at, m.created_at) as at, 'communication_message'::text as source
    from w join conversations c on c.enquiry_id = w.enquiry_id
    join public.communication_messages m on m.conversation_id = c.id and m.artist_id = w.artist_id
    where m.direction = 'outbound' and m.origin in ('crm','provider_app') and m.status in ('sent','delivered','read')
    union all
    select w.enquiry_id, em.sent_at, 'crm_email'
    from w join public.email_messages em
      on em.artist_id = w.artist_id and (em.enquiry_id = w.enquiry_id or em.client_id = w.client_id)
    where em.status = 'sent' and em.sent_at is not null and em.provider_message_id is not null
      and em.automation_job_id is null and coalesce(em.created_by_kind, '') <> 'system'
    union all
    select w.enquiry_id, g.sent_at, 'gmail_mailbox'
    from w join crm_private.gmail_client_outbound_messages g on g.artist_id = w.artist_id and g.client_id = w.client_id
  ), first_reply as (
    select distinct on (w.enquiry_id) w.enquiry_id, ev.at, ev.source
    from evidence ev join w on w.enquiry_id = ev.enquiry_id
    where ev.at >= w.opened_at and (w.closed_at is null or ev.at < w.closed_at) and (p_as_of is null or ev.at <= p_as_of)
    order by w.enquiry_id, ev.at, ev.source
  ), facts as (
    select w.enquiry_id, a.acknowledged_at as at, 'today_item_handled'::text as source, false as enquiry_scoped
    from w join public.attention_acknowledgements a on a.artist_id = w.artist_id and a.item_kind = 'new_enquiry' and a.entity_id = w.enquiry_id
    union all
    select w.enquiry_id, a.acknowledged_at, 'today_item_handled', false
    from w join public.attention_acknowledgements a on a.artist_id = w.artist_id and a.item_kind = 'gmail_reply' and a.entity_id = w.client_id
    union all
    select w.enquiry_id, a.acknowledged_at, 'today_item_handled', false
    from w join conversations c on c.enquiry_id = w.enquiry_id
    join public.attention_acknowledgements a on a.artist_id = w.artist_id and a.item_kind = 'conversation_reply' and a.entity_id = c.id
    union all
    select w.enquiry_id, l.occurred_at, 'operator_waiting_for_client', true
    from w join public.activity_log l on l.enquiry_id = w.enquiry_id
    where l.event_type = 'enquiry.status_changed' and l.metadata ->> 'to_status' = 'waiting_for_client' and l.actor_kind in ('owner','staff')
    union all
    select w.enquiry_id, l.occurred_at, 'operator_booked_appointment', l.enquiry_id is not distinct from w.enquiry_id
    from w join public.activity_log l on l.enquiry_id = w.enquiry_id or (l.client_id = w.client_id and l.artist_id = w.artist_id)
    where l.event_type = 'appointment.scheduled' and l.actor_kind in ('owner','staff')
    union all
    select w.enquiry_id, r.attested_at, 'operator_recorded_reply', true
    from w join crm_private.enquiry_reply_attestations r on r.enquiry_id = w.enquiry_id and r.artist_id = w.artist_id
    union all
    select w.enquiry_id, k.checked_at, 'gmail_sent_time_unknown', true
    from w join crm_private.gmail_enquiry_reply_checks k on k.enquiry_id = w.enquiry_id and k.artist_id = w.artist_id
    where k.found and not k.complete
  ), attestation as (
    select distinct on (w.enquiry_id) w.enquiry_id, f.at, f.source
    from facts f join w on w.enquiry_id = f.enquiry_id
    where (f.at >= w.opened_at or f.source = 'operator_recorded_reply')
      and (f.enquiry_scoped or w.closed_at is null or f.at < w.closed_at) and (p_as_of is null or f.at <= p_as_of)
    order by w.enquiry_id, f.at, f.source
  )
  select w.enquiry_id, fr.at is not null or att.at is not null,
    case when att.at is not null and att.at < fr.at then null
      when exists (select 1 from crm_private.enquiry_reply_attestations r where r.enquiry_id = w.enquiry_id) then null
      when exists (select 1 from public.clients c where c.id = w.client_id and nullif(btrim(coalesce(c.email, '')), '') is not null)
        and exists (select 1 from public.artist_integrations i where i.artist_id = w.artist_id
          and i.integration_type = 'email' and i.provider = 'google' and i.is_enabled)
        and not exists (select 1 from crm_private.gmail_enquiry_reply_checks k where k.enquiry_id = w.enquiry_id and k.complete
          and (p_as_of is null or k.checked_at <= p_as_of)) then null
      else fr.at end,
    fr.source, att.at, att.source
  from w left join first_reply fr on fr.enquiry_id = w.enquiry_id left join attestation att on att.enquiry_id = w.enquiry_id;
$f$;
revoke all on function crm_private.enquiry_reply_states(uuid[],timestamptz) from public, anon, authenticated, service_role;
alter function crm_private.enquiry_reply_states(uuid[],timestamptz) owner to postgres;
do $p$ declare d text; n text; begin
  d := pg_get_functiondef('crm_private.pulse_summary(uuid,timestamptz)'::regprocedure);
  n := replace(d, 'from recent_enquiries re, t
    cross join lateral crm_private.enquiry_reply_state(re.id, t.now_) st',
   'from t cross join lateral crm_private.enquiry_reply_states(array(select x.id from recent_enquiries x), t.now_) st
    join recent_enquiries re on re.id = st.enquiry_id');
  if n = d then raise exception 'summary anchor'; end if; execute n;
  d := pg_get_functiondef('crm_private.pulse_items(uuid,boolean,boolean,timestamptz)'::regprocedure);
  n := replace(d, 'and not crm_private.enquiry_has_artist_reply(e.id, (select t from now_))',
   'and e.id not in (select st.enquiry_id from crm_private.enquiry_reply_states(array(
        select x.id from public.enquiries x where x.artist_id = p_artist_id and x.archived_at is null
          and x.status = ''new'' and x.intake_state = ''complete''), (select t from now_)) st where st.answered)');
  if n = d then raise exception 'items anchor'; end if; execute n;
end $p$;
