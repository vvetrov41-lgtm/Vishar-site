-- Additive follow-up to storage-byte-candidate.sql, not a migration.
-- An admitted attempt never changes digest, length or target path.
alter table crm_private.reference_byte_probe_manifest
 add column attempt_id uuid,
 add column admitted_digest text check(admitted_digest ~ '^[0-9a-f]{64}$'),
 add column admitted_size integer check(admitted_size between 1 and 4194304),
 add column admitted_mime text check(admitted_mime in ('image/png','image/jpeg','image/webp')),
 add column admitted_at timestamptz,
 add column verified_object_id uuid,
 add column verified_object_version text,
 add constraint admission_shape check (
  (attempt_id is null and admitted_digest is null and admitted_size is null and admitted_mime is null and admitted_at is null)
  or (attempt_id is not null and admitted_digest is not null and admitted_size is not null and admitted_mime is not null and admitted_at is not null)
 );
-- The v1 read-only admission and digest-only settlement must not survive.
drop function crm_private.reference_byte_probe_start(uuid);
drop function crm_private.reference_byte_probe_finish(uuid,text);

create function crm_private.reference_transfer_state(g uuid)
returns jsonb language sql stable security invoker
set search_path=pg_catalog,public,crm_private as $$
 select jsonb_build_object('generation',r.generation,'state',r.state,
   'sourcePath',r.source_path,'targetPath',r.target_path,'attempt',r.attempt_id,
   'digest',r.admitted_digest,'size',r.admitted_size,'mime',r.admitted_mime)
 from crm_private.reference_byte_probe_manifest r
 where r.generation=g and auth.uid() is not null
   and public.can_manage_artist(r.artist_id)
   and crm_private.client_in_artist_scope(r.client_id,r.artist_id)
$$;

create function crm_private.reference_transfer_admit(g uuid,d text,n integer,t text)
returns jsonb language plpgsql security invoker
set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.reference_byte_probe_manifest; enabled_now boolean; created_now boolean:=false;
begin
 -- Gate shared lock orders admission against disabling. Row lock orders it
 -- against cancellation/finalization; no lock held over external HTTP.
 select enabled into enabled_now from crm_private.reference_byte_probe_gate for share;
 select * into r from crm_private.reference_byte_probe_manifest where generation=g for update;
 if not found or auth.uid() is null or not public.can_manage_artist(r.artist_id)
   or not crm_private.client_in_artist_scope(r.client_id,r.artist_id) or r.state<>'pending'
   or not exists(select 1 from crm_private.client_reference_message_source_candidate(r.artist_id,r.client_id,r.message_id) s
                 where s.storage_path=r.source_path) then return null; end if;
 if d is null or d !~ '^[0-9a-f]{64}$' or n is null or n not between 1 and 4194304 or
   t is null or t not in ('image/png','image/jpeg','image/webp') or
   split_part(r.target_path,'.',2)<>(case t when 'image/png' then 'png' when 'image/jpeg' then 'jpg' else 'webp' end) then return null; end if;
 if r.attempt_id is null then
   if not coalesce(enabled_now,false) then return null; end if;
   update crm_private.reference_byte_probe_manifest
    set attempt_id=gen_random_uuid(),admitted_digest=d,admitted_size=n,admitted_mime=t,admitted_at=now()
    where generation=g returning * into r;
   created_now:=true;
 elsif r.admitted_digest<>d or r.admitted_size<>n or r.admitted_mime<>t then return null;
 end if;
 return crm_private.reference_transfer_state(g)||jsonb_build_object('admittedNow',created_now);
end $$;

create function crm_private.reference_transfer_object(g uuid, a uuid)
returns jsonb language sql stable security invoker
set search_path=pg_catalog,public,crm_private as $$
 select jsonb_build_object('id',o.id,'version',o.version)
 from crm_private.reference_byte_probe_manifest r
 join storage.objects o on o.bucket_id='crm-files' and o.name=r.target_path
 where r.generation=g and r.attempt_id=a and r.state='pending' and o.version is not null
 and auth.uid() is not null and public.can_manage_artist(r.artist_id)
 and crm_private.client_in_artist_scope(r.client_id,r.artist_id)
 and exists(select 1 from crm_private.client_reference_message_source_candidate(r.artist_id,r.client_id,r.message_id) s
            where s.storage_path=r.source_path)
$$;

create function crm_private.reference_transfer_finish(g uuid,a uuid,d text,n integer,t text,oid uuid,ov text)
returns text language plpgsql security invoker
set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.reference_byte_probe_manifest;
begin
 select * into r from crm_private.reference_byte_probe_manifest where generation=g for update;
 if not found or auth.uid() is null or not public.can_manage_artist(r.artist_id)
 or not crm_private.client_in_artist_scope(r.client_id,r.artist_id) then return 'denied'; end if;
 if r.state<>'pending' then return r.state; end if;
 if r.attempt_id is null or a is distinct from r.attempt_id or d is distinct from r.admitted_digest
   or n is distinct from r.admitted_size or t is distinct from r.admitted_mime
   or oid is null or ov is null then return 'not_verified'; end if;
 if not exists(select 1 from crm_private.client_reference_message_source_candidate(r.artist_id,r.client_id,r.message_id) s
            where s.storage_path=r.source_path) then return 'denied'; end if;
 -- Bind the trusted byte observation to current exact Storage row identity.
 -- The trusted writer must enforce no-upsert; no browser mutation grants.
 if not exists(select 1 from storage.objects o where o.bucket_id='crm-files' and o.name=r.target_path
   and o.id=oid and o.version=ov) then return 'not_verified'; end if;
 update crm_private.reference_byte_probe_manifest set state='ready',digest=d,
  verified_object_id=oid,verified_object_version=ov where generation=g;
 return 'ready';
end $$;
revoke all on function crm_private.reference_transfer_state(uuid),
 crm_private.reference_transfer_admit(uuid,text,integer,text),
 crm_private.reference_transfer_object(uuid,uuid),
 crm_private.reference_transfer_finish(uuid,uuid,text,integer,text,uuid,text)
 from public,anon,authenticated,service_role;

-- Ready-only authorization for a trusted actor-bound read adapter. This does
-- not grant Storage access directly or introduce any public RPC. The exact
-- object identity must still match; source retirement does not affect copies.
create function crm_private.reference_transfer_ready(a uuid,c uuid,g uuid)
returns jsonb language sql stable security invoker
set search_path=pg_catalog,public,crm_private as $$
 select jsonb_build_object('generation',r.generation,'attempt',r.attempt_id,
 'targetPath',r.target_path,'digest',r.admitted_digest,'size',r.admitted_size,
 'mime',r.admitted_mime,'object',jsonb_build_object('id',o.id,'version',o.version))
 from crm_private.reference_byte_probe_manifest r
 join storage.objects o on o.bucket_id='crm-files' and o.name=r.target_path
  and o.id=r.verified_object_id and o.version=r.verified_object_version
 where r.generation=g and r.artist_id=a and r.client_id=c and r.state='ready'
 and r.attempt_id is not null and r.digest=r.admitted_digest
 and auth.uid() is not null and public.can_access_artist(a)
 and crm_private.client_in_artist_scope(c,a)
$$;
revoke all on function crm_private.reference_transfer_ready(uuid,uuid,uuid)
 from public,anon,authenticated,service_role;
