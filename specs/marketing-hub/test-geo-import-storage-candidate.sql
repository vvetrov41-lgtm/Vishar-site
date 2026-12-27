\set ON_ERROR_STOP on
-- Run only in an empty disposable PostgreSQL database named geo_candidate_*.
begin;
do $$ begin
  if (current_database() !~ '^geo_candidate_[a-z0-9_]+$'
      and version() not like 'PostgreSQL 19.0 (PGlite 0.6.2) on wasm32-%')
      or to_regnamespace('crm_private') is not null then
    raise exception 'disposable empty candidate DB required';
  end if;
end $$;
create schema crm_private;
create schema auth;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create table public.artists(id uuid primary key);
create table crm_private.profile_access(profile_id uuid primary key,role text,is_active boolean);
create table crm_private.artist_access(profile_id uuid,artist_id uuid,access_level text,is_active boolean);
create table crm_private.artist_state(artist_id uuid primary key,is_active boolean);
-- Disposable stand-ins for the real canonical helpers; production uses the
-- existing functions, never these fixture definitions.
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('fixture.actor',true),'')::uuid$$;
create function crm_private.jwt_role() returns text language sql stable as $$select current_setting('role',true)$$;
create function crm_private.has_artist_capability(artist uuid,cap text) returns boolean language sql stable as $$
  select cap='view_enquiries' and exists(select 1 from crm_private.artist_access a
    where a.profile_id=auth.uid() and a.artist_id=artist and a.is_active)
$$;
insert into public.artists values('22222222-2222-4222-8222-222222222222'),('33333333-3333-4333-8333-333333333333');
insert into crm_private.profile_access values('11111111-1111-4111-8111-111111111111','owner',true);
insert into crm_private.artist_access values
 ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','owner',true),
 ('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333','owner',true);
insert into crm_private.artist_state values('22222222-2222-4222-8222-222222222222',true),('33333333-3333-4333-8333-333333333333',true);
\ir geo-import-storage-candidate.sql
-- Disposable grants only. Real migration must independently review service wrapper/auth.
grant usage on schema crm_private to service_role;
grant execute on function crm_private.marketing_geo_admit_property_candidate(uuid,uuid,text,text,jsonb,boolean),
  crm_private.marketing_geo_snapshot_candidate(uuid,uuid,text,text,jsonb),
  crm_private.marketing_geo_commit_candidate(uuid,uuid,text,bigint,jsonb) to service_role;
set local role service_role;
do $$
declare owner_id uuid:='11111111-1111-4111-8111-111111111111'; artist uuid:='22222222-2222-4222-8222-222222222222';
 a jsonb; record jsonb; empty_class jsonb; result jsonb; b jsonb; revision2 jsonb; first jsonb;
begin
 result:=crm_private.marketing_geo_admit_property_candidate(owner_id,artist,'a','p1','["a.example.org"]',true);
 if result->>'generation'<>'0' then raise exception 'admission'; end if;
 perform crm_private.marketing_geo_admit_property_candidate(owner_id,'33333333-3333-4333-8333-333333333333','b','p2','["b.example.org"]',true);
 begin
  perform crm_private.marketing_geo_admit_property_candidate(owner_id,artist,'c','p3','["sub.a.example.org"]',true);
  raise exception 'overlap not rejected';
 exception when raise_exception then if sqlerrm<>'domain_or_identity_overlap' then raise; end if; end;
 begin
  perform crm_private.marketing_geo_admit_property_candidate(owner_id,artist,'a','p1','["changed.example.org"]',true);
  raise exception 'rebind not rejected';
 exception when raise_exception then if sqlerrm<>'immutable_property_identity' then raise; end if; end;
 empty_class:='{"asked":0,"answered":0,"results":{"name_in_result_titles":{"of":0,"yes":null},"our_address":{"of":0,"yes":null},"retrieval_source":{"of":0,"yes":null}}}';
 record:=jsonb_build_object('run_id','2026-01-05.'||repeat('1',32),'revision',1,'supersedes',null,'observed','2026-01-05',
 'collector','claude-code','engine','claude-websearch','region','US','locale','unknown','mode','standard','cohort_kind','fixed',
 'cohort','c-'||repeat('2',32),'domains','["a.example.org"]'::jsonb,'evidence','e-'||repeat('1',32),
 'coverage','{"listed":0,"attempted":0,"answered":0,"status":"complete"}'::jsonb,
 'classes',jsonb_build_object('generic',empty_class,'branded',empty_class,'ambiguous',empty_class),'digest',repeat('a',64));
 a:=jsonb_build_object('artist_id',artist,'property','a','profile','p1','source','websearch','surface','retrieval',
 'period','{"start":"2026-01-05","end":"2026-01-11","days":7,"timezone":"UTC"}'::jsonb,'record',record,'replaced_by',null);
 result:=crm_private.marketing_geo_snapshot_candidate(owner_id,artist,'a','p1','["a.example.org"]');
 if result->>'generation'<>'0' or jsonb_array_length(result->'entries')<>0 then raise exception 'initial'; end if;
 result:=crm_private.marketing_geo_commit_candidate(owner_id,artist,'a',0,jsonb_build_array(a));
 if result->>'property'<>'a' or result->>'generation_before'<>'0' or result->>'generation'<>'1' or result->>'added_rows'<>'1' then raise exception 'commit'; end if;
 result:=crm_private.marketing_geo_commit_candidate(owner_id,artist,'a',1,jsonb_build_array(a));
 if result->>'generation'<>'1' or result->>'added_rows'<>'0' then raise exception 'replay'; end if;
 begin
  perform crm_private.marketing_geo_commit_candidate(owner_id,artist,'a',0,jsonb_build_array(a));
  raise exception 'stale not rejected';
 exception when serialization_failure then null; end;
 begin
  perform crm_private.marketing_geo_snapshot_candidate(owner_id,artist,'a','p1','["b.example.org"]');
  raise exception 'domain not rejected';
 exception when insufficient_privilege then null; end;
 b:=a||jsonb_build_object('artist_id','33333333-3333-4333-8333-333333333333','property','b','profile','p2',
   'record',record||jsonb_build_object('domains','["b.example.org"]'::jsonb));
 begin
  perform crm_private.marketing_geo_commit_candidate(owner_id,'33333333-3333-4333-8333-333333333333','b',0,jsonb_build_array(b));
  raise exception 'foreign evidence not rejected';
 exception when raise_exception then
  if sqlerrm<>'evidence_of_another_scope' then raise;end if;
 end;
 revision2:=record||jsonb_build_object('run_id',(record->>'run_id')||'.r2','revision',2,'supersedes',record->>'run_id','digest',repeat('b',64));
 first:=a||jsonb_build_object('replaced_by',revision2->>'run_id');
 result:=crm_private.marketing_geo_commit_candidate(owner_id,artist,'a',1,jsonb_build_array(first,a||jsonb_build_object('record',revision2)));
 if result->>'generation'<>'2' or result->>'added_rows'<>'1' or result->>'superseded_rows'<>'1' then raise exception 'correction'; end if;
 result:=crm_private.marketing_geo_snapshot_candidate(owner_id,artist,'a','p1','["a.example.org"]');
 if jsonb_array_length(result->'entries')<>2 then raise exception 'history'; end if;
end $$;
reset role;
grant usage on schema crm_private to authenticated;
grant execute on function crm_private.marketing_geo_read_candidate(uuid,text,date,date,text,integer) to authenticated;
set local role authenticated;
select set_config('fixture.actor','11111111-1111-4111-8111-111111111111',true);
do $$ declare result jsonb; begin
 result:=crm_private.marketing_geo_read_candidate('22222222-2222-4222-8222-222222222222','a','2026-01-05','2026-01-11',null,1);
 if result->>'generation'<>'2' or jsonb_array_length(result->'entries')<>1 or result->'entries'->0->'record'->>'revision'<>'2'
   or result->'next_cursor' is distinct from 'null'::jsonb then raise exception 'current_readback'; end if;
 begin
  perform crm_private.marketing_geo_read_candidate('33333333-3333-4333-8333-333333333333','a','2026-01-05','2026-01-11',null,1);
  raise exception 'foreign_read_not_rejected';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
select 'PASS disposable PostgreSQL scope, replay, stale CAS, global evidence and revision' as result;
rollback;
