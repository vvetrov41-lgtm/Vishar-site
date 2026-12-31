-- Source draft only. Preserve the exact earlier ON receipt; do not fabricate
-- a terminal receipt or reset a permit/event. The previous scope expired and
-- the active Worker was verifiably restored; a second generation is independent.
set local lock_timeout='2s';
set local statement_timeout='15s';
do $pre$
begin
 if exists(select 1 from crm_private.mcp_image_preview_switch_receipt) and (
   (select count(*) from crm_private.mcp_image_preview_switch_receipt)<>1
   or not exists(select 1 from crm_private.mcp_image_preview_switch_receipt
      where kind='on' and record_text::jsonb->>'version'='57ac49d0-6067-4aec-a73c-e3214b398f38'
      and encode(sha256(convert_to((record_text::jsonb->'token')::text,'UTF8')),'hex')='794ff0ef6ee0758e4678ce9c9fc748766871b2a909854f433872241322092673'
      and (record_text::jsonb->'tuple'->>'expiresMs')::bigint < extract(epoch from clock_timestamp())*1000)
   or not exists(select 1 from crm_private.mcp_image_preview_canary_gate where singleton and state='CLOSED' and active_slot is null)
   or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
   or exists(select 1 from crm_private.mcp_image_preview_canary_event)
 ) then raise exception 'prior photo attempt is not safely vacant' using errcode='55000'; end if;
end;
$pre$;
alter table crm_private.mcp_image_preview_switch_receipt
 add column generation smallint not null default 1 check(generation in (1,2));
alter table crm_private.mcp_image_preview_switch_receipt
 drop constraint mcp_image_preview_switch_receipt_pkey,
 add primary key(generation,kind);
alter table crm_private.mcp_image_preview_switch_receipt alter column generation set default 2;

CREATE OR REPLACE FUNCTION public.service_admit_image_preview_canary_exact(p_on_digest text, p_expected_text text, p_expires_at timestamp with time zone, p_decision_ref text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare g crm_private.mcp_image_preview_canary_gate%rowtype; r jsonb; t jsonb; x jsonb;
        permit crm_private.mcp_image_preview_canary_permit%rowtype; expires_ms bigint; expected_size bigint;
begin
 if not crm_private.is_service_backend() then raise exception 'scoped admission refused' using errcode='42501';end if;
 if p_on_digest is null or p_on_digest !~ '^[a-f0-9]{64}$' or p_expected_text is null or octet_length(p_expected_text) not between 64 and 4096
 or p_expires_at is null or p_decision_ref is null or p_decision_ref !~ '^[A-Za-z0-9._#/-]{8,80}$'
 then raise exception 'scoped admission shape refused' using errcode='22023';end if;
 x:=p_expected_text::jsonb;
 if not crm_private.image_switch_exact_keys(x,array['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id','object_id','object_version','object_updated_at','byte_size','mime_type','owner_selection_verified','owner_acl_verified','oauth_session_verified','existing_synthetic_proved'])
 or crm_private.image_switch_receipt_canonical(x) is distinct from p_expected_text
 or not crm_private.image_switch_uuid_field(x,'user_id') or not crm_private.image_switch_uuid_field(x,'actor_profile_id')
 or not crm_private.image_switch_uuid_field(x,'parent_id') or not crm_private.image_switch_uuid_field(x,'image_id') or not crm_private.image_switch_uuid_field(x,'object_id')
 or jsonb_typeof(x->'object_version') is distinct from 'string' or coalesce(x->>'object_version','') !~ '^[A-Za-z0-9._:-]{1,128}$'
 or jsonb_typeof(x->'object_updated_at') is distinct from 'string' or coalesce(x->>'object_updated_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$'
 or jsonb_typeof(x->'byte_size') is distinct from 'number' or coalesce(x->>'byte_size','') !~ '^[0-9]{7}$'
 or x->'owner_selection_verified' is distinct from 'true'::jsonb or x->'owner_acl_verified' is distinct from 'true'::jsonb or x->'oauth_session_verified' is distinct from 'true'::jsonb
 then raise exception 'scoped admission shape refused' using errcode='22023';end if;
 expected_size:=(x->>'byte_size')::bigint;
 if expected_size<=1048576 or expected_size>4194304 then raise exception 'scoped admission size refused' using errcode='22023';end if;
 select * into g from crm_private.mcp_image_preview_canary_gate for update;
 if not found or g.state<>'CLOSED' or g.active_slot is not null or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
 or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind in ('off','rollback'))
 then raise exception 'scoped admission gate refused' using errcode='55000';end if;
 select record_text::jsonb into r from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind='on' and private_digest=p_on_digest;
 if not found then raise exception 'scoped admission receipt missing' using errcode='55000';end if;
 t:=r->'tuple';
 if not crm_private.image_switch_validate_on_tuple(t,r->>'token',r->>'payloadSha')
 or x->>'user_id' is distinct from t->>'user_id' or x->>'actor_profile_id' is distinct from t->>'actor_profile_id'
 or x->>'oauth_client_id' is distinct from t->>'oauth_client_id' or x->>'source' is distinct from t->>'source'
 or x->>'parent_id' is distinct from t->>'parent_id' or x->>'image_id' is distinct from t->>'image_id'
 or encode(extensions.digest(convert_to(p_expected_text,'UTF8'),'sha256'),'hex') is distinct from t->>'target_receipt'
 or (t->>'target_mode'='owner_selected_existing' and (x->>'source' is distinct from 'enquiry' or x->>'mime_type' is distinct from 'image/png' or x->'existing_synthetic_proved' is distinct from 'false'::jsonb))
 or (t->>'target_mode'='existing_synthetic' and (coalesce(x->>'mime_type','') not in ('image/png','image/jpeg') or x->'existing_synthetic_proved' is distinct from 'true'::jsonb))
 then raise exception 'scoped admission target mismatch' using errcode='55000';end if;
 expires_ms:=(t->>'expiresMs')::bigint;
 if p_expires_at<=clock_timestamp() or extract(epoch from p_expires_at)*1000>expires_ms
 then raise exception 'scoped admission expiry' using errcode='55000';end if;
 -- Existing function checks active owner and configured OAuth client again,
 -- and the ordinary actor's JWT/ACL/object are checked on consume as before.
 -- Protected wrapper must separately prove the current exact actor/OAuth
 -- session and selection before calling this narrow backend RPC.
 perform public.service_admit_image_preview_canary(1,(x->>'actor_profile_id')::uuid,x->>'oauth_client_id',x->>'source',
   (x->>'parent_id')::uuid,(x->>'image_id')::uuid,p_expires_at,p_decision_ref);
 select * into permit from crm_private.mcp_image_preview_canary_permit where slot=1;
 if not found or permit.actor_profile_id is distinct from (x->>'actor_profile_id')::uuid
 or permit.oauth_client_id is distinct from x->>'oauth_client_id'
 or permit.source is distinct from x->>'source' or permit.parent_id is distinct from (x->>'parent_id')::uuid or permit.image_id is distinct from (x->>'image_id')::uuid
 or permit.object_id is distinct from (x->>'object_id')::uuid or permit.object_version is distinct from x->>'object_version'
 or permit.object_updated_at is distinct from (x->>'object_updated_at')::timestamptz
 or permit.byte_size is distinct from expected_size or permit.mime_type is distinct from x->>'mime_type'
 or permit.expires_at is distinct from p_expires_at
 then raise exception 'scoped admission object replaced' using errcode='55000';end if;
 return jsonb_build_object('admitted',true,'slot',1,'onDigest',p_on_digest);
end $function$;

CREATE OR REPLACE FUNCTION public.service_image_preview_switch_custody_state()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501';end if;
 return jsonb_build_object('on',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind='on'),
 'off',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind='off'),
 'rollback',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind='rollback'));
end $function$;

CREATE OR REPLACE FUNCTION public.service_store_image_preview_switch_receipt(p_kind text, p_private_digest text, p_record_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
declare g crm_private.mcp_image_preview_canary_gate%rowtype; r jsonb; prior jsonb; prior_meta jsonb; key_count integer; expected_message text;
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501'; end if;
 if p_kind not in ('on','off','rollback') or p_kind is null or p_private_digest is null or p_private_digest !~ '^[a-f0-9]{64}$'
 or p_record_text is null or octet_length(p_record_text) not between 64 and 32768
 or encode(extensions.digest(convert_to(p_record_text,'UTF8'),'sha256'),'hex')<>p_private_digest
 then raise exception 'receipt shape refused' using errcode='22023';end if;
 r:=p_record_text::jsonb;
 if jsonb_typeof(r)<>'object' or crm_private.image_switch_receipt_canonical(r) is distinct from p_record_text then raise exception 'receipt shape refused' using errcode='22023';end if;
 select count(*) into key_count from jsonb_object_keys(r);
 if (p_kind in ('on','off') and (key_count<>11 or not r ?& array['version','deployment','annotations','approvalSource','approvalMarker','payloadSha','token','tuple','priorOnReceipt','sourceVersion','sourceDeployment']))
 or (p_kind='rollback' and (key_count<>10 or not r ?& array['version','deployment','annotations','approvalSource','approvalMarker','payloadSha','token','tuple','rolledBackOwnReceipt','retainedScriptAnnotations']))
 or not crm_private.image_switch_uuid_field(r,'version') or not crm_private.image_switch_uuid_field(r,'deployment')
 or jsonb_typeof(r->'approvalSource') is distinct from 'string' or jsonb_typeof(r->'approvalMarker') is distinct from 'string' or jsonb_typeof(r->'payloadSha') is distinct from 'string'
 or coalesce(r->>'approvalSource','') !~ '^[a-f0-9]{40}$' or coalesce(r->>'approvalMarker','') !~ '^[a-f0-9]{40}$'
 or r->>'approvalSource'=r->>'approvalMarker'
 or coalesce(r->>'payloadSha','') !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(r->'token') is distinct from 'string' or length(r->>'token') not between 64 and 512
 then raise exception 'receipt shape refused' using errcode='22023';end if;
 if p_kind in ('on','off') then
  expected_message:='MCP photo owner scope '||p_kind||' '||(r->>'approvalSource')||' marker '||(r->>'approvalMarker');
  if not crm_private.image_switch_annotations(r->'annotations',r->>'approvalSource',expected_message)
  or not crm_private.image_switch_uuid_field(r,'sourceVersion') or not crm_private.image_switch_uuid_field(r,'sourceDeployment')
  or (r->>'version')=(r->>'sourceVersion') or (r->>'deployment')=(r->>'sourceDeployment')
  then raise exception 'receipt annotations or transition refused' using errcode='22023';end if;
 end if;
 -- Serialize with existing permit/consume/STOP, not a second loop.
 select * into g from crm_private.mcp_image_preview_canary_gate for update;
 if not found then raise exception 'receipt gate missing' using errcode='55000';end if;
 if p_kind='on' then
  if g.state<>'CLOSED' or g.active_slot is not null
  or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
  or exists(select 1 from crm_private.mcp_image_preview_canary_event)
  or not crm_private.image_switch_validate_on_tuple(r->'tuple',r->>'token',r->>'payloadSha')
  or r->'priorOnReceipt' is distinct from 'null'::jsonb
  or r->>'sourceVersion' is distinct from '1b056d96-1645-47a1-b75f-618f061b5562'
  or r->>'sourceDeployment' is distinct from 'ac41de31-2761-4a32-8900-ac65937766ba'
  then raise exception 'ON receipt phase refused' using errcode='55000';end if;
 else
  select record_text::jsonb into prior from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind='on';
  if not found or r->>'token' is distinct from prior->>'token'
  or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where generation=2 and kind in ('off','rollback'))
  then raise exception 'ON custody missing or mismatch' using errcode='55000';end if;
  prior_meta:=jsonb_build_object('version',prior->'version','deployment',prior->'deployment','annotations',prior->'annotations','approvalSource',prior->'approvalSource','approvalMarker',prior->'approvalMarker','payloadSha',prior->'payloadSha');
  if p_kind='off' then
   if g.state<>'STOPPED' or r->'priorOnReceipt' is distinct from (prior_meta||jsonb_build_object('token',prior->'token'))
   or r->>'sourceVersion' is distinct from prior->>'version' or r->>'sourceDeployment' is distinct from prior->>'deployment'
   or r->'tuple' is distinct from 'null'::jsonb
   or r->>'version'='1b056d96-1645-47a1-b75f-618f061b5562' or r->>'deployment'='ac41de31-2761-4a32-8900-ac65937766ba'
   or r->>'payloadSha' is distinct from encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(r->'priorOnReceipt'),'UTF8'),'sha256'),'hex')
   then raise exception 'OFF receipt phase refused' using errcode='55000';end if;
  else
   if g.state<>'CLOSED' or g.active_slot is not null or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
   or r->'rolledBackOwnReceipt' is distinct from prior_meta or r->'tuple' is distinct from prior->'tuple'
   or r->>'version' is distinct from '1b056d96-1645-47a1-b75f-618f061b5562'
   or r->>'deployment' in (prior->>'deployment','ac41de31-2761-4a32-8900-ac65937766ba')
   or r->>'approvalSource' is distinct from prior->>'approvalSource' or r->>'approvalMarker' is distinct from prior->>'approvalMarker' or r->>'payloadSha' is distinct from prior->>'payloadSha'
   or not crm_private.image_switch_annotations(r->'annotations','7408c9c01a64cd23b7b6c8675f9ff853dd093e8a','MCP catalogue rollout 7408c9c01a64cd23b7b6c8675f9ff853dd093e8a run 52570202088/1')
   or r->'retainedScriptAnnotations' is distinct from prior->'annotations'
   then raise exception 'rollback receipt phase refused' using errcode='55000';end if;
  end if;
 end if;
 -- No update/upsert/replay. Exact existing record is retrieved separately.
 insert into crm_private.mcp_image_preview_switch_receipt(generation,kind,private_digest,record_text) values(2,p_kind,p_private_digest,p_record_text);
 return jsonb_build_object('persisted',true,'kind',p_kind,'privateDigest',p_private_digest);
end $function$;

CREATE OR REPLACE FUNCTION public.gpt_consume_image_preview_permit(p_source text, p_parent_id uuid, p_image_id uuid, p_object_id uuid, p_object_updated_at timestamp with time zone, p_object_version text, p_byte_size bigint, p_mime_type text)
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
