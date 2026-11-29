-- Promote four clean client-facing WhatsApp versions only after genuine Meta approval.
-- Deploy exact Worker sender support first. Keep old provider templates and queued messages intact.
-- Baselines verified against canonical manifest and production. Fail closed on source/ACL drift.
DO $guard$
BEGIN
  IF (SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'='crm_private.create_booking_card_whatsapp(p_booking_card_id uuid, p_confirm_token text, p_reschedule_token text)') IS DISTINCT FROM 'e8d9ed795b6d75536eaefcbb077b478294783aa5428e088403ad27fa52efaa4e' THEN
    RAISE EXCEPTION 'Baseline drift: create_booking_card_whatsapp';
  END IF;
  IF (SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'='crm_private.lifecycle_whatsapp_send_ready(p_client_id uuid, p_artist_id uuid, p_purpose text)') IS DISTINCT FROM '063b4f269cd78f5d9dacde42a74cb0e210b077370acd5362b15c46505dce16c8' THEN
    RAISE EXCEPTION 'Baseline drift: lifecycle_whatsapp_send_ready';
  END IF;
  IF (SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'='crm_private.queue_lifecycle_whatsapp_job(p_job_id uuid)') IS DISTINCT FROM '386235eb5794c95864d0add053a0f6a93ed7884406143d03b7eaf0d337ec8614' THEN
    RAISE EXCEPTION 'Baseline drift: queue_lifecycle_whatsapp_job';
  END IF;
  IF (SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'='public.service_resolve_whatsapp_booking_card_payload(p_outbox_id uuid, p_worker_id text)') IS DISTINCT FROM '19665a78bd95b379ecd552f1ca00faf1875a17be7d3700f78661bb1cecc2ea0c' THEN
    RAISE EXCEPTION 'Baseline drift: service_resolve_whatsapp_booking_card_payload';
  END IF;
  IF (SELECT encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')'='public.service_resolve_whatsapp_lifecycle_payload(p_outbox_id uuid, p_worker_id text)') IS DISTINCT FROM 'b4c0fd8a164a42f8c6dab472fde4896157a16f7091788567cdce42a98ccf702e' THEN
    RAISE EXCEPTION 'Baseline drift: service_resolve_whatsapp_lifecycle_payload';
  END IF;
END;
$guard$;

CREATE OR REPLACE FUNCTION crm_private.create_booking_card_whatsapp(p_booking_card_id uuid, p_confirm_token text, p_reschedule_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_card crm_private.booking_cards%rowtype;
  v_settings crm_private.booking_card_artist_settings%rowtype;
  v_client public.clients%rowtype;
  v_artist public.artists%rowtype;
  v_phone text;
  v_contact_wa_id text;
  v_integration_key text;
  v_integration_count integer;
  v_conversation public.communication_conversations%rowtype;
  v_conversation_id uuid;
  v_message_id uuid;
  v_template_name text;
  v_first_name text;
  v_date text;
  v_time text;
  v_body text;
  v_parameters jsonb;
  v_deposit text;
  v_remaining text;
  v_group record;
  v_grouped boolean := false;
begin
  if p_booking_card_id is null
     or coalesce(p_confirm_token, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_reschedule_token, '') !~ '^[0-9a-f]{64}$'
     or p_confirm_token = p_reschedule_token then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking-card-whatsapp:' || p_booking_card_id::text, 0)
  );

  select p.communication_message_id
    into v_message_id
  from crm_private.booking_card_whatsapp_payloads p
  where p.booking_card_id = p_booking_card_id;

  if found then
    return v_message_id;
  end if;

  select b.* into v_card
  from crm_private.booking_cards b
  where b.id = p_booking_card_id
    and b.superseded_at is null;

  if not found then
    return null;
  end if;

  select s.* into v_settings
  from crm_private.booking_card_artist_settings s
  where s.artist_id = v_card.artist_id
    and s.whatsapp_enabled;

  if not found then
    return null;
  end if;

  select c.* into v_client
  from public.clients c
  where c.id = v_card.client_id
    and c.archived_at is null;

  select a.* into v_artist
  from public.artists a
  where a.id = v_card.artist_id
    and a.is_active;

  if v_client.id is null or v_artist.id is null then
    return null;
  end if;

  if crm_private.client_send_block_reason(
    v_card.client_id,
    'whatsapp'::public.message_template_channel,
    'service'::public.message_classification
  ) is not null then
    return null;
  end if;

  v_phone := crm_private.normalize_whatsapp_phone(v_client.phone);
  if v_phone is null or v_phone !~ '^\+[0-9]{6,20}$' then
    return null;
  end if;
  v_contact_wa_id := substring(v_phone from 2);

  select count(*), min(i.integration_key)
    into v_integration_count, v_integration_key
  from public.artist_integrations i
  where i.artist_id = v_card.artist_id
    and i.integration_type = 'whatsapp'::public.artist_integration_type
    and i.provider = 'meta_cloud_api'
    and i.is_enabled;

  if v_integration_count <> 1 or v_integration_key is null then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(v_card.artist_id::text || ':whatsapp:' || v_contact_wa_id, 0)
  );

  select c.* into v_conversation
  from public.communication_conversations c
  where c.artist_id = v_card.artist_id
    and c.channel = 'whatsapp'::public.communication_channel
    and c.external_contact_id = v_contact_wa_id
  for update;

  if found then
    if v_conversation.state <> 'open'::public.communication_conversation_state
       or (v_conversation.client_id is not null
           and v_conversation.client_id <> v_card.client_id) then
      return null;
    end if;

    update public.communication_conversations c
    set client_id = coalesce(c.client_id, v_card.client_id),
        enquiry_id = coalesce(c.enquiry_id, v_card.enquiry_id),
        link_state = 'linked'::public.communication_link_state,
        integration_key = v_integration_key,
        updated_at = now()
    where c.id = v_conversation.id
    returning c.id into v_conversation_id;
  else
    insert into public.communication_conversations (
      artist_id,
      channel,
      integration_key,
      external_contact_id,
      client_id,
      enquiry_id,
      link_state,
      state
    ) values (
      v_card.artist_id,
      'whatsapp'::public.communication_channel,
      v_integration_key,
      v_contact_wa_id,
      v_card.client_id,
      v_card.enquiry_id,
      'linked'::public.communication_link_state,
      'open'::public.communication_conversation_state
    )
    returning id into v_conversation_id;
  end if;

  v_first_name := split_part(btrim(v_client.full_name), ' ', 1);
  if nullif(v_first_name, '') is null then
    return null;
  end if;

  v_date := to_char(
    v_card.start_at at time zone v_card.timezone,
    'FMDay, FMDD FMMonth YYYY'
  );
  v_time := to_char(v_card.start_at at time zone v_card.timezone, 'HH24:MI');
  select * into v_group from crm_private.booking_group_card_summary(v_card.id);
  v_grouped := found and v_group.session_count > 1;
  if v_grouped then v_date := v_group.dates_compact; v_time := v_group.times_compact; end if;

  if v_card.card_kind = 'tattoo_deposit_paid' then
    v_template_name := v_settings.whatsapp_tattoo_template_name;
    v_deposit := crm_private.booking_card_money(case when v_grouped then v_group.total_deposit else v_card.deposit_paid end, v_card.currency);
    v_remaining := crm_private.booking_card_money(case when v_grouped then v_group.total_remaining else v_card.remaining_balance end, v_card.currency);
    -- Reviewed v2 is headerless and has two static URL buttons. Meta
    -- expects exactly six text parameters, without an artist-name parameter.
    v_parameters := case when v_template_name in ('booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4')
      then jsonb_build_array(v_first_name,v_date,v_time,v_deposit,
                            'Remaining balance on the day',v_remaining)
      else jsonb_build_array(v_first_name,v_artist.display_name,v_date,
                             v_time,v_deposit,v_remaining) end;
    v_body :=
      case when v_grouped then 'Your ' || v_group.session_count || ' tattoo sessions are booked. ' else 'Your tattoo session is booked. ' end
      || 'Deposit paid: ' || v_deposit
      || '. Remaining balance: ' || v_remaining || '.'
      || case when v_template_name in ('booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4')
           then ' A little note: cash payment is preferred, if that''s convenient for you. Thank you!'
           else '' end;
  elsif v_card.card_kind = 'consultation_booked' then
    v_template_name := case when v_card.appointment_type = 'video_consultation'::public.appointment_type
      then v_settings.whatsapp_video_template_name
      else v_settings.whatsapp_consultation_template_name end;
    if v_card.appointment_type = 'video_consultation'::public.appointment_type
       and v_settings.whatsapp_video_template_status is distinct from 'APPROVED' then
      return null;
    end if;
    v_parameters := case when v_template_name in (
      'booking_card_consultation_v2','booking_card_consultation_v3','booking_card_consultation_v4',
      'booking_card_video_consultation_v2')
      then jsonb_build_array(v_first_name,v_date,v_time)
      else jsonb_build_array(v_first_name,v_artist.display_name,v_date,v_time)
    end;
    v_body := case when v_card.appointment_type = 'video_consultation'::public.appointment_type then 'Your video consultation is booked.' else 'Your consultation is booked.' end;
  else
    return null;
  end if;

  if v_template_name is null or v_template_name not in
    ('booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4',
     'booking_card_consultation_v2',
     'booking_card_consultation_v3','booking_card_consultation_v4','booking_card_video_consultation_v2') then
    return null; -- fail closed for third-person legacy v1
  end if;
  -- Block only Vladimir's in-person v2, whose static Meta URL leads to
  -- the tattoo-session studio. Correct Gmail booking still goes out.
  if v_card.artist_id='a1111111-1111-4111-8111-111111111111'::uuid
     and v_card.card_kind='consultation_booked'
     and v_card.appointment_type='in_person_consultation'::public.appointment_type
     and v_template_name='booking_card_consultation_v2' then
    return null;
  end if;
  if v_template_name in ('booking_card_tattoo_cash_v4','booking_card_consultation_v4')
     and v_card.artist_id is distinct from 'a1111111-1111-4111-8111-111111111111'::uuid then return null; end if;
  -- A reviewed template must remain Meta-approved for this exact artist
  -- and matching purpose, even if a separate settings poll drifts.
  if v_template_name in (
    'booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4',
    'booking_card_consultation_v2',
    'booking_card_consultation_v3','booking_card_consultation_v4','booking_card_video_consultation_v2'
  ) and not exists (
    select 1 from crm_private.whatsapp_template_proposals p
    where p.artist_id=v_card.artist_id and p.template_name=v_template_name
      and p.kind=case
        when v_template_name='booking_card_tattoo_v2' then 'booking_tattoo'
        when v_template_name='booking_card_tattoo_cash_v3' then 'booking_tattoo_cash'
        when v_template_name='booking_card_tattoo_cash_v4' then 'booking_tattoo_cash_clean'
        when v_template_name='booking_card_consultation_v2' then 'booking_consultation'
        when v_template_name='booking_card_consultation_v3' then 'booking_consultation_directions'
        when v_template_name='booking_card_consultation_v4' then 'booking_consultation_clean'
        else 'booking_video' end
      and p.template_language=v_settings.whatsapp_template_language
      and p.approval_status='APPROVED' and p.provider_template_id is not null
      and p.verified_at>now()-interval '24 hours'
  ) then return null; end if;

  insert into public.communication_messages (
    conversation_id,
    artist_id,
    channel,
    direction,
    origin,
    status,
    message_type,
    body,
    created_by
  ) values (
    v_conversation_id,
    v_card.artist_id,
    'whatsapp'::public.communication_channel,
    'outbound'::public.communication_direction,
    'automation'::public.communication_origin,
    'queued'::public.communication_status,
    'template',
    v_body,
    null
  )
  returning id into v_message_id;

  insert into crm_private.booking_card_whatsapp_payloads (
    booking_card_id,
    communication_message_id,
    template_name,
    template_language,
    body_parameters,
    location_name,
    location_address,
    location_latitude,
    location_longitude,
    confirm_payload,
    reschedule_payload
  ) values (
    v_card.id,
    v_message_id,
    v_template_name,
    v_settings.whatsapp_template_language,
    v_parameters,
    v_settings.studio_name,
    v_settings.studio_address,
    v_settings.location_latitude,
    v_settings.location_longitude,
    'booking_action:' || p_confirm_token,
    'booking_action:' || p_reschedule_token
  );

  update public.communication_conversations c
  set last_message_at = now(),
      last_outbound_at = now(),
      updated_at = now()
  where c.id = v_conversation_id;

  return v_message_id;
end;
$function$;

CREATE OR REPLACE FUNCTION crm_private.lifecycle_whatsapp_send_ready(p_client_id uuid, p_artist_id uuid, p_purpose text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  select coalesce(
    crm_private.client_send_block_reason(p_client_id,'whatsapp','service') is null
    and exists (
      select 1 from crm_private.lifecycle_whatsapp_delivery_gates g
      join crm_private.lifecycle_whatsapp_template_registry t
        on t.artist_id=g.artist_id and t.purpose=p_purpose
      where g.artist_id=p_artist_id and g.enabled
        and t.approval_status='APPROVED'
        and t.provider_template_id is not null
        and t.verified_at>now()-interval '24 hours'
        -- Explicit first-person allowlist. Old Meta v1 identities
        -- cannot become active when a dormant WABA is connected later.
        and (
          (t.purpose='session_reminder_72h' and t.template_name in
            ('vishar_lifecycle_reminder_72h_v3','vishar_lifecycle_reminder_72h_v4','vishar_lifecycle_reminder_72h_v5'))
          or (t.purpose='session_reminder_24h' and t.template_name in
            ('vishar_lifecycle_reminder_24h_v3','vishar_lifecycle_reminder_24h_v4',
                             'vishar_lifecycle_reminder_24h_v5'))
          or (t.purpose='consultation_reminder' and t.template_name in
            ('vishar_lifecycle_consultation_v3','vishar_lifecycle_consultation_v4',
             'vishar_lifecycle_consultation_v5','vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7'))
          or (t.purpose='post_session_aftercare'
              and t.template_name='vishar_lifecycle_aftercare_v2')
          or (t.purpose='post_session_checkin'
              and t.template_name='vishar_lifecycle_checkin_v2')
        )
    ) and exists (
      select 1 from public.communication_conversations c
      join public.artist_integrations i
        on i.artist_id=c.artist_id
       and i.integration_key=c.integration_key
      where c.client_id=p_client_id and c.artist_id=p_artist_id
        and c.channel='whatsapp' and c.state='open' and c.link_state='linked'
        and i.integration_type='whatsapp' and i.provider='meta_cloud_api'
        and i.is_enabled
    ),false);
$function$;

CREATE OR REPLACE FUNCTION crm_private.queue_lifecycle_whatsapp_job(p_job_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  j public.automation_jobs%rowtype;
  s public.sessions%rowtype;
  a public.artists%rowtype;
  t crm_private.lifecycle_whatsapp_template_registry%rowtype;
  conv public.communication_conversations%rowtype;
  v_conversation_id uuid;
  v_active_route_count integer;
  v_members jsonb;
  v_first text;
  v_dates text;
  v_url text;
  v_address text;
  v_map_url text;
  v_action_base text;
  v_params jsonb;
  v_message_id uuid;
  v_token text;
  v_reschedule_token text;
  v_cancel_token text;
  v_outbox_id uuid;
  v_body text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'lifecycle WhatsApp enqueue is backend-only' using errcode='42501';
  end if;
  select * into j from public.automation_jobs where id=p_job_id for update;
  if not found or j.status<>'pending' or j.message_purpose not in
    ('session_reminder_72h','session_reminder_24h',
     'post_session_aftercare','post_session_checkin',
     'consultation_reminder') then return 'skipped'; end if;
  select * into s from public.sessions where id=j.session_id and artist_id=j.artist_id;
  select * into a from public.artists where id=j.artist_id and is_active;
  -- Meta's day-one template has a fixed approved body. Never replay it as a
  -- friendly follow-up; a dedicated reminder needs separate Meta approval.
  if j.message_purpose='post_session_aftercare'
     and crm_private.lifecycle_aftercare_followup(s.id) then
    return 'unavailable';
  end if;
  if s.id is null or a.id is null
     or crm_private.lifecycle_block_disposition(j.id) not in ('eligible','unmanaged')
  then return 'pending'; end if;
  -- A template can be approved while this artist's rollout is still off.
  -- Keep a near-due job pending rather than changing its channel or losing
  -- it permanently. An overdue message becomes an actionable failed job
  -- instead of being back-sent to a client days later.
  if not exists (
    select 1 from crm_private.lifecycle_whatsapp_delivery_gates g
    where g.artist_id=j.artist_id and g.enabled
  ) then
    if j.scheduled_at<now()-interval '15 minutes' then
      update public.automation_jobs set status='failed',
        attempt_count=attempt_count+1,
        last_error_category='integration_unavailable' where id=j.id;
      return 'failed';
    end if;
    return 'pending';
  end if;
  if crm_private.client_send_block_reason(s.client_id,'whatsapp','service') is not null then
    update public.automation_jobs set status='cancelled',cancelled_at=now(),
      last_error_category='client_blocked' where id=j.id;
    return 'blocked';
  end if;
  select * into t from crm_private.lifecycle_whatsapp_template_registry
  where artist_id=j.artist_id and purpose=j.message_purpose
    and approval_status='APPROVED' and provider_template_id is not null
    and verified_at>now()-interval '24 hours';
  if not found then
    update public.automation_jobs set status='failed',attempt_count=attempt_count+1,
      last_error_category='integration_unavailable' where id=j.id;
    return 'failed';
  end if;

  if t.template_name='vishar_lifecycle_consultation_v7'
     and j.artist_id is distinct from 'a1111111-1111-4111-8111-111111111111'::uuid then
    return 'unavailable';
  end if;
  -- A video consultation must never use the in-person directions URL.
  if j.message_purpose='consultation_reminder'
     and s.appointment_type='video_consultation'
     and t.template_name in ('vishar_lifecycle_consultation_v5',
                              'vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7') then
    if not exists (
      select 1 from crm_private.whatsapp_template_proposals prop
      where prop.artist_id=j.artist_id
        and prop.kind=case when t.template_name='vishar_lifecycle_consultation_v7'
          then 'reminder_consultation_video_clean' else 'reminder_consultation_video' end
        and prop.template_name=case when t.template_name='vishar_lifecycle_consultation_v7'
          then 'vishar_lifecycle_consultation_video_v2' else 'vishar_lifecycle_consultation_video_v1' end
        and prop.template_language=t.template_language
        and prop.approval_status='APPROVED'
        and prop.provider_template_id is not null
        and prop.verified_at>now()-interval '24 hours'
    ) then
      update public.automation_jobs set status='failed',
        attempt_count=attempt_count+1,
        last_error_category='integration_unavailable' where id=j.id;
      return 'failed';
    end if;
    t.template_name:=case when t.template_name='vishar_lifecycle_consultation_v7'
      then 'vishar_lifecycle_consultation_video_v2' else 'vishar_lifecycle_consultation_video_v1' end;
  end if;

  select c.id into v_conversation_id
  from public.communication_conversations c
  where c.client_id=s.client_id and c.artist_id=j.artist_id
    and c.channel='whatsapp' and c.link_state='linked' and c.state='open'
  order by c.last_message_at desc nulls last,c.created_at desc,c.id
  limit 1;
  select * into conv from public.communication_conversations c
  where c.id=v_conversation_id and c.artist_id=j.artist_id
    and c.client_id=s.client_id and c.channel='whatsapp'
    and c.link_state='linked' and c.state='open'
  for update;
  if not found then
    update public.automation_jobs set status='failed',attempt_count=attempt_count+1,
      last_error_category='destination_unavailable' where id=j.id;
    return 'failed';
  end if;

  select count(*) into v_active_route_count
  from public.artist_integrations i
  where i.artist_id=j.artist_id and i.integration_type='whatsapp'
    and i.provider='meta_cloud_api' and i.is_enabled
    and i.integration_key=conv.integration_key;
  if v_active_route_count<>1 then
    update public.automation_jobs set status='failed',attempt_count=attempt_count+1,
      last_error_category='integration_unavailable' where id=j.id;
    return 'failed';
  end if;

  select nullif(split_part(btrim(c.full_name),' ',1),'') into v_first
  from public.clients c where c.id=s.client_id and c.archived_at is null;
  v_members:=case when j.message_purpose='consultation_reminder'
    then jsonb_build_array(jsonb_build_object(
      'id',s.id,'version',s.calendar_version,'start',s.start_at,
      'end',s.end_at,'actual_end',s.actual_end_at,'status',s.status))
    else crm_private.lifecycle_email_members(s.id,j.message_purpose) end;
  if v_first is null or jsonb_array_length(v_members)=0 then
    update public.automation_jobs set status='failed',attempt_count=attempt_count+1,
      last_error_category='destination_unavailable' where id=j.id;
    return 'failed';
  end if;
  if j.message_purpose in ('session_reminder_72h','session_reminder_24h') then
    select string_agg(
      to_char(b.start_at at time zone a.timezone,'FMDD FMMonth YYYY HH24:MI'),
      ', ' order by b.start_at,b.session_id
    ) into v_dates from crm_private.session_lifecycle_block(s.id) b;
    if nullif(v_dates,'') is null or char_length(v_dates)>1024 then
      raise exception 'invalid grouped lifecycle dates' using errcode='23514';
    end if;
    v_params:=jsonb_build_array(v_first,a.display_name,v_dates);
    if j.message_purpose='session_reminder_72h'
       and t.template_name in ('vishar_lifecycle_reminder_72h_v3',
                               'vishar_lifecycle_reminder_72h_v4','vishar_lifecycle_reminder_72h_v5') then
      select max(x.raw_token) filter (where x.action='confirm_attendance'),
             max(x.raw_token) filter (where x.action='request_reschedule')
        into v_token,v_reschedule_token
      from crm_private.issue_appointment_client_actions(s.id) x;
      if v_token is null or v_reschedule_token is null
         or v_token=v_reschedule_token then
        raise exception '72h action capability unavailable' using errcode='23514';
      end if;
      perform crm_private.register_lifecycle_confirmation(v_token,s.id);
      v_params:=jsonb_build_array(v_first,v_dates,
        'booking_action:'||v_token,'booking_action:'||v_reschedule_token);
    end if;
    if j.message_purpose='session_reminder_24h' then
      if t.template_name in ('vishar_lifecycle_reminder_24h_v3',
                             'vishar_lifecycle_reminder_24h_v4',
                             'vishar_lifecycle_reminder_24h_v5') then
        select max(x.raw_token) filter (where x.action='request_reschedule')
          into v_reschedule_token
        from crm_private.issue_appointment_client_actions(s.id) x;
        if v_reschedule_token is null then
          raise exception '24h reschedule capability unavailable' using errcode='23514';
        end if;
        v_params:=jsonb_build_array(v_first,
          to_char(s.start_at at time zone a.timezone,'HH24:MI'),
          'booking_action:'||v_reschedule_token);
      else
      select nullif(btrim(c.studio_address),''),
             nullif(btrim(c.studio_map_url),''),
             nullif(btrim(c.client_action_base_url),'')
        into v_address,v_map_url,v_action_base
      from crm_private.booking_card_artist_settings c
      where c.artist_id=j.artist_id
        and (c.appointment_start_from is null or s.start_at>=c.appointment_start_from)
      limit 1;
      if v_address is null then
        raise exception 'lifecycle studio address unavailable' using errcode='23514';
      end if;
      -- Meta 24h body parameter {{4}} carries both the street address and
      -- its Google Maps link. The approved template text/arity are unchanged.
      v_address:=crm_private.lifecycle_whatsapp_location_with_map(v_address,v_map_url);
      -- One token confirms the whole current block; all capability writes
      -- roll back atomically if the WhatsApp outbox cannot be queued.
      select max(x.raw_token) filter (where x.action='confirm_attendance'),
             max(x.raw_token) filter (where x.action='request_reschedule'),
             max(x.raw_token) filter (where x.action='cancel')
      into v_token,v_reschedule_token,v_cancel_token
      from crm_private.issue_appointment_client_actions(s.id) x;
      if v_token is null or v_reschedule_token is null or v_cancel_token is null then
        raise exception 'lifecycle confirmation capability unavailable' using errcode='23514';
      end if;
      perform crm_private.register_lifecycle_confirmation(v_token,s.id);
      v_url:=crm_private.lifecycle_whatsapp_confirmation_url(v_action_base,v_token);
      if nullif(v_url,'') is null or v_url !~ '^https://' or char_length(v_url)>1024 then
        raise exception 'lifecycle confirmation URL unavailable' using errcode='23514';
      end if;
      v_params:=v_params||jsonb_build_array(v_address,v_url);
      end if;
    end if;
  elsif j.message_purpose='consultation_reminder' then
    if s.appointment_type not in ('in_person_consultation','video_consultation') then
      raise exception 'consultation type mismatch' using errcode='23514';
    end if;
    v_dates:=to_char(s.start_at at time zone a.timezone,
                     'FMDay, FMDD FMMonth YYYY HH24:MI');
    if s.appointment_type='in_person_consultation' then
      -- In-person WhatsApp consultation reminders must use the same
      -- current studio as in-person consultation Gmail reminders.
      -- Tattoo-session cards/reminders keep their own artist settings.
      select nullif(concat_ws(', ',nullif(btrim(loc.studio_name),''),
                                     nullif(btrim(loc.studio_address),'')),''),
             nullif(btrim(loc.studio_map_url),'')
        into v_address,v_map_url
      from crm_private.consultation_email_location() loc;
      select nullif(btrim(c.client_action_base_url),'') into v_action_base
      from crm_private.booking_card_artist_settings c
      where c.artist_id=j.artist_id
        and (c.appointment_start_from is null or s.start_at>=c.appointment_start_from)
      limit 1;
      -- Only in-person consultations receive a map; video calls keep the
      -- existing 'no studio visit' parameter and approved template.
      if t.template_name not in ('vishar_lifecycle_consultation_v5',
                               'vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7') then
        v_address:=crm_private.lifecycle_whatsapp_location_with_map(v_address,v_map_url);
      end if;
    else
      v_address:='Video consultation: no studio visit';
      select nullif(btrim(c.client_action_base_url),'') into v_action_base
      from crm_private.booking_card_artist_settings c
      where c.artist_id=j.artist_id
        and (c.appointment_start_from is null or s.start_at>=c.appointment_start_from)
      limit 1;
    end if;
    if t.template_name in ('vishar_lifecycle_consultation_v5',
                           'vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7',
                           'vishar_lifecycle_consultation_video_v1','vishar_lifecycle_consultation_video_v2') then
      -- These appointments were confirmed on booking; only reschedule.
      select max(x.raw_token) filter (where x.action='request_reschedule')
        into v_reschedule_token
      from crm_private.issue_appointment_client_actions(s.id) x;
      if v_reschedule_token is null or nullif(v_address,'') is null then
        raise exception 'consultation reschedule unavailable' using errcode='23514';
      end if;
      v_params:=jsonb_build_array(
        v_first,v_dates,v_address,'booking_action:'||v_reschedule_token);
    else
      select max(x.raw_token) filter (where x.action='confirm_attendance'),
             max(x.raw_token) filter (where x.action='request_reschedule'),
             max(x.raw_token) filter (where x.action='cancel')
        into v_token,v_reschedule_token,v_cancel_token
      from crm_private.issue_appointment_client_actions(s.id) x;
      if v_token is null or v_reschedule_token is null or v_cancel_token is null then
        raise exception 'consultation action capability unavailable' using errcode='23514';
      end if;
      v_url:=crm_private.lifecycle_whatsapp_confirmation_url(v_action_base,v_token);
      if v_url is null or v_url !~ '^https://' or char_length(v_url)>1024
         or nullif(v_address,'') is null then
        raise exception 'consultation parameters unavailable' using errcode='23514';
      end if;
      if t.template_name in ('vishar_lifecycle_consultation_v3',
                             'vishar_lifecycle_consultation_v4') then
        v_params:=jsonb_build_array(
          v_first,v_dates,v_address,
          'booking_action:'||v_token,'booking_action:'||v_reschedule_token);
      else
        v_params:=jsonb_build_array(v_first,a.display_name,v_dates,v_address,v_url);
      end if;
    end if;
  else
    select substring(tmpl.body from 'https://[a-z0-9.-]+/aftercare/')
      into v_url
    from public.message_templates tmpl
    join public.artists at on at.id=j.artist_id
    where tmpl.workspace_id=at.workspace_id
      and (tmpl.artist_id=at.id or tmpl.artist_id is null)
      and tmpl.purpose='post_session_aftercare' and tmpl.channel='email'
      and tmpl.locale=j.message_locale and tmpl.status='active'
    order by (tmpl.artist_id is not null) desc,tmpl.version desc,tmpl.id
    limit 1;
    if v_url is null then
      raise exception 'approved aftercare URL unavailable' using errcode='23514';
    end if;
    if (j.message_purpose='post_session_aftercare'
         and t.template_name='vishar_lifecycle_aftercare_v2')
       or (j.message_purpose='post_session_checkin'
         and t.template_name='vishar_lifecycle_checkin_v2') then
      v_params:=jsonb_build_array(v_first);
    else
      v_params:=jsonb_build_array(v_first,a.display_name,v_url);
    end if;
  end if;

  if exists (select 1 from crm_private.lifecycle_whatsapp_payloads p
    where p.automation_job_id=j.id) then
    return 'skipped';
  end if;

  begin
    v_body:='Automatic tattoo appointment update ('||j.message_purpose||')';
    insert into public.communication_messages(
      conversation_id,artist_id,channel,direction,origin,status,
      message_type,body,created_by)
    values(conv.id,j.artist_id,'whatsapp','outbound','automation',
      'queued','template',v_body,null)
    returning id into v_message_id;
    insert into crm_private.lifecycle_whatsapp_payloads(
      automation_job_id,communication_message_id,artist_id,session_id,
      purpose,template_name,template_language,body_parameters,members
    ) values (
      j.id,v_message_id,j.artist_id,s.id,
      j.message_purpose,t.template_name,t.template_language,
      v_params,v_members
    );
    insert into public.integration_outbox(
      kind,dedupe_key,payload,artist_id,client_id,enquiry_id,
      project_id,session_id,communication_message_id)
    values('whatsapp_message','whatsapp:lifecycle:'||j.id::text,
      jsonb_build_object('communication_message_id',v_message_id),
      j.artist_id,s.client_id,s.enquiry_id,s.project_id,null,v_message_id)
    on conflict(dedupe_key) do nothing returning id into v_outbox_id;
    if v_outbox_id is null then
      raise exception 'lifecycle WhatsApp outbox collision' using errcode='23514';
    end if;
    update public.automation_jobs set status='completed',completed_at=now(),
      attempt_count=attempt_count+1,last_error_category='none'
    where id=j.id;
    perform crm_private.log_artist_activity(
      j.artist_id,'whatsapp.lifecycle_queued','system',null,
      s.client_id,s.enquiry_id,s.project_id,s.id,null,
      jsonb_build_object('automation_job_id',j.id,
        'communication_message_id',v_message_id,'purpose',j.message_purpose)
    );
  exception when others then
    -- Subtransaction rolls back minted confirmation tokens, message and
    -- outbox; one visible retryable failure remains, never a partial send.
    update public.automation_jobs set status='failed',attempt_count=attempt_count+1,
      last_error_category='unknown' where id=j.id;
    return 'failed';
  end;
  return 'queued';
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_resolve_whatsapp_booking_card_payload(p_outbox_id uuid, p_worker_id text)
 RETURNS TABLE(is_booking_card boolean, booking_card_id uuid, communication_message_id uuid, artist_id uuid, template_name text, template_language text, body_parameters jsonb, location_name text, location_address text, location_latitude numeric, location_longitude numeric, confirm_payload text, reschedule_payload text, delivery_allowed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
  if not crm_private.is_service_backend() then
    raise exception 'WhatsApp booking card resolution is backend-only'
      using errcode = '42501';
  end if;
  if p_outbox_id is null
     or coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'valid WhatsApp lease identity is required'
      using errcode = '22023';
  end if;

  return query
  select
    m.message_type = 'template' as is_booking_card,
    p.booking_card_id,
    m.id,
    o.artist_id,
    p.template_name,
    p.template_language,
    p.body_parameters,
    p.location_name,
    p.location_address,
    p.location_latitude,
    p.location_longitude,
    p.confirm_payload,
    p.reschedule_payload,
    case
      when m.message_type <> 'template' then true
      else (
        p.booking_card_id is not null
        and b.superseded_at is null
        and crm_private.booking_group_card_valid(b.id)
        and b.artist_id = o.artist_id
        and b.client_id is not distinct from o.client_id
        and s.status = 'confirmed'::public.session_status
        and s.calendar_version = b.calendar_version
        and s.start_at > now()
        and not (b.artist_id='a1111111-1111-4111-8111-111111111111'::uuid
          and b.card_kind='consultation_booked'
          and b.appointment_type='in_person_consultation'::public.appointment_type
          and p.template_name='booking_card_consultation_v2')
        and m.status = 'queued'::public.communication_status
        and p.template_name in
          ('booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4',
           'booking_card_consultation_v2',
           'booking_card_consultation_v3','booking_card_consultation_v4','booking_card_video_consultation_v2')
        and (p.template_name not in ('booking_card_tattoo_cash_v4','booking_card_consultation_v4')
          or b.artist_id='a1111111-1111-4111-8111-111111111111'::uuid)
        and (p.template_name not in ('booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4','booking_card_consultation_v4')
          or exists (select 1 from crm_private.whatsapp_template_proposals proposal
             where proposal.artist_id=b.artist_id
               and proposal.kind=case p.template_name
                 when 'booking_card_tattoo_cash_v4' then 'booking_tattoo_cash_clean'
                 when 'booking_card_consultation_v4' then 'booking_consultation_clean'
                 else 'booking_tattoo_cash' end
               and proposal.template_name=p.template_name
               and proposal.template_language=p.template_language
               and proposal.approval_status='APPROVED'
               and proposal.provider_template_id ~ '^[0-9]{5,32}$'
               and proposal.verified_at>now()-interval '24 hours'))
        and settings.whatsapp_enabled
        and settings.whatsapp_template_language = p.template_language
        and (
          (b.card_kind = 'tattoo_deposit_paid'
            and settings.whatsapp_tattoo_template_name = p.template_name)
          or
          (b.card_kind = 'consultation_booked'
            and b.appointment_type = 'in_person_consultation'::public.appointment_type
            and settings.whatsapp_consultation_template_name = p.template_name)
          or
          (b.card_kind = 'consultation_booked'
            and b.appointment_type = 'video_consultation'::public.appointment_type
            and settings.whatsapp_video_template_name = p.template_name
            and settings.whatsapp_video_template_status = 'APPROVED')
        )
      )
    end as delivery_allowed
  from public.integration_outbox o
  join public.communication_messages m
    on m.id = o.communication_message_id
  left join crm_private.booking_card_whatsapp_payloads p
    on p.communication_message_id = m.id
  left join crm_private.booking_cards b
    on b.id = p.booking_card_id
  left join public.sessions s
    on s.id = b.session_id
  left join crm_private.booking_card_artist_settings settings
    on settings.artist_id = b.artist_id
  where o.id = p_outbox_id
    and o.kind = 'whatsapp_message'::public.outbox_kind
    and o.status = 'leased'::public.outbox_status
    and o.leased_by = p_worker_id
    and o.lease_expires_at > now()
    and m.artist_id = o.artist_id
    and m.channel = 'whatsapp'::public.communication_channel;
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_resolve_whatsapp_lifecycle_payload(p_outbox_id uuid, p_worker_id text)
 RETURNS TABLE(is_lifecycle boolean, communication_message_id uuid, artist_id uuid, template_name text, template_language text, purpose text, body_parameters jsonb, delivery_allowed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
 if not crm_private.is_service_backend() then
   raise exception 'lifecycle WhatsApp resolution is backend-only' using errcode='42501';
 end if;
 if p_outbox_id is null or coalesce(p_worker_id,'') !~ '^[a-z][a-z0-9_-]{2,127}$' then
   raise exception 'valid WhatsApp worker lease is required' using errcode='22023';
 end if;
 return query
 select (p.automation_job_id is not null or h.communication_message_id is not null),m.id,o.artist_id,
   coalesce(p.template_name,h.template_name),
   coalesce(p.template_language,h.template_language),
   coalesce(p.purpose,case when h.communication_message_id is not null then 'healing_check' end),
   coalesce(p.body_parameters,h.body_parameters),
   coalesce(case when h.communication_message_id is not null then (
     -- Artist-initiated healing question (specs/google-review-request):
     -- no automation job or lifecycle rollout gate; the artist pressed Ask.
     m.message_type='template'
     and m.status='queued'::public.communication_status
     and m.artist_id=o.artist_id
     and o.client_id=h.client_id
     and rr.artist_id=o.artist_id and rr.client_id=h.client_id
     and rr.state='healing_asked' and rr.healing_message_id=m.id
     and exists (select 1 from public.clients cl
       where cl.id=h.client_id and cl.archived_at is null)
     and crm_private.client_send_block_reason(h.client_id,'whatsapp','service') is null
     -- The same suppressions that hide a healing suggestion.
     and not exists (
       select 1 from public.communication_suppressions cs
       where cs.client_id=h.client_id and cs.is_active
         and cs.reason in ('unsubscribed','complained','blocked','manual')
     )
     and exists (
       select 1 from public.communication_conversations c
       where c.id=m.conversation_id and c.client_id=h.client_id
         and c.artist_id=o.artist_id and c.channel='whatsapp'
         and c.state='open' and c.link_state='linked'
     )
     and crm_private.healing_check_template_ready(o.artist_id,h.template_name,h.template_language)
   ) else (
     p.automation_job_id is not null
     and exists (
       select 1 from crm_private.lifecycle_whatsapp_delivery_gates g
       where g.artist_id=o.artist_id and g.enabled
     )
     and m.message_type='template'
     and m.status='queued'::public.communication_status
     and m.artist_id=o.artist_id
     and o.client_id=s.client_id
     and j.id=p.automation_job_id and j.artist_id=o.artist_id
     and j.status='completed'::public.automation_job_status
     and j.message_purpose=p.purpose
     and (
       (p.purpose='session_reminder_72h' and p.template_name in
         ('vishar_lifecycle_reminder_72h_v3','vishar_lifecycle_reminder_72h_v4','vishar_lifecycle_reminder_72h_v5'))
       or (p.purpose='session_reminder_24h' and p.template_name in
         ('vishar_lifecycle_reminder_24h_v3','vishar_lifecycle_reminder_24h_v4',
                             'vishar_lifecycle_reminder_24h_v5'))
       or (p.purpose='consultation_reminder' and p.template_name in
         ('vishar_lifecycle_consultation_v3','vishar_lifecycle_consultation_v4',
          'vishar_lifecycle_consultation_v5','vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7',
          'vishar_lifecycle_consultation_video_v1','vishar_lifecycle_consultation_video_v2'))
       or (p.purpose='post_session_aftercare' and p.template_name='vishar_lifecycle_aftercare_v2')
       or (p.purpose='post_session_checkin' and p.template_name='vishar_lifecycle_checkin_v2')
     )
     and (p.template_name not in ('vishar_lifecycle_consultation_v7','vishar_lifecycle_consultation_video_v2')
       or (o.artist_id='a1111111-1111-4111-8111-111111111111'::uuid
         and ((p.template_name='vishar_lifecycle_consultation_v7' and s.appointment_type='in_person_consultation')
           or (p.template_name='vishar_lifecycle_consultation_video_v2' and s.appointment_type='video_consultation'))))
     and j.session_id=p.session_id
     and s.artist_id=o.artist_id
     and ((p.purpose='consultation_reminder'
            and s.appointment_type in ('in_person_consultation','video_consultation'))
         or (p.purpose<>'consultation_reminder'
            and s.appointment_type in ('tattoo_session','touch_up')))
     and (
       (p.purpose in ('session_reminder_72h','session_reminder_24h','consultation_reminder')
         and s.status='confirmed'::public.session_status and s.start_at>now())
       or
       (p.purpose in ('post_session_aftercare','post_session_checkin')
         and s.status='completed'::public.session_status)
     )
     and p.members=(case when p.purpose='consultation_reminder'
       then jsonb_build_array(jsonb_build_object(
         'id',s.id,'version',s.calendar_version,'start',s.start_at,
         'end',s.end_at,'actual_end',s.actual_end_at,'status',s.status))
       else crm_private.lifecycle_email_members(p.session_id,p.purpose) end)
     and crm_private.client_send_block_reason(s.client_id,'whatsapp','service') is null
     and crm_private.lifecycle_selected_channel(s.client_id,o.artist_id)='whatsapp'
     and exists (
       select 1 from public.communication_conversations c
       where c.id=m.conversation_id and c.client_id=s.client_id
         and c.artist_id=o.artist_id and c.channel='whatsapp'
         and c.state='open' and c.link_state='linked'
     )
     and (
       exists (
         select 1 from crm_private.lifecycle_whatsapp_template_registry t
         where t.artist_id=o.artist_id and t.purpose=p.purpose
           and t.template_name=p.template_name
           and t.template_language=p.template_language
           and t.approval_status='APPROVED'
           and t.provider_template_id is not null
           and t.verified_at>now()-interval '24 hours'
       )
       or (
         p.purpose='consultation_reminder'
         and s.appointment_type='video_consultation'
         and p.template_name in ('vishar_lifecycle_consultation_video_v1','vishar_lifecycle_consultation_video_v2')
         and exists (
           select 1 from crm_private.lifecycle_whatsapp_template_registry t
           where t.artist_id=o.artist_id and t.purpose=p.purpose
             and ((p.template_name='vishar_lifecycle_consultation_video_v1'
               and t.template_name in ('vishar_lifecycle_consultation_v5','vishar_lifecycle_consultation_v6'))
               or (p.template_name='vishar_lifecycle_consultation_video_v2'
               and t.template_name='vishar_lifecycle_consultation_v7'))
             and t.approval_status='APPROVED'
             and t.verified_at>now()-interval '24 hours'
         )
         and exists (
           select 1 from crm_private.whatsapp_template_proposals prop
           where prop.artist_id=o.artist_id
             and prop.kind=case p.template_name when 'vishar_lifecycle_consultation_video_v2'
               then 'reminder_consultation_video_clean' else 'reminder_consultation_video' end
             and prop.template_name=p.template_name
             and prop.template_language=p.template_language
             and prop.approval_status='APPROVED'
             and prop.provider_template_id is not null
             and prop.verified_at>now()-interval '24 hours'
         )
       )
     )
   ) end,false) as delivery_allowed
 from public.integration_outbox o
 join public.communication_messages m on m.id=o.communication_message_id
 left join crm_private.lifecycle_whatsapp_payloads p
   on p.communication_message_id=m.id and p.artist_id=o.artist_id
 left join crm_private.healing_check_whatsapp_payloads h
   on h.communication_message_id=m.id and h.artist_id=o.artist_id
 left join public.review_requests rr on rr.id=h.review_request_id
 left join public.automation_jobs j on j.id=p.automation_job_id
 left join public.sessions s on s.id=p.session_id
 where o.id=p_outbox_id
   and o.kind='whatsapp_message'::public.outbox_kind
   and o.status='leased'::public.outbox_status
   and o.leased_by=p_worker_id and o.lease_expires_at>now()
   and m.artist_id=o.artist_id;
end;
$function$;

CREATE OR REPLACE FUNCTION crm_private.activate_clean_whatsapp_client_copy(p_artist_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
DECLARE
 v_settings crm_private.booking_card_artist_settings%rowtype;
 v_registry crm_private.lifecycle_whatsapp_template_registry%rowtype;
 v_candidate crm_private.whatsapp_template_proposals%rowtype;
 v_approvals integer;
BEGIN
 IF p_artist_id IS DISTINCT FROM 'a1111111-1111-4111-8111-111111111111'::uuid
    OR NOT EXISTS (SELECT 1 FROM public.artists a
                   WHERE a.id=p_artist_id AND a.slug='vladimir' AND a.is_active) THEN
   RAISE EXCEPTION 'Only Vladimir clean WhatsApp templates may be promoted'
     USING errcode='42501';
 END IF;

 LOCK TABLE crm_private.booking_card_artist_settings,
   crm_private.lifecycle_whatsapp_template_registry,
   crm_private.whatsapp_template_proposals,
   public.integration_outbox IN SHARE ROW EXCLUSIVE MODE;

 SELECT * INTO STRICT v_settings FROM crm_private.booking_card_artist_settings s
 WHERE s.artist_id=p_artist_id AND s.whatsapp_enabled
   AND s.whatsapp_template_language='en_GB'
   AND s.whatsapp_tattoo_template_status='APPROVED'
   AND s.whatsapp_consultation_template_status='APPROVED';
 SELECT * INTO STRICT v_registry FROM crm_private.lifecycle_whatsapp_template_registry r
 WHERE r.artist_id=p_artist_id AND r.purpose='consultation_reminder'
   AND r.template_language='en_GB' AND r.approval_status='APPROVED';

 IF v_settings.whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4'
   AND v_settings.whatsapp_consultation_template_name='booking_card_consultation_v4'
   AND v_registry.template_name='vishar_lifecycle_consultation_v7' THEN
   RETURN 'already_active';
 END IF;
 IF v_settings.whatsapp_tattoo_template_name IS DISTINCT FROM 'booking_card_tattoo_cash_v3'
   OR v_settings.whatsapp_consultation_template_name IS DISTINCT FROM 'booking_card_consultation_v3'
   OR v_registry.template_name IS DISTINCT FROM 'vishar_lifecycle_consultation_v6' THEN
   RAISE EXCEPTION 'Active WhatsApp template identities drifted';
 END IF;

 SELECT count(DISTINCT p.provider_template_id) INTO v_approvals
 FROM crm_private.whatsapp_template_proposals p
 WHERE p.artist_id=p_artist_id
   AND (p.kind,p.template_name) IN (
     ('booking_tattoo_cash_clean','booking_card_tattoo_cash_v4'),
     ('booking_consultation_clean','booking_card_consultation_v4'),
     ('reminder_consultation_clean','vishar_lifecycle_consultation_v7'),
     ('reminder_consultation_video_clean','vishar_lifecycle_consultation_video_v2'))
   AND p.template_language='en_GB' AND p.approval_status='APPROVED'
   AND p.provider_template_id~'^[0-9]{5,32}$'
   AND p.verified_at>now()-interval '24 hours' AND p.last_failure_code IS NULL;
 IF v_approvals<>4 THEN
   RAISE EXCEPTION 'All four clean templates require fresh genuine Meta approval';
 END IF;
 IF EXISTS (
   SELECT 1 FROM crm_private.whatsapp_template_proposals p
   WHERE p.artist_id<>p_artist_id AND p.kind IN ('booking_tattoo_cash_clean',
     'booking_consultation_clean','reminder_consultation_clean','reminder_consultation_video_clean')
 ) THEN RAISE EXCEPTION 'Unexpected cross-artist clean template proposal'; END IF;
 IF (SELECT count(*) FROM crm_private.consultation_email_location() l
       WHERE l.studio_name='Label Tattoo Kensington'
         AND l.studio_address='Unit B, York House, Avonmore Place, London W14 8RL'
         AND l.studio_map_url='https://maps.app.goo.gl/zfTRAJ4MXEHcHf3S6?g_st=ic')<>1
   OR v_settings.studio_name IS DISTINCT FROM 'Label Tattoo Private'
   OR v_settings.studio_address IS DISTINCT FROM '16 Exhibition House, Addison Bridge Place, London W14 8XP' THEN
   RAISE EXCEPTION 'Consultation or tattoo studio location drifted';
 END IF;
 IF EXISTS (SELECT 1 FROM public.integration_outbox o
   WHERE o.artist_id=p_artist_id AND o.kind='whatsapp_message'
     AND o.status IN ('pending','leased')) THEN
   RAISE EXCEPTION 'WhatsApp outbox must drain before clean template promotion';
 END IF;

 SELECT * INTO STRICT v_candidate FROM crm_private.whatsapp_template_proposals p
 WHERE p.artist_id=p_artist_id AND p.kind='reminder_consultation_clean'
   AND p.template_name='vishar_lifecycle_consultation_v7'
   AND p.approval_status='APPROVED' AND p.verified_at>now()-interval '24 hours';

 UPDATE crm_private.booking_card_artist_settings
 SET whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4',
     whatsapp_consultation_template_name='booking_card_consultation_v4',
     whatsapp_template_checked_at=now(),updated_at=now()
 WHERE artist_id=p_artist_id
   AND whatsapp_tattoo_template_name='booking_card_tattoo_cash_v3'
   AND whatsapp_consultation_template_name='booking_card_consultation_v3';
 IF NOT FOUND THEN RAISE EXCEPTION 'Booking template promotion lost race'; END IF;

 UPDATE crm_private.lifecycle_whatsapp_template_registry
 SET template_name=v_candidate.template_name,template_language=v_candidate.template_language,
     provider_template_id=v_candidate.provider_template_id,approval_status=v_candidate.approval_status,
     verified_at=v_candidate.verified_at,updated_at=now()
 WHERE artist_id=p_artist_id AND purpose='consultation_reminder'
   AND template_name='vishar_lifecycle_consultation_v6';
 IF NOT FOUND THEN RAISE EXCEPTION 'Consultation reminder promotion lost race'; END IF;
 RETURN 'activated';
END;
$function$;

REVOKE ALL ON FUNCTION crm_private.activate_clean_whatsapp_client_copy(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $apply$
DECLARE v_result text;
BEGIN
  -- Clean CI has no real artist sessions. It tests the helper with rollback-only fixtures.
  IF NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.artist_id='a1111111-1111-4111-8111-111111111111'::uuid) THEN RETURN; END IF;
  v_result:=crm_private.activate_clean_whatsapp_client_copy('a1111111-1111-4111-8111-111111111111'::uuid);
  IF v_result NOT IN ('activated','already_active') THEN RAISE EXCEPTION 'Unexpected clean WhatsApp activation: %',v_result; END IF;
END;
$apply$;
