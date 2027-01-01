-- Isolated candidate only. Never apply to production or a shared database.
-- Promote via a new ordered migration and matching ACL/manifest after review.
create or replace function public.disconnect_google_contacts_oauth_generation(
  p_artist_id uuid,p_integration_key text,p_expected_integration_id uuid,
  p_expected_binding_updated_at timestamptz,p_expected_generation uuid
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_before jsonb; v_retired integer;
begin
  -- Same artist -> integration lock order as the connection CAS.
  v_before:=public.inspect_google_contacts_oauth_connection(p_artist_id,p_integration_key);
  if p_expected_integration_id is null or p_expected_binding_updated_at is null
    or p_expected_generation is null
    or (v_before->>'integrationId')::uuid is distinct from p_expected_integration_id
    or (v_before->>'bindingUpdatedAt')::timestamptz is distinct from p_expected_binding_updated_at
    or (v_before->>'generation')::uuid is distinct from p_expected_generation then
    raise exception 'Google Contacts disconnect CAS rejected' using errcode='55000';
  end if;
  -- No account choice from the browser. Preserve the existing pinned account,
  -- destination and metadata audit behavior. Both changes share this transaction.
  perform public.set_calendar_connection_metadata(p_artist_id,p_integration_key,
    v_before->>'accountEmail',false);
  perform public.set_google_contacts_sync(p_artist_id,p_integration_key,false);
  update crm_private.google_contacts_oauth_generations
    set retired_at=clock_timestamp(),recovery_attempt_id=null,recovery_terminal=true
    where integration_id=p_expected_integration_id and generation=p_expected_generation
      and retired_at is null;
  get diagnostics v_retired=row_count;
  if v_retired<>1 then
    raise exception 'Google Contacts disconnect CAS rejected' using errcode='55000';
  end if;
  return jsonb_build_object('artistId',p_artist_id,'integrationKey',p_integration_key,
    'integrationId',p_expected_integration_id,'generation',p_expected_generation,'disconnected',true);
end;
$$;
revoke all on function public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.disconnect_google_contacts_oauth_generation(uuid,text,uuid,timestamptz,uuid)
  to service_role;

-- Registered retired generations are positive evidence of an immutable KV
-- key that was written before its generation was committed. Missing history,
-- failed/ambiguous staged writes, and the mutable legacy key are NOT evidence.
-- The grace period is a conservative candidate policy, not an OAuth expiry.
alter table crm_private.google_contacts_oauth_generations
  add column credential_cleanup_next_attempt_at timestamptz,
  add column credential_cleanup_completed_at timestamptz;

create or replace function public.claim_retired_google_contacts_credentials(p_limit integer)
returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_result jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts credential cleanup is backend-only' using errcode='42501';
  end if;
  if p_limit is null or p_limit<1 or p_limit>4 then
    raise exception 'Google Contacts credential cleanup limit invalid' using errcode='22023';
  end if;
  with eligible as (
    select g.generation,i.artist_id
      from crm_private.google_contacts_oauth_generations g
      join public.artist_integrations i on i.id=g.integration_id
      where i.integration_type='calendar' and i.provider='google'
        and g.retired_at<=clock_timestamp()-interval '24 hours'
        and g.credential_cleanup_completed_at is null
        and (g.credential_cleanup_next_attempt_at is null
             or g.credential_cleanup_next_attempt_at<=clock_timestamp())
      order by g.retired_at,g.generation
      limit p_limit for update of g skip locked
  ), claimed as (
    update crm_private.google_contacts_oauth_generations g
      set credential_cleanup_next_attempt_at=clock_timestamp()+interval '10 minutes'
      from eligible e where g.generation=e.generation
      returning g.generation,e.artist_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('artistId',artist_id,'generation',generation)),'[]'::jsonb)
    into v_result from claimed;
  return v_result;
end;
$$;
revoke all on function public.claim_retired_google_contacts_credentials(integer)
  from public,anon,authenticated,service_role;
grant execute on function public.claim_retired_google_contacts_credentials(integer) to service_role;

create or replace function public.ack_retired_google_contacts_credential(p_artist_id uuid,p_generation uuid)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'Google Contacts credential cleanup is backend-only' using errcode='42501';
  end if;
  -- A retry is safe because the registered generation is never reactivated.
  -- Keep the generation row/fence; only record acknowledged deletion of its
  -- immutable key. Do not acknowledge an unclaimed or current generation.
  update crm_private.google_contacts_oauth_generations g
    set credential_cleanup_completed_at=coalesce(g.credential_cleanup_completed_at,clock_timestamp())
    from public.artist_integrations i
    where i.id=g.integration_id and i.artist_id=p_artist_id
      and i.integration_type='calendar' and i.provider='google'
      and g.generation=p_generation
      and g.retired_at<=clock_timestamp()-interval '24 hours'
      and g.credential_cleanup_next_attempt_at is not null;
  return found;
end;
$$;
revoke all on function public.ack_retired_google_contacts_credential(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.ack_retired_google_contacts_credential(uuid,uuid) to service_role;
