-- Candidate for private authority writers, tested only on disposable local
-- schema. No public RPC, no API-role grants, no activation. All writers lock
-- route -> template in that order. Intent will lock outbox -> route -> template.
create function crm_private.readable_booking_claim_candidate(
 p_artist uuid,p_name text,p_key text,p_waba text,p_phone text,p_generation uuid,p_epoch bigint
) returns uuid language plpgsql security invoker
set search_path=pg_catalog,crm_private as $$
declare
 r crm_private.readable_booking_route_authority%rowtype;
 t crm_private.readable_booking_template_authority%rowtype;
 claim uuid:=gen_random_uuid();
begin
 if p_name is null or p_name !~ '^booking_card_tattoo_cash_(single|pair|group_([3-9]|1[0-2]))_v5$' then return null; end if;
 select * into r from crm_private.readable_booking_route_authority where artist_id=p_artist for update;
 if not found or (r.integration_key,r.waba_id,r.phone_number_id,r.credential_generation,r.authority_epoch)
   is distinct from (p_key,p_waba,p_phone,p_generation,p_epoch) then return null; end if;
 if not exists(select 1 from public.artist_integrations i
   where i.artist_id=p_artist and i.integration_type='whatsapp'
   and i.provider='meta_cloud_api' and i.integration_key=p_key and i.is_enabled) then return null; end if;
 select * into t from crm_private.readable_booking_template_authority
   where artist_id=p_artist and template_name=p_name for update;
 if not found then
   insert into crm_private.readable_booking_template_authority
    (artist_id,template_name,integration_key,waba_id,phone_number_id,credential_generation,authority_epoch,
     readback_claim_id,readback_claim_expires_at)
   values(p_artist,p_name,p_key,p_waba,p_phone,p_generation,p_epoch,claim,clock_timestamp()+interval '5 minutes');
 elsif (t.integration_key,t.waba_id,t.phone_number_id,t.credential_generation,t.authority_epoch)
     is distinct from (p_key,p_waba,p_phone,p_generation,p_epoch) then
   update crm_private.readable_booking_template_authority set
    integration_key=p_key,waba_id=p_waba,phone_number_id=p_phone,
    credential_generation=p_generation,authority_epoch=p_epoch,
    enabled=false,pinned_provider_template_id=null,observed_provider_template_id=null,
    approval_status='UNKNOWN',verified_at=null,evidence_revision=null,last_failure_code=null,
    readback_claim_id=claim,readback_claim_expires_at=clock_timestamp()+interval '5 minutes'
   where artist_id=p_artist and template_name=p_name;
 elsif t.readback_claim_expires_at>clock_timestamp() then return null;
 else
   update crm_private.readable_booking_template_authority
   set readback_claim_id=claim,readback_claim_expires_at=clock_timestamp()+interval '5 minutes'
   where artist_id=p_artist and template_name=p_name;
 end if;
 return claim;
end $$;

create function crm_private.readable_booking_record_candidate(
 p_artist uuid,p_name text,p_key text,p_waba text,p_phone text,p_generation uuid,p_epoch bigint,
 p_claim uuid,p_status text,p_provider_id text,p_failure text
) returns boolean language plpgsql security invoker
set search_path=pg_catalog,crm_private as $$
declare
 r crm_private.readable_booking_route_authority%rowtype;
 t crm_private.readable_booking_template_authority%rowtype;
begin
 if p_claim is null or p_status is null or p_status not in ('UNKNOWN','PENDING','APPROVED','REJECTED','PAUSED')
 or (p_failure is not null and p_failure !~ '^[a-z][a-z0-9_]{2,63}$')
 or (p_status='APPROVED' and p_failure is null and coalesce(p_provider_id,'') !~ '^[0-9]{5,32}$')
 or (p_provider_id is not null and p_provider_id !~ '^[0-9]{5,32}$') then return false; end if;
 select * into r from crm_private.readable_booking_route_authority where artist_id=p_artist for update;
 if not found or (r.integration_key,r.waba_id,r.phone_number_id,r.credential_generation,r.authority_epoch)
   is distinct from (p_key,p_waba,p_phone,p_generation,p_epoch) then return false; end if;
 if not exists(select 1 from public.artist_integrations i
   where i.artist_id=p_artist and i.integration_type='whatsapp'
   and i.provider='meta_cloud_api' and i.integration_key=p_key and i.is_enabled) then return false; end if;
 select * into t from crm_private.readable_booking_template_authority
   where artist_id=p_artist and template_name=p_name for update;
 if not found or (t.integration_key,t.waba_id,t.phone_number_id,t.credential_generation,t.authority_epoch)
   is distinct from (p_key,p_waba,p_phone,p_generation,p_epoch)
   or t.readback_claim_id is distinct from p_claim
   or t.readback_claim_expires_at is null or t.readback_claim_expires_at<=clock_timestamp()
 then return false; end if;
 update crm_private.readable_booking_template_authority set
  approval_status=case when p_failure is null then p_status else 'UNKNOWN' end,
  observed_provider_template_id=case when p_failure is null and p_status='APPROVED' then p_provider_id else null end,
  -- Conservative lower bound on observation time, not client-supplied clock.
  verified_at=case when p_failure is null then t.readback_claim_expires_at-interval '5 minutes' else null end,
  evidence_revision=case when p_failure is null and p_status='APPROVED' then p_claim else null end,
  last_failure_code=p_failure,readback_claim_id=null,readback_claim_expires_at=null
 where artist_id=p_artist and template_name=p_name;
 return true;
end $$;

-- Revocation or rotation invalidates every earlier claim/evidence snapshot.
-- No automatic re-enable, no update of prior evidence's generation.
create function crm_private.readable_booking_invalidate_candidate(
 p_artist uuid,p_expected_generation uuid,p_expected_epoch bigint,p_new_generation uuid
) returns boolean language plpgsql security invoker
set search_path=pg_catalog,crm_private as $$
declare r crm_private.readable_booking_route_authority%rowtype;
begin
 select * into r from crm_private.readable_booking_route_authority where artist_id=p_artist for update;
 if not found or (r.credential_generation,r.authority_epoch) is distinct from (p_expected_generation,p_expected_epoch)
 or p_new_generation is null
 or p_new_generation::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
 then return false; end if;
 update crm_private.readable_booking_route_authority
 set enabled=false,credential_generation=p_new_generation,authority_epoch=r.authority_epoch+1
 where artist_id=p_artist;
 update crm_private.readable_booking_template_authority
 set enabled=false,readback_claim_id=null,readback_claim_expires_at=null
 where artist_id=p_artist;
 return true;
end $$;

revoke all on function crm_private.readable_booking_claim_candidate(uuid,text,text,text,text,uuid,bigint) from public,anon,authenticated,service_role;
revoke all on function crm_private.readable_booking_record_candidate(uuid,text,text,text,text,uuid,bigint,uuid,text,text,text) from public,anon,authenticated,service_role;
revoke all on function crm_private.readable_booking_invalidate_candidate(uuid,uuid,bigint,uuid) from public,anon,authenticated,service_role;
