-- Isolated SQL integration design; no production migration or grant.
-- Each identity is individually opted in against the verified provider ID.
CREATE TEMP TABLE readable_booking_opt_ins(
  artist_id uuid NOT NULL,
  template_name text NOT NULL,
  integration_key text NOT NULL,
  provider_template_id text NOT NULL CHECK(provider_template_id ~ '^[0-9]{5,32}$'),
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY(artist_id,template_name)
);
CREATE FUNCTION pg_temp.readable_booking_approved(
 p_artist_id uuid,p_name text,p_language text,p_integration_key text
) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER
SET search_path=pg_catalog,crm_private
AS $$
 SELECT coalesce(
   p_artist_id='a1111111-1111-4111-8111-111111111111'::uuid
   AND p_name ~ '^booking_card_tattoo_cash_(single|pair|group_([3-9]|1[0-2]))_v5$'
   AND p_language='en_GB'
   AND EXISTS(
     SELECT 1 FROM pg_temp.readable_booking_opt_ins o
     JOIN crm_private.whatsapp_template_proposals p
       ON p.artist_id=o.artist_id AND p.template_name=o.template_name
       AND p.kind=replace(o.template_name,'booking_card_tattoo','booking_tattoo')
       AND p.provider_template_id=o.provider_template_id
     JOIN crm_private.booking_card_artist_settings s ON s.artist_id=o.artist_id
     WHERE o.artist_id=p_artist_id AND o.template_name=p_name
       AND o.integration_key=p_integration_key AND o.enabled
       AND s.whatsapp_enabled AND s.whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4'
       AND s.whatsapp_template_language=p_language
       AND p.template_language=p_language AND p.approval_status='APPROVED'
       AND p.last_failure_code IS NULL
       AND p.verified_at>now()-interval '24 hours' AND p.verified_at<=now()
       AND (SELECT count(*) FROM public.artist_integrations i
         WHERE i.artist_id=o.artist_id AND i.integration_type='whatsapp'
           AND i.provider='meta_cloud_api' AND i.is_enabled)=1
       AND EXISTS(SELECT 1 FROM public.artist_integrations i
         WHERE i.artist_id=o.artist_id AND i.integration_type='whatsapp'
           AND i.provider='meta_cloud_api' AND i.is_enabled
           AND i.integration_key=o.integration_key)
   ),false)
$$;
-- The existing lease, booking validity, status and ownership checks remain
-- in the canonical resolver. This additional test never rerenders a queued
-- message for delivery; recomputation is comparison only.
CREATE FUNCTION pg_temp.readable_booking_payload_valid(
 p_card_id uuid,p_artist_id uuid,p_name text,p_language text,p_route text,
 p_params jsonb,p_body text
) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path=pg_catalog,crm_private
AS $$
DECLARE expected jsonb;
BEGIN
 IF NOT pg_temp.readable_booking_approved(p_artist_id,p_name,p_language,p_route)
    OR jsonb_typeof(p_params) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
 expected:=pg_temp.readable_booking_parameters(p_card_id,p_params->>0);
 RETURN coalesce(expected->>'template_name'=p_name
   AND expected->'body_parameters'=p_params
   AND expected->>'rendered_text'=p_body,false);
END $$;
