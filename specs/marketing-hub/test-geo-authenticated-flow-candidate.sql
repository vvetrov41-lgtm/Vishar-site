\set ON_ERROR_STOP on
-- Run once in the next available DISPOSABLE PostgreSQL17 database with the actual
-- canonical Supabase CRM migrations and seeded synthetic artist fixtures. Never production.
begin;
do $$begin
 if (current_database() !~ '^geo_candidate_[a-z0-9_]+$' and not (current_database()='postgres' and coalesce(current_setting('geo.candidate_ci',true),'')='1738-local'))
    or current_setting('server_version_num')::integer not between 170000 and 179999
 then raise exception 'disposable_pg17_required'; end if;
end$$;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into auth.users(id,email) values
 ('f1738000-0000-4000-8000-000000000001','geo-owner@example.test'),
 ('f1738000-0000-4000-8000-000000000002','geo-other@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('f1738000-0000-4000-8000-000000000001','geo-owner@example.test','Synthetic GEO owner','owner',true),
 ('f1738000-0000-4000-8000-000000000002','geo-other@example.test','Synthetic other artist','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,is_active) values
 ('f1738000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','manager',true);
\ir ../../supabase/migrations/20261227113000_marketing_geo_aggregate_hub.sql
-- Only temporary registry admission grant inside rolled-back disposable transaction;
-- the migration itself establishes exact four role grants.
select has_schema_privilege('service_role','crm_private','USAGE') as geo_prior_schema_usage \gset
\if :geo_prior_schema_usage
\else
grant usage on schema crm_private to service_role;
\endif
grant execute on function crm_private.marketing_geo_admit_property_candidate(uuid,uuid,text,text,jsonb,boolean) to service_role;
set local role service_role;
do $$declare owner uuid:='f1738000-0000-4000-8000-000000000001'; artist uuid:='a1111111-1111-4111-8111-111111111111';
 c jsonb; r jsonb; e jsonb; v jsonb;
begin
 perform crm_private.marketing_geo_admit_property_candidate(owner,artist,'geo-test','geo-project','["geo.example.test"]',true);
 c:='{"asked":1,"answered":1,"results":{"retrieval_source":{"yes":0,"of":1},"our_address":{"yes":0,"of":1},"name_in_result_titles":{"yes":null,"of":0}}}';
 r:=jsonb_build_object('run_id','2026-01-05.'||repeat('1',32),'revision',1,'supersedes',null,'observed','2026-01-05',
 'collector','claude-code','engine','claude-websearch','region','US','locale','unknown','mode','standard','cohort_kind','fixed',
 'cohort','c-'||repeat('2',32),'domains','["geo.example.test"]'::jsonb,'evidence','e-'||repeat('1',32),
 'coverage','{"listed":3,"attempted":3,"answered":3,"status":"complete"}'::jsonb,
 'classes',jsonb_build_object('generic',c,'branded',c,'ambiguous',c),'digest',repeat('a',64));
 e:=jsonb_build_object('artist_id',artist,'property','geo-test','profile','geo-project','source','websearch','surface','retrieval',
 'period','{"start":"2026-01-05","end":"2026-01-11","days":7,"timezone":"UTC"}'::jsonb,'record',r,'replaced_by',null);
 v:=public.service_marketing_geo_snapshot_candidate(owner,artist,'geo-test','geo-project','["geo.example.test"]');
 if v->>'generation'<>'0' then raise exception 'initial_snapshot'; end if;
 v:=public.service_marketing_geo_commit_candidate(owner,artist,'geo-test',0,jsonb_build_array(e));
 if v->>'generation'<>'1' or v->>'added_rows'<>'1' then raise exception 'commit'; end if;
 v:=public.service_marketing_geo_commit_candidate(owner,artist,'geo-test',1,jsonb_build_array(e));
 if v->>'generation'<>'1' or v->>'added_rows'<>'0' then raise exception 'replay'; end if;
 begin
  perform public.service_marketing_geo_commit_candidate(owner,artist,'geo-test',0,jsonb_build_array(e));
  raise exception 'stale_not_refused';
 exception when serialization_failure then null; end;
 begin
  perform public.service_marketing_geo_snapshot_candidate('f1738000-0000-4000-8000-000000000002',artist,'geo-test','geo-project','["geo.example.test"]');
  raise exception 'nonowner_not_refused';
 exception when insufficient_privilege then null; end;
end$$;
reset role;
revoke execute on function crm_private.marketing_geo_admit_property_candidate(uuid,uuid,text,text,jsonb,boolean) from service_role;
\if :geo_prior_schema_usage
\else
revoke usage on schema crm_private from service_role;
\endif
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1738000-0000-4000-8000-000000000001"}',true);
do $$declare v jsonb; begin
 v:=public.marketing_geo_list_candidate('a1111111-1111-4111-8111-111111111111');
 if jsonb_array_length(v)<>1 or v->0->>'property'<>'geo-test' then raise exception 'registry_read'; end if;
 v:=public.marketing_geo_read_candidate('a1111111-1111-4111-8111-111111111111','geo-test','2026-01-05','2026-01-11',null,50);
 if v->>'generation'<>'1' or jsonb_array_length(v->'entries')<>1
    or v->'entries'->0->'record'->'classes'->'generic'->'results'->'our_address'->>'yes'<>'0'
    or v->'entries'->0->'record'->'classes'->'generic'->'results'->'name_in_result_titles'->'yes' is distinct from 'null'::jsonb
 then raise exception 'actual_readback';end if;
end$$;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"f1738000-0000-4000-8000-000000000002"}',true);
do $$begin
 begin
  perform public.marketing_geo_list_candidate('a1111111-1111-4111-8111-111111111111');
  raise exception 'foreign_registry_not_refused';
 exception when insufficient_privilege then null;end;
 begin
  perform public.marketing_geo_read_candidate('a1111111-1111-4111-8111-111111111111','geo-test','2026-01-05','2026-01-11',null,50);
  raise exception 'foreign_record_not_refused';
 exception when insufficient_privilege then null;end;
end$$;
reset role;
do $$begin
 if has_function_privilege('anon','public.marketing_geo_read_candidate(uuid,text,date,date,text,integer)','execute')
 or has_function_privilege('authenticated','public.service_marketing_geo_commit_candidate(uuid,uuid,text,bigint,jsonb)','execute')
 or has_function_privilege('service_role','public.marketing_geo_read_candidate(uuid,text,date,date,text,integer)','execute')
 then raise exception 'unexpected_grant';end if;
end$$;
select 'PASS canonical PG17 auth/registry/commit/replay/readback scope' result;
-- Optional manifest is generated by existing read-only SQL in this same rolled-back
-- disposable transaction; temporary registry helper grant was revoked above.
\if :{?geo_manifest_out}
\pset format unaligned
\pset tuples_only on
\o :geo_manifest_out
\ir ../../scripts/function-manifest.sql
\o
\endif
-- Only the exact guarded disposable database may retain fixture rows for the
-- two-session concurrency continuation. Otherwise normal behavior is rollback.
\if :{?geo_concurrency}
commit;
\else
rollback;
\endif
