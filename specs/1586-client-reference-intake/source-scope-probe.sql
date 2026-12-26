\set ON_ERROR_STOP on
-- Isolated synthetic schema. Never apply this fixture to a CRM database.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
create schema auth;
create schema storage;
create table public.artists(id uuid primary key, workspace_id uuid not null);
create table public.clients(id uuid primary key, workspace_id uuid not null);
create table public.client_artist_links(client_id uuid, artist_id uuid);
create table public.enquiries(client_id uuid, artist_id uuid);
create table public.projects(client_id uuid, artist_id uuid);
create table public.sessions(client_id uuid, artist_id uuid);
create table public.communication_conversations(id uuid primary key, artist_id uuid, channel text, client_id uuid, link_state text);
create table public.communication_messages(id uuid primary key, conversation_id uuid, artist_id uuid, channel text, media_state text, media_path text);
create table storage.objects(bucket_id text, name text, primary key(bucket_id,name));
create table public.probe_memberships(actor uuid, artist_id uuid, manages boolean);
-- Synthetic identity and membership oracle; not the production Auth/RLS implementation.
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('probe.actor',true),'')::uuid
$$;
create function public.can_manage_artist(p_artist_id uuid) returns boolean language sql stable as $$
  select exists(select 1 from public.probe_memberships x where x.actor=auth.uid() and x.artist_id=p_artist_id and x.manages)
$$;
-- Exact canonical target-scope helper extracted by the runner from the pinned migration.
\i /tmp/probe/canonical-client-scope.sql
\i /tmp/probe/source-scope-candidate.sql
insert into public.artists values
 ('10000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000002','90000000-0000-4000-8000-000000000001'),
 ('10000000-0000-4000-8000-000000000003','90000000-0000-4000-8000-000000000002');
insert into public.clients values
 ('20000000-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000002','90000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000003','90000000-0000-4000-8000-000000000002');
insert into public.client_artist_links values
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001');
insert into public.probe_memberships values
 ('80000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',true),
 ('80000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002',true),
 ('80000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001',false);
insert into public.communication_conversations values
 ('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','whatsapp','20000000-0000-4000-8000-000000000001','linked');
insert into public.communication_messages values
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','whatsapp','stored',
 'artists/10000000-0000-4000-8000-000000000001/messages/40000000-0000-4000-8000-000000000001.png');
insert into storage.objects select 'communication-media',media_path from public.communication_messages;
do $$
declare
 a uuid := '10000000-0000-4000-8000-000000000001';
 b uuid := '10000000-0000-4000-8000-000000000002';
 c uuid := '20000000-0000-4000-8000-000000000001';
 d uuid := '20000000-0000-4000-8000-000000000002';
 foreign_client uuid := '20000000-0000-4000-8000-000000000003';
 m uuid := '40000000-0000-4000-8000-000000000001';
 goodpath text;
begin
 perform set_config('probe.actor','80000000-0000-4000-8000-000000000001',true);
 select storage_path into strict goodpath from crm_private.client_reference_message_source_candidate(a,c,m);
 raise notice 'PASS linked WhatsApp actual canonical path';
 if exists(select 1 from crm_private.client_reference_message_source_candidate(b,c,m)) then raise exception 'cross artist source'; end if;
 raise notice 'PASS dual-artist operator cannot cross-promote';
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,d,m)) then raise exception 'cross client source'; end if;
 raise notice 'PASS cross client source denied';
 update public.communication_conversations set client_id=foreign_client;
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,foreign_client,m)) then raise exception 'cross workspace'; end if;
 raise notice 'PASS mismatched workspace denied even with synthetic link';
 update public.communication_conversations set client_id=c,link_state='unmatched';
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'unmatched source'; end if;
 raise notice 'PASS unmatched source denied';
 update public.communication_conversations set link_state='linked';
 update public.communication_messages set media_state='unavailable';
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'unavailable media'; end if;
 raise notice 'PASS unavailable media denied';
 update public.communication_messages set media_state='stored';
 delete from storage.objects;
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'missing object'; end if;
 raise notice 'PASS missing stored object denied';
 update public.communication_messages set media_path='forged/path.png';
 insert into storage.objects values('communication-media','forged/path.png');
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'forged path'; end if;
 raise notice 'PASS forged path denied despite object existing';
 update public.communication_messages set media_path=goodpath, channel='gmail';
 update public.communication_conversations set channel='gmail';
 insert into storage.objects values('communication-media',goodpath);
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'unverified channel'; end if;
 raise notice 'PASS unsupported channel denied';
 update public.communication_messages set channel='instagram';
 update public.communication_conversations set channel='instagram';
 if (select count(*) from crm_private.client_reference_message_source_candidate(a,c,m))<>1 then raise exception 'Instagram'; end if;
 raise notice 'PASS linked Instagram source';
 perform set_config('probe.actor','80000000-0000-4000-8000-000000000002',true);
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'read-only actor'; end if;
 raise notice 'PASS read-only membership denied';
 perform set_config('probe.actor','',true);
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'anonymous actor'; end if;
 raise notice 'PASS missing actor denied';
 perform set_config('probe.actor','80000000-0000-4000-8000-000000000001',true);
 delete from public.probe_memberships where actor=auth.uid() and artist_id=a;
 if exists(select 1 from crm_private.client_reference_message_source_candidate(a,c,m)) then raise exception 'revoked membership'; end if;
 raise notice 'PASS revoked manage membership denied';
 if has_function_privilege('authenticated','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('service_role','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE') then raise exception 'direct execute grant'; end if;
 raise notice 'PASS direct execute denied for all API roles';
end $$;
select 'SOURCE_SCOPE_PROBE_PASS 14/14';
