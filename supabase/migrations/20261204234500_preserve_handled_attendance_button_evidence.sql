-- Preserve evidence of handled WhatsApp attendance buttons after session state changes.
-- Only an exact transaction-time match with a consumed confirmation token in the same client/artist/enquiry scope qualifies.
CREATE OR REPLACE FUNCTION crm_private.inbound_message_handled_by_booking(p_message_id uuid)
RETURNS timestamp with time zone
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  WITH msg AS (
    SELECT m.id, m.message_type, m.created_at AS recorded_at,
           c.artist_id, c.client_id, c.enquiry_id, c.channel,
           coalesce(m.provider_timestamp, m.created_at) AS at
    FROM public.communication_messages m
    JOIN public.communication_conversations c ON c.id = m.conversation_id
    WHERE m.id = p_message_id
      AND m.direction = 'inbound'
      AND c.client_id IS NOT NULL
  ), evidence AS (
    SELECT crm_private.appointment_confirmed_at(s.id) AS confirmed_at,
           msg.at, msg.recorded_at, msg.message_type,
           s.client_response, s.client_response_at,
           crm_private.studio_outbound_capture_started_at(msg.artist_id, msg.channel) AS capture_at
    FROM msg
    JOIN public.sessions s
      ON s.artist_id = msg.artist_id AND s.client_id = msg.client_id
    WHERE s.status = 'confirmed' AND s.cancelled_at IS NULL
      AND (msg.enquiry_id IS NULL
           OR s.enquiry_id = msg.enquiry_id
           OR EXISTS (
             SELECT 1 FROM public.projects p
             WHERE p.id = s.project_id AND p.enquiry_id = msg.enquiry_id
           ))
  )
  , historical_confirmation AS (
    SELECT t.consumed_at AS handled_at
    FROM msg
    JOIN public.sessions s
      ON s.artist_id = msg.artist_id AND s.client_id = msg.client_id
    JOIN crm_private.appointment_client_action_tokens t ON t.session_id = s.id
    WHERE msg.channel = 'whatsapp'
      AND msg.message_type = 'button'
      AND t.action = 'confirm_attendance'
      AND t.consumed_at = msg.recorded_at
      AND t.invalidated_at IS NULL
      AND (msg.enquiry_id IS NULL
           OR s.enquiry_id = msg.enquiry_id
           OR EXISTS (
             SELECT 1 FROM public.projects p
             WHERE p.id = s.project_id AND p.enquiry_id = msg.enquiry_id
           ))
  ), handled AS (
  SELECT CASE
    -- Meta's appointment-confirmation button is recorded at exactly the same
    -- transaction time as sessions.client_response_at. It is an action, not
    -- a customer message that requires an artist's reply.
    -- Do not suppress unrelated buttons, including reschedule requests.
    WHEN e.message_type = 'button'
     AND e.client_response = 'attendance_confirmed'
     AND e.client_response_at = e.recorded_at
    THEN e.client_response_at
    WHEN e.confirmed_at >= e.at THEN e.confirmed_at
    WHEN e.capture_at IS NOT NULL AND e.at < e.capture_at
    THEN greatest(e.confirmed_at, e.at)
  END AS handled_at
  FROM evidence e
  UNION ALL
  SELECT handled_at FROM historical_confirmation
  )
  SELECT min(handled_at) FROM handled;
$function$;
