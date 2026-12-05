\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'creative_observation_test'
 or to_regnamespace('crm_private') is not null or to_regnamespace('auth') is not null then
   raise exception 'disposable database required'; end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('test.actor_id',true),'')::uuid
$$;
create function crm_private.jwt_role() returns text language sql stable as $$
 select current_setting('role',true)
$$;
create function crm_private.has_artist_capability(a uuid,c text) returns boolean language sql stable as $$
 select a='00000000-0000-4000-8000-000000000001'::uuid and auth.uid() is not null
 and case c when 'view_enquiries' then current_setting('test.enquiries',true)='yes'
 when 'view_finance' then current_setting('test.finance',true)='yes' else false end
$$;
create table crm_private.meta_ad_account_identity(
 artist_id uuid primary key, ad_account_id text not null unique, timezone_name text not null, verified_at timestamptz not null
);
insert into crm_private.meta_ad_account_identity values
 ('00000000-0000-4000-8000-000000000001','101','UTC',now()-interval '1 day'),
 ('00000000-0000-4000-8000-000000000002','102','UTC',now()-interval '1 day');
\ir creative-observation-storage-candidate.sql
\ir creative-observation-transaction-candidate.sql
\ir creative-observation-identity-candidate.sql
\ir creative-observation-read-candidate.sql
\ir creative-observation-retention-candidate.sql
grant usage on schema crm_private,auth to authenticated,service_role;
\ir creative-observation-rpc-wrappers.sql
do $$ declare r text; f text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
  foreach f in array array[
   'public.service_marketing_creative_observation_identity(text,uuid)',
   'public.service_store_marketing_creative_observations(jsonb,text,timestamptz,uuid)',
   'public.get_marketing_creative_observations(uuid,text,text,date,date)'] loop
   if has_function_privilege(r,f,'EXECUTE') is distinct from
      (case when f like 'public.service_%' then r='service_role' else r='authenticated' end) then
     raise exception 'incorrect public RPC grant for % %',r,f; end if;
  end loop;
  if has_table_privilege(r,'crm_private.marketing_creative_observation_facts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_function_privilege(r,'crm_private.marketing_creative_observation_retention_candidate(integer,boolean)','EXECUTE') then
    raise exception 'unexpected table or cleanup grant'; end if;
 end loop;
end $$;
set local role service_role;
do $$ declare a constant uuid:='00000000-0000-4000-8000-000000000001'; i jsonb; s jsonb; begin
 i:=public.service_marketing_creative_observation_identity('act_101',a);
 if i is null or i->>'account_id'<>'act_101' or i ? 'artist_id'
 or public.service_marketing_creative_observation_identity('act_102',a) is not null then
    raise exception 'incorrect identity wrapper scope'; end if;
 s:=jsonb_build_object('version',1,'account_id','act_101','timezone','UTC','ad_id','201',
   'since',floor(extract(epoch from now()-interval '1 hour'))::bigint,
   'until',floor(extract(epoch from now()-interval '5 minutes'))::bigint,
   'observed_at',to_char((now()-interval '2 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'history_complete',false,'facts',jsonb_build_array(jsonb_build_object(
    'source','meta_activity','event_type','update_ad_creative',
    'at',to_char((now()-interval '10 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'attempt_started_at',null,'detail','unrecognized','old_creative_id',null,'new_creative_id',null)));
 if public.service_store_marketing_creative_observations(s,'act_101',(i->>'verified_at')::timestamptz,a)<>'accepted' then
   raise exception 'store wrapper failed'; end if;
 begin
  perform public.get_marketing_creative_observations(a,'act_101','201',current_date-1,current_date);
  raise exception 'service user read accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local test.actor_id='00000000-0000-4000-8000-000000000099';
set local test.enquiries='yes';
set local test.finance='yes';
set local role authenticated;
do $$ declare a constant uuid:='00000000-0000-4000-8000-000000000001'; r jsonb; begin
 r:=public.get_marketing_creative_observations(a,'act_101','201',(now() at time zone 'UTC')::date-1,(now() at time zone 'UTC')::date);
 if jsonb_array_length(r->'observations')<>1 or r->'history_complete'<>'false'::jsonb then
   raise exception 'write-to-read wrapper round trip failed'; end if;
 begin
  perform public.service_marketing_creative_observation_identity('act_101',a);
  raise exception 'client reached service wrapper';
 exception when insufficient_privilege then null; end;
 begin
  perform public.get_marketing_creative_observations(a,'act_102','201',current_date,current_date);
  raise exception 'foreign account read accepted';
 exception when insufficient_privilege then null; end;
 perform set_config('test.finance','no',true);
 begin
  perform public.get_marketing_creative_observations(a,'act_101','201',current_date,current_date);
  raise exception 'read without finance accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;
\echo Creative observation public RPC wrapper round trip and ACL passed
