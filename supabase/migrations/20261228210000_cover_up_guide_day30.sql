-- Cover-up guide: schedule D30 only after actual successful D21 provider acknowledgement.
-- Deploy exact D30-capable Gmail Worker and verify all six approved image URLs before applying.
-- Nine days from actual D21 sent_at; existing already-eligible recipients due at activation.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
alter table crm_private.lead_magnet_delivery_jobs
  drop constraint lead_magnet_delivery_jobs_step_check,
  add constraint lead_magnet_delivery_jobs_step_check check(step in (0,3,7,14,21,30));

CREATE OR REPLACE FUNCTION public.service_finish_lead_magnet_job(p_job uuid, p_worker text, p_token uuid, p_outcome text, p_provider_id text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
  if not crm_private.is_service_backend() then raise exception 'backend_only' using errcode='42501'; end if;
  if p_outcome is null or p_outcome not in ('sent','retry_before_send','uncertain','cancelled') or
    (p_outcome='sent' and (p_provider_id is null or p_provider_id !~ '^[A-Za-z0-9_-]{1,200}$')) or
    (p_outcome<>'sent' and p_provider_id is not null) then raise exception 'invalid_outcome' using errcode='22023'; end if;
  update crm_private.lead_magnet_delivery_jobs j set
    status=case when p_outcome='sent' then 'sent' when p_outcome='cancelled' then 'cancelled' when p_outcome='retry_before_send' and j.attempts<5 then 'failed' else 'dead_letter' end,
    due_at=case when p_outcome='retry_before_send' then now()+make_interval(mins=>5*j.attempts) else j.due_at end,
    sent_at=case when p_outcome='sent' then now() else null end,provider_message_id=p_provider_id,
    error_code=case when p_outcome='uncertain' then 'provider_outcome_uncertain' when p_outcome='retry_before_send' then 'pre_send_failure' else null end,
    leased_by=null,lease_expires_at=null,lease_token=null
  where j.id=p_job and j.status='leased' and j.leased_by=p_worker and j.lease_token=p_token and j.lease_expires_at>now();
  if not found then return false; end if;
  if p_outcome='sent' then
    INSERT INTO crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,due_at)
      SELECT j.artist_id, j.enrolment_id, j.asset_version, j.download_url, 21, j.sent_at + interval '7 days'
        FROM crm_private.lead_magnet_delivery_jobs j
        JOIN crm_private.lead_magnet_enrolments e ON e.id=j.enrolment_id AND e.artist_id=j.artist_id
        JOIN crm_private.lead_magnet_contacts c ON c.id=e.contact_id AND c.artist_id=e.artist_id
        JOIN crm_private.lead_magnets m ON m.id=e.magnet_id AND m.artist_id=e.artist_id
        JOIN public.artists a ON a.id=m.artist_id
        WHERE j.step=14 AND j.status='sent'
          AND a.is_active AND m.active AND m.slug='cover-up-guide' AND m.nurture_enabled
          AND j.asset_version=m.asset_version AND e.marketing_enabled AND e.converted_at IS NULL AND c.marketing_suppressed_at IS NULL
      AND j.id=p_job
    ON CONFLICT(enrolment_id,asset_version,step) DO NOTHING;
    INSERT INTO crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,due_at)
      SELECT j.artist_id, j.enrolment_id, j.asset_version, j.download_url, 30, j.sent_at + interval '9 days'
        FROM crm_private.lead_magnet_delivery_jobs j
        JOIN crm_private.lead_magnet_enrolments e ON e.id=j.enrolment_id AND e.artist_id=j.artist_id
        JOIN crm_private.lead_magnet_contacts c ON c.id=e.contact_id AND c.artist_id=e.artist_id
        JOIN crm_private.lead_magnets m ON m.id=e.magnet_id AND m.artist_id=e.artist_id
        JOIN public.artists a ON a.id=m.artist_id
        WHERE j.step=21 AND j.status='sent' AND j.provider_message_id ~ '^[A-Za-z0-9_-]{1,200}$'
          AND a.is_active AND m.active AND m.slug='cover-up-guide' AND m.nurture_enabled
          AND j.asset_version=m.asset_version AND e.marketing_enabled AND e.converted_at IS NULL AND c.marketing_suppressed_at IS NULL
      AND j.id=p_job
    ON CONFLICT(enrolment_id,asset_version,step) DO NOTHING;
  end if;
  return true;
end; $function$;

-- Backfill only existing, active, opted-in enrollees with a sent D21.
-- Keep the existing per-enrolment/version/step uniqueness and all claim/authorize guards.
INSERT INTO crm_private.lead_magnet_delivery_jobs(artist_id,enrolment_id,asset_version,download_url,step,due_at)
  SELECT j.artist_id, j.enrolment_id, j.asset_version, j.download_url, 30, greatest(j.sent_at + interval '9 days', now())
    FROM crm_private.lead_magnet_delivery_jobs j
    JOIN crm_private.lead_magnet_enrolments e ON e.id=j.enrolment_id AND e.artist_id=j.artist_id
    JOIN crm_private.lead_magnet_contacts c ON c.id=e.contact_id AND c.artist_id=e.artist_id
    JOIN crm_private.lead_magnets m ON m.id=e.magnet_id AND m.artist_id=e.artist_id
    JOIN public.artists a ON a.id=m.artist_id
    WHERE j.step=21 AND j.status='sent' AND j.provider_message_id ~ '^[A-Za-z0-9_-]{1,200}$'
      AND a.is_active AND m.active AND m.slug='cover-up-guide' AND m.nurture_enabled
      AND j.asset_version=m.asset_version AND e.marketing_enabled AND e.converted_at IS NULL AND c.marketing_suppressed_at IS NULL
ON CONFLICT(enrolment_id,asset_version,step) DO NOTHING;
