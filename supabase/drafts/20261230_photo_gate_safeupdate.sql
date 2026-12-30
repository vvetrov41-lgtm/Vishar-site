-- Candidate only: production safeupdate rejects unqualified UPDATE.\n-- Exact singleton PK and CHECK(singleton) preserve the prior row semantics.\n-- Preserve existing functions' security definer, search_path, grants and all guards.\n\nCREATE OR REPLACE FUNCTION public.gpt_consume_image_preview_permit(p_source text, p_parent_id uuid, p_image_id uuid, p_object_id uuid, p_object_updated_at timestamp with time zone, p_object_version text, p_byte_size bigint, p_mime_type text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_gate crm_private.mcp_image_preview_canary_gate%rowtype;
  v_permit crm_private.mcp_image_preview_canary_permit%rowtype;
  v_now jsonb;
begin
  select * into v_gate from crm_private.mcp_image_preview_canary_gate for update;
  if not found or v_gate.state <> 'READY' then return false; end if;
  select * into v_permit from crm_private.mcp_image_preview_canary_permit
   where slot = v_gate.active_slot for update;
  if not found
     or v_permit.actor_profile_id is distinct from auth.uid()
     or v_permit.oauth_client_id is distinct from (auth.jwt() ->> 'client_id')
     or v_permit.source is distinct from p_source
     or v_permit.parent_id is distinct from p_parent_id
     or v_permit.image_id is distinct from p_image_id
     or v_permit.object_id is distinct from p_object_id
     or v_permit.object_updated_at is distinct from p_object_updated_at
     or v_permit.object_version is distinct from p_object_version
     or v_permit.byte_size is distinct from p_byte_size
     or v_permit.mime_type is distinct from p_mime_type
     or not exists (select 1 from public.profiles p
                     where p.id = auth.uid() and p.role = 'owner' and p.is_active) then
    return false;
  end if;
  begin
    v_now := public.gpt_resolve_private_image(p_source, p_parent_id, p_image_id);
  exception when insufficient_privilege then
    return false;
  end;
  if (v_now ->> 'object_id')::uuid is distinct from v_permit.object_id
     or (v_now ->> 'updated_at')::timestamptz is distinct from v_permit.object_updated_at
     or v_now ->> 'version' is distinct from v_permit.object_version
     or (v_now ->> 'byte_size')::bigint is distinct from v_permit.byte_size
     or v_now ->> 'mime_type' is distinct from v_permit.mime_type
     or v_permit.expires_at <= clock_timestamp() then
    return false;
  end if;
  update crm_private.mcp_image_preview_canary_gate set state = 'CLAIMED' where singleton is true;
  insert into crm_private.mcp_image_preview_canary_event(kind, slot)
  values ('claimed', v_permit.slot);
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_admit_image_preview_canary(p_slot integer, p_actor_profile_id uuid, p_oauth_client_id text, p_source text, p_parent_id uuid, p_image_id uuid, p_expires_at timestamp with time zone, p_decision_ref text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_gate crm_private.mcp_image_preview_canary_gate%rowtype;
  v_bucket text := 'crm-files';
  v_path text;
  v_object record;
begin
  select * into v_gate from crm_private.mcp_image_preview_canary_gate for update;
  if not found or p_slot is null or p_decision_ref is null
     or not (p_slot = 1 and v_gate.state = 'CLOSED'
          or p_slot = 2 and v_gate.state = 'CLAIMED' and v_gate.active_slot = 1
             and exists (select 1 from crm_private.mcp_image_preview_canary_event
                          where slot = 1 and kind = 'verified')) then
    raise exception 'preview canary admission refused' using errcode = '55000';
  end if;
  if not exists (select 1 from public.profiles p
                  where p.id = p_actor_profile_id and p.role = 'owner' and p.is_active)
     or not exists (select 1 from crm_private.gpt_action_clients c
                     where c.oauth_client_id = p_oauth_client_id and c.is_active) then
    raise exception 'preview canary actor or client is not admissible' using errcode = '42501';
  end if;
  if p_source = 'enquiry' then
    select f.storage_path into v_path from public.enquiry_files f
     where f.id = p_image_id and f.enquiry_id = p_parent_id and f.upload_state = 'ready';
  elsif p_source = 'project' then
    select f.storage_path into v_path from public.project_files f
     where f.id = p_image_id and f.project_id = p_parent_id and f.upload_state = 'ready';
  elsif p_source = 'message' then
    v_bucket := 'communication-media';
    select m.media_path into v_path from public.communication_messages m
     where m.id = p_image_id and m.conversation_id = p_parent_id
       and m.media_state = 'stored' and m.message_type = 'image';
  end if;
  select o.id, o.updated_at, to_jsonb(o) ->> 'version' as version,
         o.metadata ->> 'size' as size, o.metadata ->> 'mimetype' as mime
    into v_object
    from storage.objects o where o.bucket_id = v_bucket and o.name = v_path;
  if v_object.id is null or v_object.updated_at is null
     or coalesce(v_object.version, '') = ''
     or v_object.size is null or v_object.size !~ '^[0-9]{1,8}$' or v_object.mime is null then
    raise exception 'preview canary object identity is unavailable' using errcode = '42501';
  end if;
  -- The table checks refuse size, type, slot reuse, object reuse and expiry.
  insert into crm_private.mcp_image_preview_canary_permit(
    slot, actor_profile_id, oauth_client_id, source, parent_id, image_id,
    object_id, object_updated_at, object_version, byte_size, mime_type, expires_at)
  values (p_slot, p_actor_profile_id, p_oauth_client_id, p_source, p_parent_id, p_image_id,
    v_object.id, v_object.updated_at, v_object.version, v_object.size::bigint, v_object.mime,
    p_expires_at);
  insert into crm_private.mcp_image_preview_canary_event(kind, slot, decision_ref)
  values ('admitted', p_slot, p_decision_ref);
  update crm_private.mcp_image_preview_canary_gate set state = 'READY', active_slot = p_slot where singleton is true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.service_stop_image_preview_canary()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare
  v_state text;
begin
  select state into v_state from crm_private.mcp_image_preview_canary_gate for update;
  if v_state is null then
    raise exception 'preview canary gate is missing' using errcode = '55000';
  end if;
  if v_state <> 'STOPPED' then
    update crm_private.mcp_image_preview_canary_gate set state = 'STOPPED' where singleton is true;
    insert into crm_private.mcp_image_preview_canary_event(kind) values ('stopped');
  end if;
  return 'STOPPED';
end;
$function$;
