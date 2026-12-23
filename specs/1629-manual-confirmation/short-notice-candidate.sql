-- #1629: 72-hour jobs may run after the nominal three-day window.
-- The actual appointment date/time is authoritative, not the job name.
-- Only newly rendered email copy changes; historical messages and approved
-- provider templates are untouched.
DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.execute_client_lifecycle_job(uuid)'::regprocedure);
  v_before text:=$old$      insert into public.email_messages (
        status, artist_id, client_id, enquiry_id, project_id,$old$;
  v_after text:=$new$      if v_job.message_purpose='session_reminder_72h' then
        v_subject := replace(replace(v_subject,'Your tattoo session in three days','Your upcoming tattoo session'),
          'Our tattoo session in three days','Our upcoming tattoo session');
        v_body := replace(replace(v_body,'is coming up in three days.','is coming up.'),
          'is in 72 hours, on','is scheduled for');
        v_body := replace(v_body,
          'Please remember that your deposit is non-refundable if you cancel within 72 hours of your appointment.',
          'If you have paid a deposit, it is non-refundable if you cancel within 72 hours of your appointment.');
      end if;

$new$||v_before;
BEGIN
  IF length(v_source)-length(replace(v_source,v_before,''))<>length(v_before) THEN
    RAISE EXCEPTION 'short notice email materialization patch drift';
  END IF;
  EXECUTE replace(v_source,v_before,v_after);
END;
$patch$;

DO $patch$
DECLARE
  v_source text:=pg_get_functiondef('crm_private.render_approved_lifecycle_email_html(uuid,text,text)'::regprocedure);
  v_title text:=$old$    v_title := 'Your tattoo session is coming up in three days';$old$;
  v_description text:=$old$    v_description := 'Please remember that your deposit is non-refundable if you cancel within 72 hours of your appointment.';$old$;
BEGIN
  IF length(v_source)-length(replace(v_source,v_title,''))<>length(v_title)
     OR length(v_source)-length(replace(v_source,v_description,''))<>length(v_description) THEN
    RAISE EXCEPTION 'short notice HTML rendering patch drift';
  END IF;
  EXECUTE replace(replace(v_source,v_title,
    $new$    v_title := 'Your upcoming tattoo session';$new$),v_description,
    $new$    v_description := 'If you have paid a deposit, it is non-refundable if you cancel within 72 hours of your appointment.';$new$);
END;
$patch$;
