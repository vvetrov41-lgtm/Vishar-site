-- SOURCE PROPOSAL only. No canonical slot or production SQL. Use current
-- private CRM schema/service-role protected photo lane, not public artifact.
set local lock_timeout='2s';
set local statement_timeout='15s';
create table crm_private.mcp_image_preview_switch_receipt (
 kind text primary key check(kind in ('on','off','rollback')),
 private_digest text not null unique check(private_digest ~ '^[a-f0-9]{64}$'),
 -- Exact canonical serialized bytes; private owner-selected target receipt only.
 -- No external storage, client content or credentials.
 record_text text not null check(octet_length(record_text) between 64 and 32768),
 recorded_at timestamptz not null default clock_timestamp()
);
alter table crm_private.mcp_image_preview_switch_receipt enable row level security;
revoke all on table crm_private.mcp_image_preview_switch_receipt from public,anon,authenticated,service_role;
create trigger guard_row before update or delete on crm_private.mcp_image_preview_switch_receipt
 for each row execute function crm_private.guard_image_preview_canary();
create trigger guard_truncate before truncate on crm_private.mcp_image_preview_switch_receipt
 for each statement execute function crm_private.guard_image_preview_canary();


-- Deterministic canonical JSON for this closed ASCII schema: sorted object
-- keys, no insignificant whitespace. Comparing exact input detects duplicate
-- keys, alternate escaped spellings and noncanonical numbers before storage.
create function crm_private.image_switch_receipt_canonical(v jsonb)
returns text language sql immutable strict set search_path=pg_catalog,crm_private as $$
 select case jsonb_typeof(v)
 when 'object' then '{'||coalesce((select string_agg(to_jsonb(k)::text||':'||crm_private.image_switch_receipt_canonical(x),',' order by k collate "C") from jsonb_each(v) j(k,x)),'')||'}'
 when 'array' then '['||coalesce((select string_agg(crm_private.image_switch_receipt_canonical(x),',' order by i) from jsonb_array_elements(v) with ordinality j(x,i)),'')||']'
 else v::text end
$$;
revoke all on function crm_private.image_switch_receipt_canonical(jsonb) from public,anon,authenticated,service_role;

-- Closed schema, not a general-purpose arbitrary JSON receipt store or file content store.
create function crm_private.image_switch_exact_keys(v jsonb, ks text[])
returns boolean language sql immutable set search_path=pg_catalog as $$
 select case when jsonb_typeof(v)='object' then v ?& ks and (select count(*) from jsonb_object_keys(v))=cardinality(ks) else false end
$$;
revoke all on function crm_private.image_switch_exact_keys(jsonb,text[]) from public,anon,authenticated,service_role;

create function crm_private.image_switch_uuid_field(v jsonb,k text)
returns boolean language sql immutable set search_path=pg_catalog as $$
 select coalesce(jsonb_typeof(v->k)='string' and (v->>k) ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$',false)
$$;
revoke all on function crm_private.image_switch_uuid_field(jsonb,text) from public,anon,authenticated,service_role;

create function crm_private.image_switch_annotations(v jsonb,tag text,msg text)
returns boolean language sql immutable set search_path=pg_catalog,crm_private as $$
 select crm_private.image_switch_exact_keys(v,array['workers/tag','workers/message','workers/triggered_by'])
 and v=jsonb_build_object('workers/tag',tag,'workers/message',msg,'workers/triggered_by','version_upload')
$$;
revoke all on function crm_private.image_switch_annotations(jsonb,text,text) from public,anon,authenticated,service_role;

-- Validate exact private owner-selected target tuple, canonical scope token and tuple hash.
-- The receipt may be persisted after scope expiry; expiry denies use, never
-- prevents custody of a positively authenticated already-completed promotion.
create function crm_private.image_switch_validate_on_tuple(t jsonb, token text, payload_sha text)
returns boolean language plpgsql immutable set search_path=pg_catalog,crm_private,extensions as $$
declare issued bigint; expires bigint; subject text; token_expected text;
begin
 if not crm_private.image_switch_exact_keys(t,array['user_id','actor_profile_id','oauth_client_id','source','parent_id','image_id','issuedMs','expiresMs','target_mode','target_receipt'])
 or not (crm_private.image_switch_uuid_field(t,'user_id') and crm_private.image_switch_uuid_field(t,'actor_profile_id') and crm_private.image_switch_uuid_field(t,'parent_id') and crm_private.image_switch_uuid_field(t,'image_id'))
 or (t->>'user_id') is distinct from (t->>'actor_profile_id')
 or jsonb_typeof(t->'oauth_client_id') is distinct from 'string' or (length(coalesce(t->>'oauth_client_id','')) > 256 or coalesce(t->>'oauth_client_id','') !~ '^[A-Za-z0-9._:/-]+
 or jsonb_typeof(t->'source') is distinct from 'string' or coalesce(t->>'source','') not in ('enquiry','project','message')
 or jsonb_typeof(t->'target_mode') is distinct from 'string' or coalesce(t->>'target_mode','') not in ('owner_selected_existing','existing_synthetic')
 or jsonb_typeof(t->'target_receipt') is distinct from 'string' or coalesce(t->>'target_receipt','') !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(t->'issuedMs') is distinct from 'number' or jsonb_typeof(t->'expiresMs') is distinct from 'number'
 or coalesce(t->>'issuedMs','') !~ '^[0-9]{13}$' or coalesce(t->>'expiresMs','') !~ '^[0-9]{13}$'
 then return false;end if;
 issued:=(t->>'issuedMs')::bigint;expires:=(t->>'expiresMs')::bigint;
 if expires<=issued or expires-issued>1800000 then return false;end if;
 subject:=encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(jsonb_build_array('vishar-photo-canary-scope-v1',t->>'user_id',t->>'oauth_client_id',t->>'source',t->>'parent_id',t->>'image_id')),'UTF8'),'sha256'),'hex');
 token_expected:='{"v":1,"issuedMs":'||issued||',"expiresMs":'||expires||',"subjects":["'||subject||'"]}';
 return token=token_expected and payload_sha=encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(t),'UTF8'),'sha256'),'hex');
end $$;
revoke all on function crm_private.image_switch_validate_on_tuple(jsonb,text,text) from public,anon,authenticated,service_role;

create function public.service_store_image_preview_switch_receipt(p_kind text,p_private_digest text,p_record_text text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public,crm_private as $$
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
  or r->>'sourceDeployment' is distinct from 'b2284e01-f53e-44aa-afb0-951d38d7016b'
  then raise exception 'ON receipt phase refused' using errcode='55000';end if;
 else
  select record_text::jsonb into prior from crm_private.mcp_image_preview_switch_receipt where kind='on';
  if not found or r->>'token' is distinct from prior->>'token'
  or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind in ('off','rollback'))
  then raise exception 'ON custody missing or mismatch' using errcode='55000';end if;
  prior_meta:=jsonb_build_object('version',prior->'version','deployment',prior->'deployment','annotations',prior->'annotations','approvalSource',prior->'approvalSource','approvalMarker',prior->'approvalMarker','payloadSha',prior->'payloadSha');
  if p_kind='off' then
   if g.state<>'STOPPED' or r->'priorOnReceipt' is distinct from (prior_meta||jsonb_build_object('token',prior->'token'))
   or r->>'sourceVersion' is distinct from prior->>'version' or r->>'sourceDeployment' is distinct from prior->>'deployment'
   or r->'tuple' is distinct from 'null'::jsonb
   or r->>'version'='1b056d96-1645-47a1-b75f-618f061b5562' or r->>'deployment'='b2284e01-f53e-44aa-afb0-951d38d7016b'
   or r->>'payloadSha' is distinct from encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(r->'priorOnReceipt'),'UTF8'),'sha256'),'hex')
   then raise exception 'OFF receipt phase refused' using errcode='55000';end if;
  else
   if g.state<>'CLOSED' or g.active_slot is not null or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
   or r->'rolledBackOwnReceipt' is distinct from prior_meta or r->'tuple' is distinct from prior->'tuple'
   or r->>'version' is distinct from '1b056d96-1645-47a1-b75f-618f061b5562'
   or r->>'deployment' in (prior->>'deployment','b2284e01-f53e-44aa-afb0-951d38d7016b')
   or r->>'approvalSource' is distinct from prior->>'approvalSource' or r->>'approvalMarker' is distinct from prior->>'approvalMarker' or r->>'payloadSha' is distinct from prior->>'payloadSha'
   or not crm_private.image_switch_annotations(r->'annotations','7408c9c01a64cd23b7b6c8675f9ff853dd093e8a','MCP catalogue rollout 7408c9c01a64cd23b7b6c8675f9ff853dd093e8a run 52570202088/1')
   or r->'retainedScriptAnnotations' is distinct from prior->'annotations'
   then raise exception 'rollback receipt phase refused' using errcode='55000';end if;
  end if;
 end if;
 -- No update/upsert/replay. Exact existing record is retrieved separately.
 insert into crm_private.mcp_image_preview_switch_receipt(kind,private_digest,record_text) values(p_kind,p_private_digest,p_record_text);
 return jsonb_build_object('persisted',true,'kind',p_kind,'privateDigest',p_private_digest);
end $$;

create function public.service_read_image_preview_switch_receipt(p_kind text,p_private_digest text)
returns text language plpgsql stable security definer set search_path=pg_catalog,public,crm_private as $$
declare result text;
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501';end if;
 if p_kind not in ('on','off','rollback') or p_kind is null or p_private_digest is null or p_private_digest !~ '^[a-f0-9]{64}$' then return null;end if;
 select r.record_text into result from crm_private.mcp_image_preview_switch_receipt r where r.kind=p_kind and r.private_digest=p_private_digest;
 return result;
end $$;
-- Safe aggregate only, no private record or selector enumeration.
create function public.service_image_preview_switch_custody_state()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,crm_private as $$
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501';end if;
 return jsonb_build_object('on',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='on'),
 'off',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='off'),
 'rollback',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='rollback'));
end $$;
revoke all on function public.service_store_image_preview_switch_receipt(text,text,text),public.service_read_image_preview_switch_receipt(text,text),public.service_image_preview_switch_custody_state() from public,anon,authenticated,service_role;
grant execute on function public.service_store_image_preview_switch_receipt(text,text,text),public.service_read_image_preview_switch_receipt(text,text),public.service_image_preview_switch_custody_state() to service_role;

-- One scoped owner-selected admission: an earlier read-only Storage assertion
-- is NOT authority to admit a newer object at the same file id. Existing
-- admission resolves object and locks gate; compare its immutable result
-- within this same transaction, so mismatch rolls back permit/event/gate.
create function public.service_admit_image_preview_canary_exact(
 p_on_digest text,p_expected_text text,p_expires_at timestamptz,p_decision_ref text
) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public,crm_private as $$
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
 or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind in ('off','rollback'))
 then raise exception 'scoped admission gate refused' using errcode='55000';end if;
 select record_text::jsonb into r from crm_private.mcp_image_preview_switch_receipt where kind='on' and private_digest=p_on_digest;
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
end $$;
revoke all on function public.service_admit_image_preview_canary_exact(text,text,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.service_admit_image_preview_canary_exact(text,text,timestamptz,text) to service_role;
)
 or jsonb_typeof(t->'source') is distinct from 'string' or coalesce(t->>'source','') not in ('enquiry','project','message')
 or jsonb_typeof(t->'target_mode') is distinct from 'string' or coalesce(t->>'target_mode','') not in ('owner_selected_existing','existing_synthetic')
 or jsonb_typeof(t->'target_receipt') is distinct from 'string' or coalesce(t->>'target_receipt','') !~ '^[a-f0-9]{64}$'
 or jsonb_typeof(t->'issuedMs') is distinct from 'number' or jsonb_typeof(t->'expiresMs') is distinct from 'number'
 or coalesce(t->>'issuedMs','') !~ '^[0-9]{13}$' or coalesce(t->>'expiresMs','') !~ '^[0-9]{13}$'
 then return false;end if;
 issued:=(t->>'issuedMs')::bigint;expires:=(t->>'expiresMs')::bigint;
 if expires<=issued or expires-issued>1800000 then return false;end if;
 subject:=encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(jsonb_build_array('vishar-photo-canary-scope-v1',t->>'user_id',t->>'oauth_client_id',t->>'source',t->>'parent_id',t->>'image_id')),'UTF8'),'sha256'),'hex');
 token_expected:='{"v":1,"issuedMs":'||issued||',"expiresMs":'||expires||',"subjects":["'||subject||'"]}';
 return token=token_expected and payload_sha=encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(t),'UTF8'),'sha256'),'hex');
end $$;
revoke all on function crm_private.image_switch_validate_on_tuple(jsonb,text,text) from public,anon,authenticated,service_role;

create function public.service_store_image_preview_switch_receipt(p_kind text,p_private_digest text,p_record_text text)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public,crm_private as $$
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
  or r->>'sourceDeployment' is distinct from 'b2284e01-f53e-44aa-afb0-951d38d7016b'
  then raise exception 'ON receipt phase refused' using errcode='55000';end if;
 else
  select record_text::jsonb into prior from crm_private.mcp_image_preview_switch_receipt where kind='on';
  if not found or r->>'token' is distinct from prior->>'token'
  or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind in ('off','rollback'))
  then raise exception 'ON custody missing or mismatch' using errcode='55000';end if;
  prior_meta:=jsonb_build_object('version',prior->'version','deployment',prior->'deployment','annotations',prior->'annotations','approvalSource',prior->'approvalSource','approvalMarker',prior->'approvalMarker','payloadSha',prior->'payloadSha');
  if p_kind='off' then
   if g.state<>'STOPPED' or r->'priorOnReceipt' is distinct from (prior_meta||jsonb_build_object('token',prior->'token'))
   or r->>'sourceVersion' is distinct from prior->>'version' or r->>'sourceDeployment' is distinct from prior->>'deployment'
   or r->'tuple' is distinct from 'null'::jsonb
   or r->>'version'='1b056d96-1645-47a1-b75f-618f061b5562' or r->>'deployment'='b2284e01-f53e-44aa-afb0-951d38d7016b'
   or r->>'payloadSha' is distinct from encode(extensions.digest(convert_to(crm_private.image_switch_receipt_canonical(r->'priorOnReceipt'),'UTF8'),'sha256'),'hex')
   then raise exception 'OFF receipt phase refused' using errcode='55000';end if;
  else
   if g.state<>'CLOSED' or g.active_slot is not null or exists(select 1 from crm_private.mcp_image_preview_canary_permit)
   or r->'rolledBackOwnReceipt' is distinct from prior_meta or r->'tuple' is distinct from prior->'tuple'
   or r->>'version' is distinct from '1b056d96-1645-47a1-b75f-618f061b5562'
   or r->>'deployment' in (prior->>'deployment','b2284e01-f53e-44aa-afb0-951d38d7016b')
   or r->>'approvalSource' is distinct from prior->>'approvalSource' or r->>'approvalMarker' is distinct from prior->>'approvalMarker' or r->>'payloadSha' is distinct from prior->>'payloadSha'
   or not crm_private.image_switch_annotations(r->'annotations','7408c9c01a64cd23b7b6c8675f9ff853dd093e8a','MCP catalogue rollout 7408c9c01a64cd23b7b6c8675f9ff853dd093e8a run 52570202088/1')
   or r->'retainedScriptAnnotations' is distinct from prior->'annotations'
   then raise exception 'rollback receipt phase refused' using errcode='55000';end if;
  end if;
 end if;
 -- No update/upsert/replay. Exact existing record is retrieved separately.
 insert into crm_private.mcp_image_preview_switch_receipt(kind,private_digest,record_text) values(p_kind,p_private_digest,p_record_text);
 return jsonb_build_object('persisted',true,'kind',p_kind,'privateDigest',p_private_digest);
end $$;

create function public.service_read_image_preview_switch_receipt(p_kind text,p_private_digest text)
returns text language plpgsql stable security definer set search_path=pg_catalog,public,crm_private as $$
declare result text;
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501';end if;
 if p_kind not in ('on','off','rollback') or p_kind is null or p_private_digest is null or p_private_digest !~ '^[a-f0-9]{64}$' then return null;end if;
 select r.record_text into result from crm_private.mcp_image_preview_switch_receipt r where r.kind=p_kind and r.private_digest=p_private_digest;
 return result;
end $$;
-- Safe aggregate only, no private record or selector enumeration.
create function public.service_image_preview_switch_custody_state()
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,crm_private as $$
begin
 if not crm_private.is_service_backend() then raise exception 'receipt authority refused' using errcode='42501';end if;
 return jsonb_build_object('on',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='on'),
 'off',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='off'),
 'rollback',exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind='rollback'));
end $$;
revoke all on function public.service_store_image_preview_switch_receipt(text,text,text),public.service_read_image_preview_switch_receipt(text,text),public.service_image_preview_switch_custody_state() from public,anon,authenticated,service_role;
grant execute on function public.service_store_image_preview_switch_receipt(text,text,text),public.service_read_image_preview_switch_receipt(text,text),public.service_image_preview_switch_custody_state() to service_role;

-- One scoped owner-selected admission: an earlier read-only Storage assertion
-- is NOT authority to admit a newer object at the same file id. Existing
-- admission resolves object and locks gate; compare its immutable result
-- within this same transaction, so mismatch rolls back permit/event/gate.
create function public.service_admit_image_preview_canary_exact(
 p_on_digest text,p_expected_text text,p_expires_at timestamptz,p_decision_ref text
) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public,crm_private as $$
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
 or exists(select 1 from crm_private.mcp_image_preview_switch_receipt where kind in ('off','rollback'))
 then raise exception 'scoped admission gate refused' using errcode='55000';end if;
 select record_text::jsonb into r from crm_private.mcp_image_preview_switch_receipt where kind='on' and private_digest=p_on_digest;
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
end $$;
revoke all on function public.service_admit_image_preview_canary_exact(text,text,timestamptz,text) from public,anon,authenticated,service_role;
grant execute on function public.service_admit_image_preview_canary_exact(text,text,timestamptz,text) to service_role;
