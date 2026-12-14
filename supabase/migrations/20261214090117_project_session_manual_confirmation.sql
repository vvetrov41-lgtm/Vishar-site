-- #1629 follow-up to integrated 20261214021117 (review #1631 P2).
-- The existing project-session entrypoints already authorize the operator,
-- artist and scheduling slot. Mint authority only for a newly confirmed
-- session after the default price is persisted, or a real status transition.
-- No new public surface, activation, backfill, or provider configuration.
DO $patch$
DECLARE
  v_source text := pg_get_functiondef('public.schedule_session(uuid,timestamptz,timestamptz,public.session_status,text)'::regprocedure);
  v_before text := $old$  perform crm_private.apply_new_session_default_price((v_result ->> 'session_id')::uuid, v_artist_id);
  return v_result;$old$;
  v_after text := $new$  perform crm_private.apply_new_session_default_price((v_result ->> 'session_id')::uuid, v_artist_id);
  IF p_status='confirmed' THEN
    PERFORM crm_private.mark_manual_tattoo_booking_confirmation((v_result ->> 'session_id')::uuid);
  END IF;
  return v_result;$new$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'project schedule manual confirmation patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE
  v_source text := pg_get_functiondef('public.set_session_status(uuid,public.session_status)'::regprocedure);
  v_decl text := '  v_type public.appointment_type;';
  v_before text := '  return crm_private.legacy_set_session_status(p_session_id, p_status);';
  v_after text := $new$  v_result := crm_private.legacy_set_session_status(p_session_id, p_status);
  IF p_status='confirmed' AND v_type='tattoo_session' AND v_result->>'changed'='true' THEN
    PERFORM crm_private.mark_manual_tattoo_booking_confirmation(p_session_id);
  END IF;
  return v_result;$new$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_decl,''))<>length(v_decl)
     OR length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'project status manual confirmation patch drift';
  END IF;
  EXECUTE replace(replace(v_source,v_decl,v_decl||E'\n  v_result jsonb;'),v_before,v_after);
END;
$patch$;
