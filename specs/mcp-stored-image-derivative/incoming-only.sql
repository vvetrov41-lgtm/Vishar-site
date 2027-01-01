-- DRAFT ONLY: new service-only automatic admission after existing 503.
-- No migration timestamp, manifest entry, production change or data backfill.
-- Return the same original identity as existing lease-bound prepare; the
-- current reserve/finalize RPCs remain unchanged and recheck this identity.
create function public.service_prepare_new_enquiry_derivative(
  p_job_id uuid, p_lease_token uuid, p_received_after timestamptz)
returns jsonb language plpgsql stable security definer
set search_path=pg_catalog,public,crm_private as $$
declare v jsonb;
begin
  if not crm_private.is_service_backend() then return null; end if;
  if p_received_after is null or not isfinite(p_received_after)
     or p_received_after < timestamptz '2027-01-01T20:06:00Z'
     or p_received_after > clock_timestamp() then return null; end if;
  v:=public.service_prepare_enquiry_derivative(p_job_id,p_lease_token);
  if v is null then return null; end if;
  -- A historical file whose job was queued/retried after the cutoff is still
  -- historical. Require both original manifest creation and completed upload.
  if not exists(select 1 from public.enquiry_files f
      where f.id=(v->>'image_id')::uuid and f.upload_state='ready'
        and f.created_at>=p_received_after and f.uploaded_at>=p_received_after)
     or exists(select 1 from crm_private.enquiry_image_derivatives r
      where r.image_id=(v->>'image_id')::uuid and r.original=v and r.algorithm='jpeg-wasm-v1')
     then return null; end if;
  -- Existing immutable reservation/finalize handles racing duplicate jobs;
  -- any already observed state (including unknown cleanup) avoids re-encoding.
  return v;
end $$;
revoke all on function public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz) to service_role;
