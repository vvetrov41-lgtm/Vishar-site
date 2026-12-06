-- One atomic, not-yet-released feature migration. Install the per-date
-- renderers before enabling the grouped manual receipt RPCs.

-- Snapshot-derived money for each date. Only a valid group anchor can render.
-- No pricing, ledger, delivery, or existing message mutation.
CREATE OR REPLACE FUNCTION crm_private.booking_group_card_money_breakdown(p_card_id uuid)
RETURNS text
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  SELECT string_agg(
    to_char(b.start_at AT TIME ZONE b.timezone, 'FMDD Mon YYYY')
      || ': session price ' || crm_private.booking_card_money(b.session_price,b.currency)
      || ', deposit ' || crm_private.booking_card_money(b.deposit_paid,b.currency)
      || ', due at this session ' || crm_private.booking_card_money(b.remaining_balance,b.currency),
    E'\n' ORDER BY b.start_at,b.id)
  FROM crm_private.booking_card_groups g
  CROSS JOIN LATERAL jsonb_to_recordset(g.member_snapshot) AS m(
    session_id uuid,card_id uuid,calendar_version integer,start_at timestamptz,end_at timestamptz
  )
  JOIN crm_private.booking_cards b ON b.id=m.card_id
  WHERE g.anchor_card_id=p_card_id AND crm_private.booking_group_card_valid(p_card_id)
  GROUP BY g.group_id
  HAVING count(*)=jsonb_array_length(g.member_snapshot)
     AND bool_and(b.session_price IS NOT NULL AND b.deposit_paid IS NOT NULL
       AND b.remaining_balance IS NOT NULL AND b.currency IS NOT NULL);
$function$;

REVOKE ALL ON FUNCTION crm_private.booking_group_card_money_breakdown(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION crm_private.render_booking_card_email(p_booking_card_id uuid, p_confirm_token text, p_reschedule_token text)
 RETURNS TABLE(subject text, body text, html_body text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
DECLARE
  v_card crm_private.booking_cards%rowtype;
  v_settings crm_private.booking_card_artist_settings%rowtype;
  v_client_name text;
  v_artist_name text;
  v_first_name text;
  v_date text;
  v_time text;
  v_when text;
  v_when_html text;
  v_deposit text;
  v_remaining text;
  v_title text;
  v_msg text;
  v_group record;
  v_breakdown text;
  v_grouped boolean := false;
  v_video boolean := false;
  v_arrival_url text;
  v_prep_url text;
  v_money_text text := '';
  v_money_html text := '';
  v_location_text text := '';
  v_location_html text := '';
  v_actions_text text := '';
  v_actions_html text := '';
BEGIN
  -- Retain the existing dispatch contract and fail-closed capability validation,
  -- even though the booked confirmation no longer displays action links.
  IF p_booking_card_id IS NULL
     OR coalesce(p_confirm_token,'') !~ '^[0-9a-f]{64}$'
     OR coalesce(p_reschedule_token,'') !~ '^[0-9a-f]{64}$'
     OR p_confirm_token = p_reschedule_token THEN
    RETURN;
  END IF;

  SELECT b.* INTO v_card
  FROM crm_private.booking_cards b
  WHERE b.id=p_booking_card_id AND b.superseded_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT x.* INTO v_settings
  FROM crm_private.booking_card_artist_settings x
  WHERE x.artist_id=v_card.artist_id AND x.email_enabled;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT c.full_name,a.display_name INTO v_client_name,v_artist_name
  FROM public.clients c
  JOIN public.artists a ON a.id=v_card.artist_id
  WHERE c.id=v_card.client_id AND c.archived_at IS NULL;

  IF NOT FOUND
     OR nullif(btrim(v_client_name),'') IS NULL
     OR nullif(btrim(v_artist_name),'') IS NULL
     OR nullif(btrim(v_settings.client_action_base_url),'') IS NULL
  THEN RETURN; END IF;

  v_arrival_url := v_settings.arrival_guide_url;
  v_prep_url := v_settings.preparation_guide_url;
  IF v_arrival_url IS NULL OR v_arrival_url NOT LIKE 'https://%'
     OR v_prep_url IS NULL OR v_prep_url NOT LIKE 'https://%' THEN
    RETURN; -- No link guessing or unintended public location fallback.
  END IF;

  v_video := v_card.appointment_type='video_consultation'::public.appointment_type;

  IF v_card.card_kind='consultation_booked'
     AND v_card.appointment_type='in_person_consultation'::public.appointment_type THEN
    SELECT l.studio_name,l.studio_address,l.studio_map_url,l.studio_map_url
      INTO v_settings.studio_name,v_settings.studio_address,
           v_settings.studio_map_url,v_arrival_url
    FROM crm_private.consultation_email_location() l;
  END IF;

  -- Use the current artist-scoped location (Exhibition House), not the
  -- legacy consultation_email_location() York House override.

  v_first_name := split_part(btrim(v_client_name),' ',1);
  v_date := to_char(v_card.start_at AT TIME ZONE v_card.timezone,'FMDay, FMDD FMMonth YYYY');
  v_time := to_char(v_card.start_at AT TIME ZONE v_card.timezone,'HH24:MI');
  SELECT * INTO v_group FROM crm_private.booking_group_card_summary(v_card.id);
  v_grouped := FOUND AND v_group.session_count>1;
  v_when := CASE WHEN v_grouped THEN v_group.dates_text ELSE v_date || ' at ' || v_time END;
  v_when_html := replace(crm_private.booking_card_html_escape(v_when),E'\n','<br>');

  IF v_card.card_kind='tattoo_deposit_paid' THEN
    v_title := CASE WHEN v_grouped THEN 'Your tattoo sessions are booked'
                    ELSE 'Your tattoo session is booked' END;
    v_deposit := crm_private.booking_card_money(
      CASE WHEN v_grouped THEN v_group.total_deposit ELSE v_card.deposit_paid END,
      v_card.currency
    );
    v_remaining := crm_private.booking_card_money(
      CASE WHEN v_grouped THEN v_group.total_remaining ELSE v_card.remaining_balance END,
      v_card.currency
    );
    IF v_deposit IS NULL OR v_remaining IS NULL THEN RETURN; END IF;
    v_money_text := E'Deposit received: ' || v_deposit || E'\n'
      || CASE WHEN v_grouped THEN 'Remaining balance across the booked dates: '
              ELSE 'Remaining balance on the day: ' END || v_remaining;
    v_money_html := '<div style="margin:22px 0;padding:18px;border:1px solid #38383a;border-radius:13px;background:#252528;color:#f5f5f7;">'
      || '<div style="margin-bottom:8px;"><strong>Deposit received:</strong> '
      || crm_private.booking_card_html_escape(v_deposit) || '</div>'
      || '<div><strong>'
      || CASE WHEN v_grouped THEN 'Remaining balance across the booked dates:'
              ELSE 'Remaining balance on the day:' END
      || '</strong> ' || crm_private.booking_card_html_escape(v_remaining) || '</div></div>';
    IF v_grouped THEN
      v_breakdown := crm_private.booking_group_card_money_breakdown(v_card.id);
      IF v_breakdown IS NULL THEN RETURN; END IF;
      v_money_text := v_money_text || E'\n\nPayment per session:\n' || v_breakdown;
      v_money_html := v_money_html
        || '<div style="margin:18px 0;color:#f5f5f7;line-height:24px;">'
        || '<strong>Payment per session:</strong><br>'
        || replace(crm_private.booking_card_html_escape(v_breakdown),E'\n','<br>')
        || '</div>';
    END IF;
    IF v_card.artist_id='a1111111-1111-4111-8111-111111111111'::uuid THEN
      v_money_text := v_money_text || E'\nA little note: cash payment is preferred, if that''s convenient for you. Thank you!';
      v_money_html := v_money_html
        || '<p style="font-size:14px;line-height:22px;color:#ddd;">'
        || 'A little note: cash payment is preferred, if that''s convenient for you. Thank you!'
        || '</p>';
    END IF;
    v_msg := E'Everything is confirmed. See you then!\n\nIf you have any questions, just message me here.';
  ELSIF v_card.card_kind='consultation_booked' THEN
    v_title := CASE WHEN v_video THEN 'Your WhatsApp video consultation is booked'
                    ELSE 'Your consultation is booked' END;
    v_msg := CASE WHEN v_video THEN
        E'I\'ll video call you on WhatsApp at the scheduled time.\n\nWe\'ll go through your tattoo ideas and discuss any questions you have.\n\nSpeak soon!'
      ELSE
        E'We\'ll go through your tattoo ideas and discuss the details in person.\n\nSee you then!'
      END;
  ELSE
    RETURN;
  END IF;

  subject := v_title;
  IF NOT v_video THEN
    IF nullif(btrim(v_settings.studio_address),'') IS NULL THEN RETURN; END IF;
    v_location_text := E'Location: ' || v_settings.studio_address || E'\n\n';
    v_location_html := '<div style="padding:16px 0;color:#d3d3d6;font-size:14px;line-height:21px;">'
      || '<strong style="color:#fff;">Location:</strong> '
      || crm_private.booking_card_html_escape(v_settings.studio_address)
      || '</div>';
    v_actions_text := E'Get directions: ' || v_arrival_url;
    v_actions_html := '<a href="' || v_arrival_url
      || '" style="display:block;text-align:center;background:#fff;color:#111;text-decoration:none;border-radius:999px;'
      || 'font-size:14px;font-weight:700;padding:15px 18px;margin:12px 0;">Get directions</a>';
    IF v_card.card_kind='tattoo_deposit_paid' THEN
      v_actions_text := v_actions_text || E'\nHow to prepare: ' || v_prep_url;
      v_actions_html := v_actions_html || '<a href="' || v_prep_url
        || '" style="display:block;text-align:center;color:#f5f5f7;border:1px solid #6c6c71;'
        || 'text-decoration:none;border-radius:999px;font-size:14px;font-weight:700;'
        || 'padding:14px 18px;margin:10px 0;">How to prepare</a>';
    END IF;
  END IF;

  body := 'Hi ' || v_first_name || E',\n\n'
    || v_title || E' for ' || v_when || E'.\n\n'
    || v_location_text
    || CASE WHEN v_money_text<>'' THEN v_money_text || E'\n\n' ELSE '' END
    || v_msg
    || CASE WHEN v_actions_text<>'' THEN E'\n\n' || v_actions_text ELSE '' END;

  html_body := '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1">'
    || '<meta charset="utf-8"></head><body style="margin:0;padding:24px 12px;background:#111113;color:#fff;'
    || 'font-family:Arial,Helvetica,sans-serif;">'
    || '<div style="max-width:560px;margin:0 auto;padding:28px;background:#1b1b1d;border:1px solid #38383b;border-radius:16px;">'
    || '<div style="font-size:12px;font-weight:700;letter-spacing:1.6px;color:#ddd;">'
    || crm_private.booking_card_html_escape(v_artist_name) || ' / TATTOO</div>'
    || '<div style="height:1px;background:#424246;margin:18px 0 24px;"></div>'
    || '<p style="font-size:15px;color:#ddd;line-height:22px;">Hi '
    || crm_private.booking_card_html_escape(v_first_name) || ',</p>'
    || '<h1 style="font-size:25px;font-weight:700;line-height:32px;color:#fff;">'
    || crm_private.booking_card_html_escape(v_title) || '</h1>'
    || '<div style="margin:17px 0;font-size:15px;line-height:24px;color:#eee;">'
    || v_when_html || '</div>'
    || v_location_html || v_money_html
    || '<p style="font-size:15px;line-height:24px;color:#ddd;white-space:pre-line;">'
    || replace(crm_private.booking_card_html_escape(v_msg),E'\n','<br>') || '</p>'
    || v_actions_html
    || '</div></body></html>';

  RETURN NEXT;
END;
$function$;

-- Compact single-line member amounts for bounded provider messages.
-- Each entry keeps date, session price, paid share and individual outstanding.
CREATE OR REPLACE FUNCTION crm_private.booking_group_card_compact_money(p_card_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  SELECT string_agg(
    to_char(b.start_at AT TIME ZONE b.timezone,'FMDD Mon YYYY HH24:MI')
      || '–' || to_char(b.end_at AT TIME ZONE b.timezone,'HH24:MI')
      || ': price ' || crm_private.booking_card_money(b.session_price,b.currency)
      || ', deposit ' || crm_private.booking_card_money(b.deposit_paid,b.currency)
      || ', due ' || crm_private.booking_card_money(b.remaining_balance,b.currency),
    '; ' ORDER BY b.start_at,b.id)
  FROM crm_private.booking_card_groups g
  CROSS JOIN LATERAL jsonb_to_recordset(g.member_snapshot) AS m(card_id uuid)
  JOIN crm_private.booking_cards b ON b.id=m.card_id
  WHERE g.anchor_card_id=p_card_id AND crm_private.booking_group_card_valid(p_card_id)
  GROUP BY g.group_id
  HAVING count(*)=jsonb_array_length(g.member_snapshot)
    AND bool_and(b.session_price IS NOT NULL AND b.deposit_paid IS NOT NULL
      AND b.remaining_balance IS NOT NULL AND b.currency IS NOT NULL);
$function$;
REVOKE ALL ON FUNCTION crm_private.booking_group_card_compact_money(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION crm_private.create_booking_card_instagram(p_booking_card_id uuid, p_confirm_token text, p_reschedule_token text)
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
  v_conversation public.communication_conversations%rowtype;
  v_message_id uuid;
  v_first_name text;
  v_when text;
  v_place text;
  v_money text := '';
  v_headline text;
  v_body text;
  v_text text;
  v_group record;
  v_breakdown text;
  v_grouped boolean := false;
  v_video boolean := false;
begin
  if p_booking_card_id is null
     or coalesce(p_confirm_token, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_reschedule_token, '') !~ '^[0-9a-f]{64}$'
     or p_confirm_token = p_reschedule_token then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking-card-instagram:' || p_booking_card_id::text, 0)
  );

  select p.communication_message_id into v_message_id
  from crm_private.booking_card_instagram_payloads p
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
    and s.instagram_enabled;
  if not found then
    return null;
  end if;

  select c.* into v_client
  from public.clients c
  where c.id = v_card.client_id and c.archived_at is null;
  select a.* into v_artist
  from public.artists a
  where a.id = v_card.artist_id and a.is_active;
  if v_client.id is null or v_artist.id is null then
    return null;
  end if;

  if crm_private.client_send_block_reason(
    v_card.client_id,
    'instagram'::public.message_template_channel,
    'service'::public.message_classification
  ) is not null then
    return null;
  end if;

  v_conversation := crm_private.booking_card_instagram_conversation(v_card.client_id, v_card.artist_id);
  if v_conversation.id is null
     or v_conversation.state <> 'open'::public.communication_conversation_state
     or not crm_private.instagram_window_open(v_conversation) then
    return null;
  end if;

  v_video := v_card.appointment_type = 'video_consultation'::public.appointment_type;
  if v_card.card_kind='consultation_booked' and v_card.appointment_type='in_person_consultation' and v_card.artist_id in ('a1111111-1111-4111-8111-111111111111'::uuid,'a2222222-2222-4222-8222-222222222222'::uuid) then
    select l.studio_name,l.studio_address,l.studio_map_url,l.studio_map_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location() l;
  end if;
  v_first_name := split_part(btrim(v_client.full_name), ' ', 1);
  if nullif(v_first_name, '') is null then
    return null;
  end if;

  v_when := to_char(v_card.start_at at time zone v_card.timezone, 'FMDay, FMDD FMMonth YYYY')
    || ' at ' || to_char(v_card.start_at at time zone v_card.timezone, 'HH24:MI');
  select * into v_group from crm_private.booking_group_card_summary(v_card.id);
  v_grouped := found and v_group.session_count > 1;
  if v_grouped then v_when := v_group.dates_text; end if;
  v_place := btrim(v_settings.studio_name) || E'\n' || btrim(v_settings.studio_address)
    || case when nullif(btrim(coalesce(v_settings.studio_map_url, '')), '') is null
            then '' else E'\n' || btrim(v_settings.studio_map_url) end;

  if v_card.card_kind = 'tattoo_deposit_paid' then
    v_headline := case when v_grouped then 'your ' || v_group.session_count || ' tattoo sessions with me are booked ✓' else 'your tattoo session with me is booked ✓' end;
    v_money := E'\n\nDeposit paid: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_deposit else v_card.deposit_paid end, v_card.currency)
      || E'\nRemaining balance: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_remaining else v_card.remaining_balance end, v_card.currency);
    v_body := case when v_grouped then 'Your ' || v_group.session_count || ' tattoo sessions are booked. ' else 'Your tattoo session is booked. ' end
      || 'Deposit paid: ' || crm_private.booking_card_money(case when v_grouped then v_group.total_deposit else v_card.deposit_paid end, v_card.currency)
      || '. Remaining balance: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_remaining else v_card.remaining_balance end, v_card.currency) || '.';
    if v_grouped then
      v_breakdown := crm_private.booking_group_card_compact_money(v_card.id);
      if v_breakdown is null then return null; end if;
      -- Group breakdown already contains dates and time ranges; avoid repeating them.
      v_when := '';
      v_money := E'\n\nPayment per session: ' || v_breakdown
        || E'\nTotal deposit received: ' || crm_private.booking_card_money(v_group.total_deposit,v_card.currency)
        || E'\nTotal remaining across all dates: ' || crm_private.booking_card_money(v_group.total_remaining,v_card.currency);
      v_body := 'Your ' || v_group.session_count || ' tattoo sessions are booked. '
        || 'Payment per session: ' || v_breakdown
        || '. Total deposit received: ' || crm_private.booking_card_money(v_group.total_deposit,v_card.currency)
        || '. Total remaining across all dates: ' || crm_private.booking_card_money(v_group.total_remaining,v_card.currency) || '.';
    end if;
  elsif v_card.card_kind = 'consultation_booked' then
    v_headline := case when v_video then 'your video consultation with me is booked ✓' else 'your consultation with me is booked ✓' end;
    v_body := case when v_video then 'Your video consultation is booked.' else 'Your consultation is booked.' end;
  else
    return null;
  end if;

  v_text := 'Hi ' || v_first_name || ', ' || v_headline
    || E'\n\n' || v_when
    || case when v_video then E'\nThis is an online consultation. We will agree how to connect before the call.' else E'\n' || v_place end
    || v_money
    || case when v_video then E'\n\nPlease confirm you can join the video call: tap a button or use a link.' else E'\n\nPlease confirm so I know to expect you: tap a button below, or use a link.' end
    || E'\n' || case when v_video then 'Confirm video call: ' when v_grouped then 'Confirm all sessions: ' else 'I''ll be there: ' end || v_settings.client_action_base_url || p_confirm_token
    || E'\nNeed another time: ' || v_settings.client_action_base_url || p_reschedule_token;

  -- Group-only compact copy, preserving all dates, amounts and both actions.
  if v_grouped and char_length(v_text)>1000 then
    v_text := 'Hi ' || v_first_name || ', your ' || v_group.session_count || ' tattoo sessions are booked.'
      || E'\n' || v_place || v_money
      || E'\nConfirm all sessions: ' || v_settings.client_action_base_url || p_confirm_token
      || E'\nNeed another time: ' || v_settings.client_action_base_url || p_reschedule_token;
  end if;

  if char_length(v_text) > 1000 then
    return null;
  end if;

  insert into public.communication_messages (
    conversation_id, artist_id, channel, direction, origin, status,
    message_type, body, created_by
  ) values (
    v_conversation.id, v_card.artist_id,
    'instagram'::public.communication_channel,
    'outbound'::public.communication_direction,
    'automation'::public.communication_origin,
    'queued'::public.communication_status,
    'booking_card', v_body, null
  )
  returning id into v_message_id;

  insert into crm_private.booking_card_instagram_payloads (
    booking_card_id, communication_message_id, message_text,
    confirm_payload, reschedule_payload
  ) values (
    v_card.id, v_message_id, v_text,
    'booking_action:' || p_confirm_token,
    'booking_action:' || p_reschedule_token
  );

  update public.communication_conversations c
  set last_message_at = now(),
      last_outbound_at = now(),
      updated_at = now()
  where c.id = v_conversation.id;

  return v_message_id;
end;
$function$;

CREATE OR REPLACE FUNCTION crm_private.create_booking_card_instagram(p_booking_card_id uuid, p_confirm_token text, p_reschedule_token text, p_cancel_token text)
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
  v_conversation public.communication_conversations%rowtype;
  v_message_id uuid;
  v_first_name text;
  v_when text;
  v_place text;
  v_money text := '';
  v_headline text;
  v_body text;
  v_text text;
  v_group record;
  v_breakdown text;
  v_grouped boolean := false;
  v_video boolean := false;
begin
  if p_booking_card_id is null
     or coalesce(p_confirm_token, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_reschedule_token, '') !~ '^[0-9a-f]{64}$'
     or coalesce(p_cancel_token,'') !~ '^[0-9a-f]{64}$'
     or p_cancel_token IN (p_confirm_token,p_reschedule_token)
     or p_confirm_token = p_reschedule_token then
    return null;
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('booking-card-instagram:' || p_booking_card_id::text, 0)
  );

  select p.communication_message_id into v_message_id
  from crm_private.booking_card_instagram_payloads p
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
    and s.instagram_enabled;
  if not found then
    return null;
  end if;

  select c.* into v_client
  from public.clients c
  where c.id = v_card.client_id and c.archived_at is null;
  select a.* into v_artist
  from public.artists a
  where a.id = v_card.artist_id and a.is_active;
  if v_client.id is null or v_artist.id is null then
    return null;
  end if;

  if crm_private.client_send_block_reason(
    v_card.client_id,
    'instagram'::public.message_template_channel,
    'service'::public.message_classification
  ) is not null then
    return null;
  end if;

  v_conversation := crm_private.booking_card_instagram_conversation(v_card.client_id, v_card.artist_id);
  if v_conversation.id is null
     or v_conversation.state <> 'open'::public.communication_conversation_state
     or not crm_private.instagram_window_open(v_conversation) then
    return null;
  end if;

  v_video := v_card.appointment_type = 'video_consultation'::public.appointment_type;
  if v_card.card_kind='consultation_booked' and v_card.appointment_type='in_person_consultation' and v_card.artist_id in ('a1111111-1111-4111-8111-111111111111'::uuid,'a2222222-2222-4222-8222-222222222222'::uuid) then
    select l.studio_name,l.studio_address,l.studio_map_url,l.studio_map_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location() l;
  end if;
  v_first_name := split_part(btrim(v_client.full_name), ' ', 1);
  if nullif(v_first_name, '') is null then
    return null;
  end if;

  v_when := to_char(v_card.start_at at time zone v_card.timezone, 'FMDay, FMDD FMMonth YYYY')
    || ' at ' || to_char(v_card.start_at at time zone v_card.timezone, 'HH24:MI');
  select * into v_group from crm_private.booking_group_card_summary(v_card.id);
  v_grouped := found and v_group.session_count > 1;
  if v_grouped then v_when := v_group.dates_text; end if;
  v_place := btrim(v_settings.studio_name) || E'\n' || btrim(v_settings.studio_address)
    || case when nullif(btrim(coalesce(v_settings.studio_map_url, '')), '') is null
            then '' else E'\n' || btrim(v_settings.studio_map_url) end;

  if v_card.card_kind = 'tattoo_deposit_paid' then
    v_headline := case when v_grouped then 'your ' || v_group.session_count || ' tattoo sessions with me are booked ✓' else 'your tattoo session with me is booked ✓' end;
    v_money := E'\n\nDeposit paid: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_deposit else v_card.deposit_paid end, v_card.currency)
      || E'\nRemaining balance on the day: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_remaining else v_card.remaining_balance end, v_card.currency);
    v_body := case when v_grouped then 'Your ' || v_group.session_count || ' tattoo sessions are booked. ' else 'Your tattoo session is booked. ' end
      || 'Deposit paid: ' || crm_private.booking_card_money(case when v_grouped then v_group.total_deposit else v_card.deposit_paid end, v_card.currency)
      || '. Remaining balance on the day: '
      || crm_private.booking_card_money(case when v_grouped then v_group.total_remaining else v_card.remaining_balance end, v_card.currency) || '.';
    if v_grouped then
      v_breakdown := crm_private.booking_group_card_compact_money(v_card.id);
      if v_breakdown is null then return null; end if;
      -- Group breakdown already contains dates and time ranges; avoid repeating them.
      v_when := '';
      v_money := E'\n\nPayment per session: ' || v_breakdown
        || E'\nTotal deposit received: ' || crm_private.booking_card_money(v_group.total_deposit,v_card.currency)
        || E'\nTotal remaining across all dates: ' || crm_private.booking_card_money(v_group.total_remaining,v_card.currency);
      v_body := 'Your ' || v_group.session_count || ' tattoo sessions are booked. '
        || 'Payment per session: ' || v_breakdown
        || '. Total deposit received: ' || crm_private.booking_card_money(v_group.total_deposit,v_card.currency)
        || '. Total remaining across all dates: ' || crm_private.booking_card_money(v_group.total_remaining,v_card.currency) || '.';
    end if;
  elsif v_card.card_kind = 'consultation_booked' then
    v_headline := case when v_video then 'your video consultation with me is booked ✓' else 'your consultation with me is booked ✓' end;
    v_body := case when v_video then 'Your video consultation is booked.' else 'Your consultation is booked.' end;
  else
    return null;
  end if;

  v_text := 'Hi ' || v_first_name || ', ' || v_headline
    || E'\n\n' || v_when
    || case when v_video then E'\nThis is an online consultation. We will agree how to connect before the call.' else E'\n' || v_place end
    || v_money
    || case when v_video then E'\n\nPlease confirm you can join the video call: tap a button or use a link.' else E'\n\nPlease confirm so I know to expect you: tap a button below, or use a link.' end
    || E'\n' || case when v_video then 'Confirm video call: ' when v_grouped then 'Confirm all sessions: ' else 'I''ll be there: ' end || v_settings.client_action_base_url || p_confirm_token
    || E'\nNeed another time: ' || v_settings.client_action_base_url || p_reschedule_token
    || E'\nCancel booking: ' || v_settings.client_action_base_url || p_cancel_token
    || case when not v_video and v_settings.arrival_guide_url is not null
      then E'\nGet directions: ' || v_settings.arrival_guide_url else '' end
    || case when not v_video and v_settings.preparation_guide_url is not null
      then E'\nHow to prepare: ' || v_settings.preparation_guide_url else '' end;

  -- The arrival guide already supplies directions. For a group, avoid
  -- duplicating the long map URL and preserve all action/guide links.
  if v_grouped and char_length(v_text)>1000 then
    v_text := 'Hi ' || v_first_name || ', your ' || v_group.session_count || ' tattoo sessions are booked.'
      || E'\n' || btrim(v_settings.studio_name) || E'\n' || btrim(v_settings.studio_address)
      || case when v_settings.arrival_guide_url is null
            and nullif(btrim(coalesce(v_settings.studio_map_url,'')), '') is not null
          then E'\n' || btrim(v_settings.studio_map_url) else '' end
      || v_money
      || E'\nConfirm all sessions: ' || v_settings.client_action_base_url || p_confirm_token
      || E'\nNeed another time: ' || v_settings.client_action_base_url || p_reschedule_token
      || E'\nCancel booking: ' || v_settings.client_action_base_url || p_cancel_token
      || case when v_settings.arrival_guide_url is not null
          then E'\nGet directions: ' || v_settings.arrival_guide_url else '' end
      || case when v_settings.preparation_guide_url is not null
          then E'\nHow to prepare: ' || v_settings.preparation_guide_url else '' end;
  end if;

  if char_length(v_text) > 1000 then
    return null;
  end if;

  insert into public.communication_messages (
    conversation_id, artist_id, channel, direction, origin, status,
    message_type, body, created_by
  ) values (
    v_conversation.id, v_card.artist_id,
    'instagram'::public.communication_channel,
    'outbound'::public.communication_direction,
    'automation'::public.communication_origin,
    'queued'::public.communication_status,
    'booking_card', v_body, null
  )
  returning id into v_message_id;

  insert into crm_private.booking_card_instagram_payloads (
    booking_card_id, communication_message_id, message_text,
    confirm_payload, reschedule_payload, cancel_payload
  ) values (
    v_card.id, v_message_id, v_text,
    'booking_action:' || p_confirm_token,
    'booking_action:' || p_reschedule_token,
    'booking_action:' || p_cancel_token
  );

  update public.communication_conversations c
  set last_message_at = now(),
      last_outbound_at = now(),
      updated_at = now()
  where c.id = v_conversation.id;

  return v_message_id;
end;
$function$;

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
  v_breakdown text;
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
    if v_grouped then
      v_breakdown := crm_private.booking_group_card_compact_money(v_card.id);
      if v_breakdown is null then return null; end if;
      -- Existing approved six-parameter templates only. Single-line text,
      -- no new template identity or provider approval bypass.
      v_remaining := v_remaining || ' total; per session: ' || v_breakdown;
      if v_template_name not in ('booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4')
         or char_length(v_first_name || v_date || v_time || v_deposit || v_remaining)>600
         or v_remaining ~ E'[\n\r\t]' then
        return null;
      end if;
    end if;
    -- Reviewed v2 is headerless and has two static URL buttons. Meta
    -- expects exactly six text parameters, without an artist-name parameter.
    v_parameters := case when v_template_name in ('booking_card_tattoo_v2','booking_card_tattoo_cash_v3','booking_card_tattoo_cash_v4')
      then jsonb_build_array(v_first_name,v_date,v_time,v_deposit,
                            case when v_grouped then 'Total remaining across all dates' else 'Remaining balance on the day' end,v_remaining)
      else jsonb_build_array(v_first_name,v_artist.display_name,v_date,
                             v_time,v_deposit,v_remaining) end;
    v_body :=
      case when v_grouped then 'Your ' || v_group.session_count || ' tattoo sessions are booked. ' else 'Your tattoo session is booked. ' end
      || 'Deposit paid: ' || v_deposit
      || case when v_grouped then '. Total remaining across all dates: ' else '. Remaining balance: ' end || v_remaining || '.'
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

-- Draft: one received transfer, explicit session allocations, canonical ledger.
-- Preserve all policy-created groups. Manual receipts are not payment requests
-- sent to a provider, and must not claim a policy version they did not use.
ALTER TABLE public.session_deposit_groups
  ADD COLUMN allocation_source text NOT NULL DEFAULT 'policy',
  ALTER COLUMN policy_id DROP NOT NULL,
  ALTER COLUMN policy_version DROP NOT NULL,
  ADD CONSTRAINT session_deposit_groups_allocation_source_check CHECK (
    (allocation_source='policy' AND policy_id IS NOT NULL AND policy_version IS NOT NULL)
    OR (allocation_source='manual_receipt' AND policy_id IS NULL AND policy_version IS NULL)
  );

CREATE OR REPLACE FUNCTION public.record_grouped_session_deposit_receipt(
  p_request_id uuid,
  p_allocations jsonb,
  p_amount numeric,
  p_method text,
  p_occurred_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, crm_private
AS $function$
DECLARE
  v_ids uuid[];
  v_normalized jsonb;
  v_sum numeric;
  v_first public.sessions%rowtype;
  v_session public.sessions%rowtype;
  v_project public.projects%rowtype;
  v_group public.session_deposit_groups%rowtype;
  v_request public.payment_requests%rowtype;
  v_transaction public.payment_transactions%rowtype;
  v_member record;
  v_finance jsonb;
  v_receipt jsonb;
  v_when timestamptz := coalesce(p_occurred_at,now());
  v_note text := 'grouped_session_receipt_' || p_method;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_request_id IS NULL
     OR p_method IS NULL OR p_method NOT IN ('cash','bank_transfer','card','studio_direct','other')
     OR p_amount IS NULL OR NOT (p_amount BETWEEN 0.01 AND 100000)
     OR p_amount<>round(p_amount,2) OR NOT isfinite(v_when) OR v_when>clock_timestamp()
     OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid grouped receipt details' USING errcode='22023';
  END IF;
  IF jsonb_array_length(p_allocations) NOT BETWEEN 2 AND 12 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_allocations) a
    WHERE jsonb_typeof(a) IS DISTINCT FROM 'object'
      OR jsonb_typeof(a->'session_id') IS DISTINCT FROM 'string'
      OR jsonb_typeof(a->'amount') IS DISTINCT FROM 'number'
  ) THEN
    RAISE EXCEPTION 'provide 2 to 12 explicit session allocations' USING errcode='22023';
  END IF;

  SELECT array_agg(x.session_id ORDER BY x.session_id),
         jsonb_agg(jsonb_build_object('session_id',x.session_id,'amount',round(x.amount,2)) ORDER BY x.session_id),
         sum(x.amount)
    INTO v_ids,v_normalized,v_sum
  FROM jsonb_to_recordset(p_allocations) x(session_id uuid,amount numeric)
  WHERE x.session_id IS NOT NULL AND x.amount BETWEEN 0.01 AND 100000 AND x.amount=round(x.amount,2);

  IF cardinality(v_ids) IS DISTINCT FROM jsonb_array_length(p_allocations)
     OR cardinality(v_ids) IS DISTINCT FROM (SELECT count(DISTINCT id)::int FROM unnest(v_ids) id)
     OR v_sum IS DISTINCT FROM p_amount THEN
    RAISE EXCEPTION 'distinct positive session allocations must add up to the received total' USING errcode='22023';
  END IF;

  -- This namespace is only used by this grouped operation. Canonical
  -- transaction-id locking remains in record_manual_payment after row locks.
  PERFORM pg_advisory_xact_lock(hashtextextended('grouped-manual-receipt:'||p_request_id::text,0));
  SELECT * INTO v_group FROM public.session_deposit_groups WHERE idempotency_key=p_request_id;
  IF FOUND THEN
    PERFORM crm_private.require_artist_access(v_group.artist_id,'manage_finance');
    SELECT * INTO v_request FROM public.payment_requests WHERE id=v_group.payment_request_id;
    SELECT * INTO v_transaction FROM public.payment_transactions WHERE idempotency_key=p_request_id;
    IF v_group.allocation_source<>'manual_receipt'
       OR v_request.policy_snapshot->'allocations' IS DISTINCT FROM v_normalized
       OR v_group.total_amount IS DISTINCT FROM p_amount
       OR v_request.payment_method_code IS DISTINCT FROM p_method
       OR v_transaction.payment_request_id IS DISTINCT FROM v_request.id
       OR v_transaction.transaction_type IS DISTINCT FROM 'manual_payment'
       OR v_transaction.direction IS DISTINCT FROM 'credit'
       OR v_transaction.status IS DISTINCT FROM 'succeeded'
       OR v_transaction.amount IS DISTINCT FROM p_amount
       OR v_transaction.safe_note_code IS DISTINCT FROM v_note
       OR (p_occurred_at IS NOT NULL AND v_transaction.occurred_at IS DISTINCT FROM p_occurred_at) THEN
      RAISE EXCEPTION 'grouped receipt id was reused with different terms' USING errcode='22023';
    END IF;
    RETURN jsonb_build_object('deposit_group_id',v_group.id,'payment_request_id',v_request.id,
      'payment_transaction_id',v_transaction.id,'amount',p_amount,'currency',v_group.currency,
      'session_count',v_group.session_count,'confirmed',true,'replayed',true);
  END IF;

  SELECT * INTO v_first FROM public.sessions WHERE id=v_ids[1];
  IF NOT FOUND THEN RAISE EXCEPTION 'appointment does not exist' USING errcode='23503'; END IF;
  PERFORM crm_private.require_artist_access(v_first.artist_id,'manage_finance');
  PERFORM crm_private.require_active_artist(v_first.artist_id);

  -- Match the existing receipt path: session locks before the project lock.
  -- UUID order matches the existing grouped payment-request path.
  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    SELECT * INTO v_session FROM public.sessions WHERE id=v_member.session_id FOR UPDATE;
    IF NOT FOUND OR v_session.artist_id IS DISTINCT FROM v_first.artist_id
       OR v_session.client_id IS DISTINCT FROM v_first.client_id
       OR v_session.project_id IS NULL OR v_session.project_id IS DISTINCT FROM v_first.project_id THEN
      RAISE EXCEPTION 'grouped receipts require one artist, client and project' USING errcode='22023';
    END IF;
  END LOOP;

  SELECT * INTO v_project FROM public.projects WHERE id=v_first.project_id AND artist_id=v_first.artist_id FOR UPDATE;
  IF NOT FOUND OR v_project.client_id IS DISTINCT FROM v_first.client_id
     OR v_project.archived_at IS NOT NULL OR v_project.status NOT IN ('draft','active','on_hold')
     OR v_project.currency IS DISTINCT FROM 'GBP'
     OR v_project.deposit_status IN ('refunded','forfeited') THEN
    RAISE EXCEPTION 'project cannot receive this grouped GBP deposit' USING errcode='22023';
  END IF;

  -- Never duplicate an unallocated project deposit or its outstanding request.
  IF EXISTS (
    SELECT 1 FROM public.payment_requests r
    WHERE r.project_id=v_project.id AND r.purpose='deposit' AND r.session_id IS NULL
      AND r.status IN ('pending','partially_paid','paid')
      AND NOT EXISTS (SELECT 1 FROM public.session_deposit_groups g WHERE g.payment_request_id=r.id)
  ) OR (v_project.deposit_status='paid' AND coalesce(v_project.deposit_amount,0)>
    coalesce((SELECT sum(r.amount) FROM public.payment_requests r
      WHERE r.project_id=v_project.id AND r.purpose='deposit' AND r.status='paid'
        AND r.currency='GBP'),0)) THEN
    RAISE EXCEPTION 'existing unallocated project deposit needs review' USING errcode='23514';
  END IF;

  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    SELECT * INTO v_session FROM public.sessions WHERE id=v_member.session_id;
    IF v_session.appointment_type<>'tattoo_session' OR v_session.status<>'confirmed'
       OR v_session.start_at<=clock_timestamp() OR v_session.price IS NULL
       OR v_session.currency IS DISTINCT FROM 'GBP' OR v_session.payment_status<>'unpaid'
       OR v_member.amount>v_session.price
       OR EXISTS (SELECT 1 FROM public.session_deposit_group_members m WHERE m.session_id=v_session.id AND m.released_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.payment_requests r WHERE r.session_id=v_session.id
          AND r.purpose='deposit' AND r.status IN ('pending','partially_paid','paid'))
       OR EXISTS (SELECT 1 FROM crm_private.booking_cards b WHERE b.session_id=v_session.id) THEN
      RAISE EXCEPTION 'appointment already covered, not eligible, or has no agreed price' USING errcode='23514';
    END IF;
    v_finance := crm_private.visit_session_finance(v_session.id);
    IF coalesce(v_finance->'warnings','[]'::jsonb)<>'[]'::jsonb
       OR coalesce((v_finance->>'deposit_paid')::numeric,0)<>0
       OR coalesce((v_finance->>'invoiced_paid')::numeric,0)<>0
       OR coalesce((v_finance->>'session_invoice_count')::int,0)<>0 THEN
      RAISE EXCEPTION 'existing session payment or invoice needs review' USING errcode='23514';
    END IF;
  END LOOP;

  -- The origin is the existing manual-session receipt family: it suppresses
  -- the legacy generic deposit email and direct payment trigger. The explicit
  -- scope and group allocation_source distinguish manual grouping from solo
  -- receipts and policy-generated requests. No provider or payment link.
  INSERT INTO public.payment_requests (
    idempotency_key,artist_id,client_id,project_id,purpose,amount,currency,
    policy_snapshot,payment_method_code,created_by
  ) VALUES (
    md5(p_request_id::text||':grouped-session-receipt-request')::uuid,
    v_first.artist_id,v_first.client_id,v_project.id,'deposit',p_amount,'GBP',
    jsonb_build_object('origin','manual_session_receipt','scope','grouped','allocations',v_normalized),
    p_method,auth.uid()
  ) RETURNING * INTO v_request;

  INSERT INTO public.session_deposit_groups (
    artist_id,client_id,project_id,payment_request_id,idempotency_key,currency,
    total_amount,session_count,allocation_source,created_by
  ) VALUES (
    v_first.artist_id,v_first.client_id,v_project.id,v_request.id,p_request_id,'GBP',
    p_amount,cardinality(v_ids),'manual_receipt',auth.uid()
  ) RETURNING * INTO v_group;

  INSERT INTO public.session_deposit_group_members(group_id,session_id,artist_id,amount,currency,duration_minutes)
  SELECT v_group.id,s.id,s.artist_id,x.amount,s.currency,
    ceil(extract(epoch FROM s.end_at-s.start_at)/60)::integer
  FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric)
  JOIN public.sessions s ON s.id=x.session_id;

  -- All members exist before the single immutable credit makes the request
  -- paid. Group-anchor creation can only happen after every member is ready.
  v_receipt := public.record_manual_payment(v_request.id,p_request_id,p_amount,v_when,v_note);

  FOR v_member IN SELECT * FROM jsonb_to_recordset(v_normalized) x(session_id uuid,amount numeric) ORDER BY session_id LOOP
    UPDATE public.sessions SET payment_status=CASE WHEN price=v_member.amount THEN 'paid'::public.payment_status
      ELSE 'deposit_paid'::public.payment_status END
    WHERE id=v_member.session_id AND payment_status='unpaid';
    BEGIN
      PERFORM crm_private.sync_booking_card(v_member.session_id);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'grouped manual deposit booking-card sync failed, sqlstate=%',sqlstate;
    END;
  END LOOP;

  RETURN v_receipt || jsonb_build_object('deposit_group_id',v_group.id,
    'amount',p_amount,'currency','GBP','session_count',cardinality(v_ids),'confirmed',true);
END;
$function$;

REVOKE ALL ON FUNCTION public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  TO authenticated;

-- GPT adapter: derive Artist from the authenticated OAuth context, never the
-- caller. Lock the same receipt key and sessions in the same order as the
-- canonical finance operation, so transfer/replay cannot cross artist scope.
CREATE OR REPLACE FUNCTION public.gpt_record_grouped_session_deposit_receipt(
  p_request_id uuid, p_allocations jsonb, p_amount numeric, p_method text,
  p_occurred_at timestamptz DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
DECLARE
  v_ctx record;
  v_id uuid;
  v_artist uuid;
  v_existing_artist uuid;
BEGIN
  SELECT * INTO v_ctx FROM crm_private.require_gpt_domain_context('finance','manage_finance');
  IF p_request_id IS NULL OR jsonb_typeof(p_allocations) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid grouped receipt details' USING errcode='22023';
  END IF;
  IF jsonb_array_length(p_allocations) NOT BETWEEN 2 AND 12 THEN
    RAISE EXCEPTION 'provide 2 to 12 explicit session allocations' USING errcode='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('grouped-manual-receipt:'||p_request_id::text,0));
  SELECT g.artist_id INTO v_existing_artist FROM public.session_deposit_groups g
    WHERE g.idempotency_key=p_request_id;
  IF FOUND THEN
    PERFORM crm_private.require_gpt_record_artist(v_existing_artist,v_ctx.artist_id,'deposit group');
  END IF;
  FOR v_id IN SELECT DISTINCT a.session_id FROM jsonb_to_recordset(p_allocations) a(session_id uuid) ORDER BY 1 LOOP
    SELECT s.artist_id INTO v_artist FROM public.sessions s WHERE s.id=v_id FOR UPDATE;
    PERFORM crm_private.require_gpt_record_artist(v_artist,v_ctx.artist_id,'session');
  END LOOP;
  RETURN public.record_grouped_session_deposit_receipt(p_request_id,p_allocations,p_amount,p_method,p_occurred_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.gpt_record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.gpt_record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)
  TO authenticated;
