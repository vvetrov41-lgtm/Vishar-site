-- Signed receipt events; keep transport acceptance distinct from delivery.
-- Pin sender in the private route, not in function bodies.
alter table crm_private.resend_correspondence_routes
  add column sender_email text not null default 'info@vishartattoo.com'
  check (sender_email = 'info@vishartattoo.com');
alter table public.email_messages add column provider_delivery_status text
  check (provider_delivery_status is null or
    (provider is not distinct from 'resend' and provider_delivery_status in
      ('sent','delivered','delayed','bounced','complained','failed','suppressed')));
alter table crm_private.resend_correspondence_events
  drop constraint resend_correspondence_events_matched_email_message_id_fkey,
  add constraint resend_correspondence_events_matched_email_message_id_fkey
  foreign key (matched_email_message_id)
  references crm_private.resend_correspondence_attempts(email_message_id) on delete cascade;

create function public.service_record_resend_delivery_event(
  p_event_id text, p_provider_message_id uuid, p_event_type text,
  p_sender text, p_recipients text[], p_rfc_message_id text, p_occurred_at timestamptz
) returns text
language plpgsql security definer
set search_path to 'pg_catalog','public','crm_private'
as $function$
declare
  v_attempt crm_private.resend_correspondence_attempts%rowtype;
  v_event crm_private.resend_correspondence_events%rowtype;
  v_status text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'delivery event is backend-only' using errcode='42501';
  end if;
  if p_event_id is null or p_event_id !~ '^[A-Za-z0-9_-]{8,200}$'
     or p_provider_message_id is null
     or p_sender is null
     or p_sender is distinct from (select sender_email from crm_private.resend_correspondence_routes
       where artist_id='a1111111-1111-4111-8111-111111111111')
     or p_event_type is null or p_event_type not in
      ('email.sent','email.delivered','email.delivery_delayed','email.bounced','email.complained','email.failed','email.suppressed')
     or p_occurred_at is null or p_occurred_at > now()+interval '5 minutes'
     or cardinality(p_recipients) is distinct from 1 or p_recipients[1] is null
     or p_recipients[1] <> lower(btrim(p_recipients[1]))
     or p_recipients[1] !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or length(p_recipients[1]) > 254
     or (p_rfc_message_id is not null and (length(p_rfc_message_id)>998 or p_rfc_message_id !~ '^<[^[:space:]<>]+>$'))
  then return 'ignored'; end if;

  -- Serialize events per accepted receipt. Never match by recipient or subject alone.
  select * into v_attempt from crm_private.resend_correspondence_attempts
    where provider_message_id=p_provider_message_id and state='accepted'
      and artist_id='a1111111-1111-4111-8111-111111111111' for update;
  if not found then
    -- Provider may notify before its receipt commits; allow a bounded retry.
    if exists(select 1 from crm_private.resend_correspondence_attempts
      where state='prepared' and artist_id='a1111111-1111-4111-8111-111111111111'
        and recipient=p_recipients[1] and prepared_at > now()-interval '15 minutes')
    then return 'retry'; end if;
    return 'ignored';
  end if;
  if v_attempt.recipient is distinct from p_recipients[1]
    or (v_attempt.rfc_message_id is not null and p_rfc_message_id is not null
        and v_attempt.rfc_message_id <> p_rfc_message_id)
  then return 'ignored'; end if;
  insert into crm_private.resend_correspondence_events
    (event_id,provider_message_id,event_type,sender,recipient,rfc_message_id,occurred_at,matched_email_message_id)
  values (p_event_id,p_provider_message_id,p_event_type,p_sender,p_recipients[1],p_rfc_message_id,p_occurred_at,v_attempt.email_message_id)
  on conflict (event_id) do nothing;
  if not found then
    select * into v_event from crm_private.resend_correspondence_events where event_id=p_event_id;
    if v_event.provider_message_id=p_provider_message_id and v_event.event_type=p_event_type
       and v_event.recipient=p_recipients[1] and v_event.occurred_at=p_occurred_at
       and v_event.rfc_message_id is not distinct from p_rfc_message_id
       and v_event.matched_email_message_id=v_attempt.email_message_id
    then return 'duplicate'; end if;
    return 'ignored';
  end if;
  select delivery_state into v_status from crm_private.resend_correspondence_delivery_state
    where email_message_id=v_attempt.email_message_id;
  update public.email_messages set provider_delivery_status=v_status
    where id=v_attempt.email_message_id and artist_id=v_attempt.artist_id
      and provider='resend' and provider_message_id=p_provider_message_id::text;
  if not found then raise exception 'delivery receipt does not match CRM email' using errcode='23514'; end if;
  return 'recorded';
end;
$function$;
revoke all on function public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz) to service_role;
