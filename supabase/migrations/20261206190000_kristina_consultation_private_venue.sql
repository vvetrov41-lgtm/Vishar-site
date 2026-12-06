-- #1538. Scope Private consultation directions to Kristina.
-- Keep the legacy no-argument function for Vladimir and the existing provider
-- activation guards. No queue, registry, existing card or client row changes.
CREATE OR REPLACE FUNCTION crm_private.consultation_email_location(p_artist_id uuid)
RETURNS TABLE(studio_name text, studio_address text, studio_map_url text, arrival_guide_url text)
LANGUAGE sql STABLE
SET search_path TO pg_catalog, crm_private
AS $function$
 SELECT s.studio_name, s.studio_address, s.studio_map_url, s.arrival_guide_url
 FROM crm_private.booking_card_artist_settings s
 WHERE p_artist_id='a2222222-2222-4222-8222-222222222222'::uuid AND s.artist_id=p_artist_id
   AND nullif(btrim(s.studio_name),'') IS NOT NULL
   AND nullif(btrim(s.studio_address),'') IS NOT NULL
   AND s.studio_map_url LIKE 'https://%'
   AND s.arrival_guide_url LIKE 'https://%'
 UNION ALL
 SELECT l.studio_name,l.studio_address,l.studio_map_url,l.studio_map_url
 FROM crm_private.consultation_email_location() l
 WHERE p_artist_id IS DISTINCT FROM 'a2222222-2222-4222-8222-222222222222'::uuid;
$function$;
REVOKE ALL ON FUNCTION crm_private.consultation_email_location(uuid)
 FROM PUBLIC, anon, authenticated, service_role;

DO $venue0$
DECLARE
 v_def text := pg_get_functiondef('crm_private.render_booking_card_email(uuid,text,text)'::regprocedure);
 v_old text := $anchor$l.studio_map_url,l.studio_map_url
      INTO v_settings.studio_name,v_settings.studio_address,
           v_settings.studio_map_url,v_arrival_url
    FROM crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$l.studio_map_url,l.arrival_guide_url
      INTO v_settings.studio_name,v_settings.studio_address,
           v_settings.studio_map_url,v_arrival_url
    FROM crm_private.consultation_email_location(v_card.artist_id) l;
    IF NOT FOUND THEN RETURN; END IF;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.render_booking_card_email(uuid,text,text)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue0$;

DO $venue1$
DECLARE
 v_def text := pg_get_functiondef('crm_private.create_booking_card_instagram(uuid,text,text)'::regprocedure);
 v_old text := $anchor$l.studio_map_url,l.studio_map_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$l.studio_map_url,l.arrival_guide_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location(v_card.artist_id) l;
    if not found then return null; end if;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.create_booking_card_instagram(uuid,text,text)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue1$;

DO $venue2$
DECLARE
 v_def text := pg_get_functiondef('crm_private.create_booking_card_instagram(uuid,text,text,text)'::regprocedure);
 v_old text := $anchor$l.studio_map_url,l.studio_map_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$l.studio_map_url,l.arrival_guide_url into v_settings.studio_name,v_settings.studio_address,v_settings.studio_map_url,v_settings.arrival_guide_url
    from crm_private.consultation_email_location(v_card.artist_id) l;
    if not found then return null; end if;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.create_booking_card_instagram(uuid,text,text,text)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue2$;

DO $venue3$
DECLARE
 v_def text := pg_get_functiondef('crm_private.decorate_consultation_reminder_email()'::regprocedure);
 v_old text := $anchor$SELECT l.studio_address,l.studio_map_url INTO v_address,v_arrival
    FROM crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$SELECT l.studio_address,l.arrival_guide_url INTO v_address,v_arrival
    FROM crm_private.consultation_email_location(v_session.artist_id) l;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.decorate_consultation_reminder_email()';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue3$;

DO $venue4$
DECLARE
 v_def text := pg_get_functiondef('crm_private.render_approved_lifecycle_email_html(uuid,text,text)'::regprocedure);
 v_old text := $anchor$SELECT l.studio_address,l.studio_map_url INTO v_settings.studio_address,v_settings.arrival_guide_url
      FROM crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$SELECT l.studio_address,l.arrival_guide_url INTO v_settings.studio_address,v_settings.arrival_guide_url
      FROM crm_private.consultation_email_location(v_row.artist_id) l;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.render_approved_lifecycle_email_html(uuid,text,text)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue4$;

DO $venue5$
DECLARE
 v_def text := pg_get_functiondef('crm_private.queue_lifecycle_instagram_job(uuid)'::regprocedure);
 v_old text := $anchor$l.studio_map_url,l.studio_map_url INTO cfg.studio_name,cfg.studio_address,cfg.studio_map_url,cfg.arrival_guide_url
   FROM crm_private.consultation_email_location() l;$anchor$;
 v_new text := $anchor$l.studio_map_url,l.arrival_guide_url INTO cfg.studio_name,cfg.studio_address,cfg.studio_map_url,cfg.arrival_guide_url
   FROM crm_private.consultation_email_location(j.artist_id) l;
   IF NOT FOUND THEN RETURN 'unavailable'; END IF;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.queue_lifecycle_instagram_job(uuid)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue5$;

DO $venue6$
DECLARE
 v_def text := pg_get_functiondef('crm_private.render_consultation_reminder_html(uuid,text[])'::regprocedure);
 v_old text := $anchor$select s.appointment_type, s.start_at, a.timezone,$anchor$;
 v_new text := $anchor$select s.appointment_type, s.artist_id, s.start_at, a.timezone,$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.render_consultation_reminder_html(uuid,text[])';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue6$;

DO $venue7$
DECLARE
 v_def text := pg_get_functiondef('crm_private.render_consultation_reminder_html(uuid,text[])'::regprocedure);
 v_old text := $anchor$select * into v_location from crm_private.consultation_email_location();$anchor$;
 v_new text := $anchor$select * into v_location from crm_private.consultation_email_location(v_session.artist_id);
    if not found then return null; end if;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.render_consultation_reminder_html(uuid,text[])';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue7$;

DO $venue8$
DECLARE
 v_def text := pg_get_functiondef('crm_private.queue_lifecycle_whatsapp_job(uuid)'::regprocedure);
 v_old text := $anchor$from crm_private.consultation_email_location() loc;$anchor$;
 v_new text := $anchor$from crm_private.consultation_email_location(j.artist_id) loc;
      if j.artist_id='a2222222-2222-4222-8222-222222222222'::uuid and (not found or t.template_name in
        ('vishar_lifecycle_consultation_v5','vishar_lifecycle_consultation_v6','vishar_lifecycle_consultation_v7')) then
        return 'unavailable'; -- Never use a legacy static directions button for Private.
      end if;$anchor$;
BEGIN
 IF v_def IS NULL OR length(v_def)-length(replace(v_def,v_old,''))<>length(v_old) THEN
   RAISE EXCEPTION 'Consultation venue patch anchor drift: crm_private.queue_lifecycle_whatsapp_job(uuid)';
 END IF;
 EXECUTE replace(v_def,v_old,v_new);
END;
$venue8$;
