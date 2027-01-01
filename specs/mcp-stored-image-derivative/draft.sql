-- SOURCE ONLY. No timestamp or manifest slot; OFF until separately reviewed.
-- Fixed scope: ready large enquiry reference, same actor's original resolver.
create table crm_private.enquiry_image_derivatives (
  image_id uuid not null,
  original jsonb not null,
  path text primary key,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size integer not null check (byte_size between 1 and 409600),
  state text not null check (state in ('reserved','ready','cleanup','cleaned')),
  derivative_object_id uuid,
  derivative_updated_at timestamptz,
  created_at timestamptz not null default now(),
  cleanup_claimed_at timestamptz,
  cleaned_at timestamptz,
  cleanup_seen_ids uuid[] not null default '{}'::uuid[],
  check (cardinality(cleanup_seen_ids)<=32),
  algorithm text not null check (algorithm='jpeg-wasm-v1'),
  unique(image_id, original, algorithm),
  check (state<>'ready' or (derivative_object_id is not null and derivative_updated_at is not null))
);
alter table crm_private.enquiry_image_derivatives enable row level security;
revoke all on crm_private.enquiry_image_derivatives from public,anon,authenticated,service_role;

-- Returns only the exact claimed job's present original revision.
create function public.service_prepare_enquiry_derivative(p_job_id uuid,p_lease_token uuid)
returns jsonb language sql stable security definer
set search_path=pg_catalog,public,crm_private as $$
  select jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,'object_id',o.id,'version',to_jsonb(o)->>'version',
      'updated_at',o.updated_at,'byte_size',f.byte_size,'mime_type',f.mime_type)
  from public.crm_agent_jobs j
  join public.enquiry_files f on f.id=j.enquiry_file_id and f.upload_state='ready'
  join public.enquiries e on e.id=f.enquiry_id and e.artist_id=j.artist_id and e.client_id=j.client_id and e.archived_at is null
  join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
  where crm_private.is_service_backend() and j.id=p_job_id and j.lease_token=p_lease_token
    and j.status='processing' and j.lease_until>clock_timestamp() and j.job_type='analyze_reference_image'
    and f.mime_type in ('image/jpeg','image/png','image/webp')
    and f.byte_size between 1048577 and 4194304
    and o.metadata->>'size'=f.byte_size::text and o.metadata->>'mimetype'=f.mime_type
    and coalesce(to_jsonb(o)->>'version','')<>''
    and f.storage_path='clients/'||e.client_id||'/enquiries/'||e.id||'/references/'||f.id||'.'||f.safe_extension
$$;

create function crm_private.reserve_enquiry_derivative(v jsonb,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.enquiry_image_derivatives%rowtype; p text;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  if v is null or v is distinct from p_original or p_sha256 !~ '^[0-9a-f]{64}$' or p_byte_size not between 1 and 409600 then
    return jsonb_build_object('status','refused'); end if;
  p:='mcp-enquiry-previews/'||(v->>'image_id')||'/'||(v->>'object_id')||'/jpeg-wasm-v1/'||p_sha256||'.jpg';
  insert into crm_private.enquiry_image_derivatives(image_id,original,path,sha256,byte_size,state,algorithm)
  values((v->>'image_id')::uuid,v,p,p_sha256,p_byte_size,'reserved','jpeg-wasm-v1') on conflict do nothing
  returning * into r;
  if found then return jsonb_build_object('status','upload','path',p); end if;
  select * into r from crm_private.enquiry_image_derivatives where image_id=(v->>'image_id')::uuid and original=v;
  if r.path=p and r.byte_size=p_byte_size and r.state='ready' then return jsonb_build_object('status','ready','path',p); end if;
  -- Ambiguous reservation is never retried or overwritten.
  return jsonb_build_object('status','refused');
end $$;

create function crm_private.finalize_enquiry_derivative(v jsonb,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.enquiry_image_derivatives%rowtype; o storage.objects%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  if v is null or v is distinct from p_original then return jsonb_build_object('status','refused'); end if;
  select * into r from crm_private.enquiry_image_derivatives where image_id=(v->>'image_id')::uuid and original=v and sha256=p_sha256 and byte_size=p_byte_size and state='reserved' for update;
  if not found then return jsonb_build_object('status','refused'); end if;
  select * into o from storage.objects where bucket_id='crm-files' and name=r.path
    and metadata->>'size'=p_byte_size::text and metadata->>'mimetype'='image/jpeg';
  if not found then return jsonb_build_object('status','refused'); end if;
  update crm_private.enquiry_image_derivatives set state='ready',derivative_object_id=o.id,derivative_updated_at=o.updated_at where path=r.path;
  return jsonb_build_object('status','ready');
end $$;

-- Completed exact owner-selected reference; no existing model job is requeued.
create function public.service_prepare_completed_enquiry_derivative(p_enquiry_id uuid,p_image_id uuid,p_object_id uuid,p_version text)
returns jsonb language sql stable security definer set search_path=pg_catalog,public,crm_private as $$
  select jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,'object_id',o.id,
    'version',to_jsonb(o)->>'version','updated_at',o.updated_at,'byte_size',f.byte_size,'mime_type',f.mime_type)
  from public.enquiry_files f join public.enquiries e on e.id=f.enquiry_id and e.archived_at is null
  join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
  where crm_private.is_service_backend() and f.enquiry_id=p_enquiry_id and f.id=p_image_id
    and f.upload_state='ready' and o.id=p_object_id and to_jsonb(o)->>'version'=p_version and p_version<>''
    and f.mime_type in ('image/jpeg','image/png','image/webp') and f.byte_size between 1048577 and 4194304
    and o.metadata->>'size'=f.byte_size::text and o.metadata->>'mimetype'=f.mime_type
    and f.storage_path='clients/'||e.client_id||'/enquiries/'||e.id||'/references/'||f.id||'.'||f.safe_extension
    and exists(select 1 from public.crm_agent_jobs j where j.enquiry_file_id=f.id and j.enquiry_id=e.id
        and j.artist_id=e.artist_id and j.client_id=e.client_id and j.job_type='analyze_reference_image' and j.status='succeeded')
$$;
create function public.service_reserve_enquiry_derivative(p_job_id uuid,p_lease_token uuid,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language sql security definer set search_path=pg_catalog,public,crm_private as $$
 select crm_private.reserve_enquiry_derivative(public.service_prepare_enquiry_derivative(p_job_id,p_lease_token),p_original,p_sha256,p_byte_size)
$$;
create function public.service_reserve_completed_enquiry_derivative(p_enquiry_id uuid,p_image_id uuid,p_object_id uuid,p_version text,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language sql security definer set search_path=pg_catalog,public,crm_private as $$
 select crm_private.reserve_enquiry_derivative(public.service_prepare_completed_enquiry_derivative(p_enquiry_id,p_image_id,p_object_id,p_version),p_original,p_sha256,p_byte_size)
$$;
create function public.service_finalize_enquiry_derivative(p_job_id uuid,p_lease_token uuid,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language sql security definer set search_path=pg_catalog,public,crm_private as $$
 select crm_private.finalize_enquiry_derivative(public.service_prepare_enquiry_derivative(p_job_id,p_lease_token),p_original,p_sha256,p_byte_size)
$$;
create function public.service_finalize_completed_enquiry_derivative(p_enquiry_id uuid,p_image_id uuid,p_object_id uuid,p_version text,p_original jsonb,p_sha256 text,p_byte_size integer)
returns jsonb language sql security definer set search_path=pg_catalog,public,crm_private as $$
 select crm_private.finalize_enquiry_derivative(public.service_prepare_completed_enquiry_derivative(p_enquiry_id,p_image_id,p_object_id,p_version),p_original,p_sha256,p_byte_size)
$$;
-- Reuse the original actor resolver (scope + original current version); no
-- inherited actor or caller-supplied path. Storage policy separately checks
-- derivative membership against the original current object and artist.
create function public.gpt_resolve_stored_enquiry_derivative(p_source text,p_parent_id uuid,p_image_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public,crm_private as $$
declare v jsonb; result jsonb;
begin
  if p_source is distinct from 'enquiry' then raise exception 'image unavailable' using errcode='42501'; end if;
  v:=public.gpt_resolve_private_image('enquiry',p_parent_id,p_image_id);
  select jsonb_build_object('algorithm',r.algorithm,'bucket','crm-files','path',r.path,'mime_type','image/jpeg',
    'byte_size',r.byte_size,'object_id',o.id,'updated_at',o.updated_at,'sha256',r.sha256)
  into result from crm_private.enquiry_image_derivatives r
  join storage.objects o on o.bucket_id='crm-files' and o.name=r.path
    and o.id=r.derivative_object_id and o.updated_at=r.derivative_updated_at
    and o.metadata->>'size'=r.byte_size::text and o.metadata->>'mimetype'='image/jpeg'
  where r.image_id=p_image_id and r.state='ready' and r.algorithm='jpeg-wasm-v1'
    and r.original=jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',p_image_id,'path',v->>'path','object_id',v->>'object_id','version',v->>'version',
       'updated_at',v->'updated_at','byte_size',v->'byte_size','mime_type',v->>'mime_type');
  if result is null then raise exception 'image unavailable' using errcode='42501'; end if;
  return result;
end $$;

create function crm_private.stored_enquiry_derivative_readable(p_name text)
returns boolean language sql stable security definer set search_path=pg_catalog,public,crm_private as $$
  select exists(select 1 from crm_private.enquiry_image_derivatives r
    join public.enquiry_files f on f.id=r.image_id and f.upload_state='ready'
    join public.enquiries e on e.id=f.enquiry_id and e.archived_at is null
    join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
    join storage.objects d on d.bucket_id='crm-files' and d.name=r.path and d.id=r.derivative_object_id and d.updated_at=r.derivative_updated_at
    where r.path=p_name and r.state='ready' and r.algorithm='jpeg-wasm-v1' and public.crm_storage_object_readable(f.storage_path)
      and r.original=jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,'object_id',o.id,'version',to_jsonb(o)->>'version','updated_at',o.updated_at,
          'byte_size',f.byte_size,'mime_type',f.mime_type)
      and o.metadata->>'size'=f.byte_size::text and o.metadata->>'mimetype'=f.mime_type
      and d.metadata->>'size'=r.byte_size::text and d.metadata->>'mimetype'='image/jpeg');
$$;
-- Separate narrow SELECT only; no changes to existing original policies.
-- Registry must be retained for owner-controlled exact orphan/erasure cleanup.
-- Physical erasure integration and retention review are required before activation.
create policy crm_stored_enquiry_derivative_read on storage.objects for select to authenticated
using (bucket_id='crm-files' and crm_private.stored_enquiry_derivative_readable(name));
revoke all on function crm_private.stored_enquiry_derivative_readable(text) from public,anon,authenticated,service_role;
grant execute on function crm_private.stored_enquiry_derivative_readable(text) to authenticated;
revoke all on function public.gpt_resolve_stored_enquiry_derivative(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.gpt_resolve_stored_enquiry_derivative(text,uuid,uuid) to authenticated;
revoke all on function public.service_prepare_enquiry_derivative(uuid,uuid),
 public.service_reserve_enquiry_derivative(uuid,uuid,jsonb,text,integer),
 public.service_finalize_enquiry_derivative(uuid,uuid,jsonb,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.service_prepare_enquiry_derivative(uuid,uuid),
 public.service_reserve_enquiry_derivative(uuid,uuid,jsonb,text,integer),
 public.service_finalize_enquiry_derivative(uuid,uuid,jsonb,text,integer) to service_role;

revoke all on function crm_private.reserve_enquiry_derivative(jsonb,jsonb,text,integer),crm_private.finalize_enquiry_derivative(jsonb,jsonb,text,integer) from public,anon,authenticated,service_role;
revoke all on function public.service_prepare_completed_enquiry_derivative(uuid,uuid,uuid,text),
 public.service_reserve_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer),
 public.service_finalize_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.service_prepare_completed_enquiry_derivative(uuid,uuid,uuid,text),
 public.service_reserve_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer),
 public.service_finalize_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer) to service_role;

-- Existing Storage DELETE endpoint, service-only exact stale/orphan custody.
-- Never deletes an original. Tombstone remains so an uncertain removal/upload
-- cannot be replayed or silently recreate a deleted derivative.
create function public.service_claim_enquiry_derivative_cleanup(p_path text,p_sha256 text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.enquiry_image_derivatives%rowtype; d storage.objects%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select * into r from crm_private.enquiry_image_derivatives where path=p_path and sha256=p_sha256 for update;
  if not found or r.state not in ('ready','reserved','cleanup','cleaned') or r.path <>
     'mcp-enquiry-previews/'||r.image_id||'/'||(r.original->>'object_id')||'/jpeg-wasm-v1/'||r.sha256||'.jpg' then
    return jsonb_build_object('status','refused'); end if;
  -- Do not race a possible upload. Ready object cannot become reserved again.
  if r.state='reserved' and r.created_at>clock_timestamp()-interval '15 minutes' then
    return jsonb_build_object('status','refused'); end if;
  if r.state='ready' and exists(select 1 from public.enquiry_files f join public.enquiries e on e.id=f.enquiry_id
    join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
    where f.id=r.image_id and f.upload_state='ready' and e.archived_at is null
      and r.original=jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,
        'object_id',o.id,'version',to_jsonb(o)->>'version','updated_at',o.updated_at,'byte_size',f.byte_size,'mime_type',f.mime_type))
  then return jsonb_build_object('status','refused'); end if;
  select * into d from storage.objects where bucket_id='crm-files' and name=r.path;
  -- Age is not an upload fence. A confirmed-absent tombstone is eligible
  -- again only for a newly observed exact object identity. An unknown prior
  -- delete is never repeated against the same object, even after expiry.
  if r.state='cleaned' and (r.cleaned_at is null or d.id is null) then
    return jsonb_build_object('status','refused'); end if;
  if r.state='cleanup' and (r.cleanup_claimed_at is null or r.cleanup_claimed_at>clock_timestamp()-interval '15 minutes') then
    return jsonb_build_object('status','refused'); end if;
  if d.id is not null and (d.id=any(r.cleanup_seen_ids) or cardinality(r.cleanup_seen_ids)>=32
    or d.metadata->>'size' is distinct from r.byte_size::text or d.metadata->>'mimetype' is distinct from 'image/jpeg'
    or (r.state='ready' and (d.id is distinct from r.derivative_object_id or d.updated_at is distinct from r.derivative_updated_at)))
  then return jsonb_build_object('status','refused'); end if;
  update crm_private.enquiry_image_derivatives set state='cleanup',derivative_object_id=d.id,derivative_updated_at=d.updated_at,
    cleanup_claimed_at=clock_timestamp(),
    cleanup_seen_ids=case when d.id is null then cleanup_seen_ids else array_append(cleanup_seen_ids,d.id) end
  where path=r.path;
  return jsonb_build_object('status','claimed','path',r.path,'sha256',r.sha256,'byte_size',r.byte_size,
    'object_id',d.id,'updated_at',d.updated_at);
end $$;
create function public.service_confirm_enquiry_derivative_cleanup(p_path text,p_sha256 text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  update crm_private.enquiry_image_derivatives r set state='cleaned',cleaned_at=clock_timestamp() where r.path=p_path and r.sha256=p_sha256 and r.state='cleanup'
    and not exists(select 1 from storage.objects d where d.bucket_id='crm-files' and d.name=r.path);
  return jsonb_build_object('status',case when found then 'cleaned' else 'refused' end);
end $$;
revoke all on function public.service_claim_enquiry_derivative_cleanup(text,text),public.service_confirm_enquiry_derivative_cleanup(text,text) from public,anon,authenticated,service_role;
grant execute on function public.service_claim_enquiry_derivative_cleanup(text,text),public.service_confirm_enquiry_derivative_cleanup(text,text) to service_role;
-- One candidate from the existing service drain, not a new queue or broad
-- list. Claim still rechecks custody and exact current original.
create function public.service_pick_enquiry_derivative_cleanup()
returns jsonb language sql stable security definer set search_path=pg_catalog,public,crm_private as $$
 select jsonb_build_object('path',r.path,'sha256',r.sha256) from crm_private.enquiry_image_derivatives r
 where crm_private.is_service_backend() and (
   (r.state='reserved' and r.created_at<=clock_timestamp()-interval '15 minutes') or
   -- No stable absent cleaned row is picked; prior unknown with same object
   -- is not retried. An expired unknown can settle observed absence or a new
   -- exact, previously unseen identity, not the prior uncertain DELETE.
   (r.state='cleaned' and r.cleaned_at is not null and exists(select 1 from storage.objects d
     where d.bucket_id='crm-files' and d.name=r.path and not(d.id=any(r.cleanup_seen_ids))
       and cardinality(r.cleanup_seen_ids)<32 and d.metadata->>'size'=r.byte_size::text and d.metadata->>'mimetype'='image/jpeg')) or
   (r.state='cleanup' and r.cleanup_claimed_at<=clock_timestamp()-interval '15 minutes' and (
     not exists(select 1 from storage.objects d where d.bucket_id='crm-files' and d.name=r.path) or
     exists(select 1 from storage.objects d where d.bucket_id='crm-files' and d.name=r.path
       and not(d.id=any(r.cleanup_seen_ids)) and cardinality(r.cleanup_seen_ids)<32
       and d.metadata->>'size'=r.byte_size::text and d.metadata->>'mimetype'='image/jpeg'))) or
   (r.state='ready' and not exists(select 1 from public.enquiry_files f join public.enquiries e on e.id=f.enquiry_id
    join storage.objects o on o.bucket_id='crm-files' and o.name=f.storage_path
    where f.id=r.image_id and f.upload_state='ready' and e.archived_at is null
      and r.original=jsonb_build_object('algorithm','jpeg-wasm-v1','image_id',f.id,'path',f.storage_path,
        'object_id',o.id,'version',to_jsonb(o)->>'version','updated_at',o.updated_at,'byte_size',f.byte_size,'mime_type',f.mime_type))))
 order by r.created_at,r.path limit 1
$$;
create function public.service_verify_enquiry_derivative_cleanup(p_path text,p_sha256 text,p_object_id uuid,p_updated_at timestamptz)
returns boolean language sql stable security definer set search_path=pg_catalog,public,crm_private as $$
 select crm_private.is_service_backend() and exists(select 1 from crm_private.enquiry_image_derivatives r
 join storage.objects d on d.bucket_id='crm-files' and d.name=r.path
 where r.path=p_path and r.sha256=p_sha256 and r.state='cleanup'
 and r.derivative_object_id=p_object_id and r.derivative_updated_at=p_updated_at
 and d.id=p_object_id and d.updated_at=p_updated_at and d.metadata->>'size'=r.byte_size::text and d.metadata->>'mimetype'='image/jpeg')
$$;
revoke all on function public.service_pick_enquiry_derivative_cleanup(),public.service_verify_enquiry_derivative_cleanup(text,text,uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.service_pick_enquiry_derivative_cleanup(),public.service_verify_enquiry_derivative_cleanup(text,text,uuid,timestamptz) to service_role;
