-- Private, default-off installed-schema candidate. NOT an installed migration.
-- The trusted caller owns authenticated identity, byte verification and the
-- external Storage operation. No public RPC or Storage policy changes here.
create table crm_private.reference_byte_probe_gate(enabled boolean not null);
insert into crm_private.reference_byte_probe_gate values(false);
create table crm_private.reference_byte_probe_manifest(
 generation uuid primary key default gen_random_uuid(),
 artist_id uuid not null, client_id uuid not null, message_id uuid not null,
 request_key uuid not null, source_path text not null, target_path text unique,
 state text not null default 'pending' check(state in ('pending','ready','cancelled')),
 digest text check(digest ~ '^[0-9a-f]{64}$'),
 unique(artist_id,client_id,request_key)
);
create unique index reference_byte_probe_active
 on crm_private.reference_byte_probe_manifest(artist_id,client_id,message_id)
 where state in ('pending','ready');
alter table crm_private.reference_byte_probe_gate enable row level security;
alter table crm_private.reference_byte_probe_manifest enable row level security;
revoke all on crm_private.reference_byte_probe_gate,crm_private.reference_byte_probe_manifest
 from public,anon,authenticated,service_role;

create function crm_private.reference_byte_probe_prepare(a uuid,c uuid,m uuid,k uuid)
returns uuid language plpgsql security invoker
set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.reference_byte_probe_manifest; src text; g uuid;
begin
 if auth.uid() is null or not public.can_manage_artist(a)
   or not crm_private.client_in_artist_scope(c,a) then return null; end if;
 perform pg_advisory_xact_lock(hashtextextended(a::text||':'||c::text,0));
 select * into r from crm_private.reference_byte_probe_manifest
 where artist_id=a and client_id=c and request_key=k;
 if found then
   if r.message_id<>m then return null; end if;
   return r.generation;
 end if;
 if not (select enabled from crm_private.reference_byte_probe_gate) then return null; end if;
 select storage_path into src from crm_private.client_reference_message_source_candidate(a,c,m);
 if src is null then return null; end if;
 if exists(select 1 from crm_private.reference_byte_probe_manifest
   where artist_id=a and client_id=c and message_id=m and state in ('pending','ready')) then return null; end if;
 g:=gen_random_uuid();
 insert into crm_private.reference_byte_probe_manifest(generation,artist_id,client_id,message_id,request_key,source_path,target_path)
 values(g,a,c,m,k,src,'artists/'||a||'/clients/'||c||'/references/'||g||'.'||split_part(src,'.',2));
 return g;
end $$;

-- Authorize the beginning of an actual write. This is not an atomic fence
-- across the Storage service; cancellation is durable and late bytes retained.
create function crm_private.reference_byte_probe_start(g uuid)
returns text language sql stable security invoker
set search_path=pg_catalog,public,crm_private as $$
 select r.target_path from crm_private.reference_byte_probe_manifest r
 where r.generation=g and r.state='pending'
 and (select enabled from crm_private.reference_byte_probe_gate)
 and exists(select 1 from crm_private.client_reference_message_source_candidate(r.artist_id,r.client_id,r.message_id) s
            where s.storage_path=r.source_path)
$$;

create function crm_private.reference_byte_probe_cancel(g uuid)
returns text language plpgsql security invoker
set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.reference_byte_probe_manifest;
begin
 select * into r from crm_private.reference_byte_probe_manifest where generation=g for update;
 if not found or auth.uid() is null or not public.can_manage_artist(r.artist_id)
 or not crm_private.client_in_artist_scope(r.client_id,r.artist_id) then return 'denied'; end if;
 if r.state<>'pending' then return r.state; end if;
 update crm_private.reference_byte_probe_manifest set state='cancelled' where generation=g;
 return 'cancelled';
end $$;

-- digest is a TRUSTED backend result from verified actual readback bytes;
-- not a browser argument. This does not prove digest in SQL or bind an
-- external write transaction. Never expose this helper as a public endpoint.
create function crm_private.reference_byte_probe_finish(g uuid,verified_digest text)
returns text language plpgsql security invoker
set search_path=pg_catalog,public,crm_private as $$
declare r crm_private.reference_byte_probe_manifest;
begin
 select * into r from crm_private.reference_byte_probe_manifest where generation=g for update;
 if not found or auth.uid() is null or not public.can_manage_artist(r.artist_id)
 or not crm_private.client_in_artist_scope(r.client_id,r.artist_id) then return 'denied'; end if;
 if r.state<>'pending' then return r.state; end if;
 if not exists(select 1 from crm_private.client_reference_message_source_candidate(r.artist_id,r.client_id,r.message_id) s
               where s.storage_path=r.source_path) then return 'denied'; end if;
 if verified_digest is null or verified_digest !~ '^[0-9a-f]{64}$'
 or not exists(select 1 from storage.objects o where o.bucket_id='crm-files' and o.name=r.target_path)
 then return 'not_verified'; end if;
 update crm_private.reference_byte_probe_manifest set state='ready',digest=verified_digest where generation=g;
 return 'ready';
end $$;
revoke all on function crm_private.reference_byte_probe_prepare(uuid,uuid,uuid,uuid),
 crm_private.reference_byte_probe_start(uuid),crm_private.reference_byte_probe_cancel(uuid),
 crm_private.reference_byte_probe_finish(uuid,text) from public,anon,authenticated,service_role;
