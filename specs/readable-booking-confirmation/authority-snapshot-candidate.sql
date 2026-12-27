-- Local integration candidate: the same immutable evidence snapshot supplies
-- resolver and intent. No grants, no active settings, no provider calls.
create function crm_private.readable_booking_authority_snapshot(
 p_artist uuid,p_name text,p_language text,p_route text
) returns jsonb language sql stable security invoker
set search_path=pg_catalog,crm_private as $$
 select jsonb_build_object(
  'artistId',r.artist_id,'integrationKey',r.integration_key,
  'templateName',t.template_name,'language',t.template_language,
  'wabaId',r.waba_id,'phoneNumberId',r.phone_number_id,
  'credentialGeneration',r.credential_generation,
  'authorityEpoch',r.authority_epoch::text,
  'evidenceRevision',t.evidence_revision,
  'providerTemplateId',t.pinned_provider_template_id,
  'verifiedAt',t.verified_at,'status',t.approval_status,
  'lastFailureCode',t.last_failure_code,'enabled',true)
 from crm_private.readable_booking_route_authority r
 join crm_private.readable_booking_template_authority t on t.artist_id=r.artist_id
 join crm_private.booking_card_artist_settings s on s.artist_id=r.artist_id
 where r.artist_id=p_artist and r.enabled and t.enabled
   and r.integration_key=p_route and t.template_name=p_name and t.template_language=p_language
   and (r.integration_key,r.waba_id,r.phone_number_id,r.credential_generation,r.authority_epoch)
     =(t.integration_key,t.waba_id,t.phone_number_id,t.credential_generation,t.authority_epoch)
   and t.approval_status='APPROVED' and t.last_failure_code is null
   and t.evidence_revision is not null
   and t.pinned_provider_template_id=t.observed_provider_template_id
   and t.verified_at>statement_timestamp()-interval '24 hours'
   and t.verified_at<=statement_timestamp()
   and s.whatsapp_enabled and s.whatsapp_tattoo_template_name='booking_card_tattoo_cash_v4'
   and s.whatsapp_template_language=p_language
   and (select count(*) from public.artist_integrations i where i.artist_id=r.artist_id
     and i.integration_type='whatsapp' and i.provider='meta_cloud_api' and i.is_enabled)=1
   and exists(select 1 from public.artist_integrations i where i.artist_id=r.artist_id
     and i.integration_type='whatsapp' and i.provider='meta_cloud_api'
     and i.integration_key=r.integration_key and i.is_enabled)
$$;
revoke all on function crm_private.readable_booking_authority_snapshot(uuid,text,text,text)
 from public,anon,authenticated,service_role;

-- The intent transaction owns the outbox lock before calling this helper.
-- All candidate readback/revocation writers serialize on the same route row.
-- The locked snapshot is returned, not a caller-supplied revision.
create function crm_private.readable_booking_lock_authority(
 p_artist uuid,p_name text,p_language text,p_route text
) returns jsonb language plpgsql volatile security invoker
set search_path=pg_catalog,crm_private as $$
declare evidence jsonb;
begin
 perform 1 from crm_private.readable_booking_route_authority where artist_id=p_artist for share;
 if not found then return null; end if;
 perform 1 from crm_private.readable_booking_template_authority
 where artist_id=p_artist and template_name=p_name for share;
 if not found then return null; end if;
 evidence:=crm_private.readable_booking_authority_snapshot(p_artist,p_name,p_language,p_route);
 if evidence is null or (evidence->>'verifiedAt')::timestamptz+interval '24 hours'<=clock_timestamp()
 then return null; end if;
 return evidence;
end $$;
revoke all on function crm_private.readable_booking_lock_authority(uuid,text,text,text)
 from public,anon,authenticated,service_role;
