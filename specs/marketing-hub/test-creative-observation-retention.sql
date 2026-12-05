\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'creative_observation_test' or to_regnamespace('crm_private') is not null
 or current_setting('server_version_num')::int<150000 then
   raise exception 'disposable PostgreSQL 15+ database required'; end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
\ir creative-observation-storage-candidate.sql
\ir creative-observation-retention-candidate.sql
-- Two expired records in different epochs/accounts, one just within the
-- retention window, one old but recently observed, one recent.
insert into crm_private.marketing_creative_observation_facts
 (artist_id,ad_account_id,verified_at,timezone_name,ad_id,source,event_type,observed_event_at,
 attempt_started_at,detail,old_creative_id,new_creative_id,first_observed_at,last_observed_at)
select '00000000-0000-4000-8000-000000000001'::uuid,x.account,
 now()-interval '120 days', 'UTC',x.ad,'meta_activity','update_ad_creative',
 now()-x.age,null,'unrecognized',null,null,now()-x.age,now()-x.last_age
from (values
 ('101','201',interval '100 days',interval '2 days'),
 ('102','202',interval '99 days',interval '2 days'),
 ('101','203',interval '2207 hours 59 minutes',interval '2 days'),
 ('101','204',interval '100 days',interval '23 hours 59 minutes'),
 ('101','205',interval '2 days',interval '1 day')
) x(account,ad,age,last_age);
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,'crm_private.marketing_creative_observation_retention_candidate(integer,boolean)','EXECUTE') then
     raise exception 'unexpected candidate grant %',r; end if;
 end loop;
end $$;
grant usage on schema crm_private to anon,authenticated,service_role;
grant execute on function crm_private.marketing_creative_observation_retention_candidate(integer,boolean) to anon,authenticated,service_role;
set local role authenticated;
do $$ begin
 begin
   perform crm_private.marketing_creative_observation_retention_candidate(1,false);
   raise exception 'authenticated deletion accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
 begin
   perform crm_private.marketing_creative_observation_retention_candidate(1,true);
   raise exception 'anonymous preview accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
do $$ declare r jsonb; begin
 r:=crm_private.marketing_creative_observation_retention_candidate();
 if r is distinct from '{"dry_run":true,"batch_limit":100,"processed":2,"batch_full":false}'::jsonb then
   raise exception 'unexpected default preview: %',r; end if;
 r:=crm_private.marketing_creative_observation_retention_candidate(1,true);
 if r is distinct from '{"dry_run":true,"batch_limit":1,"processed":1,"batch_full":true}'::jsonb then
   raise exception 'preview exceeded batch'; end if;
 begin
   perform crm_private.marketing_creative_observation_retention_candidate(201,false);
   raise exception 'oversized deletion accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.marketing_creative_observation_retention_candidate(null,false);
   raise exception 'null limit accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.marketing_creative_observation_retention_candidate(1,null);
   raise exception 'null mode accepted';
 exception when invalid_parameter_value then null; end;
end $$;
reset role;
do $$ begin
 if (select count(*) from crm_private.marketing_creative_observation_facts)<>5 then
   raise exception 'preview mutated facts'; end if;
end $$;
set local role service_role;
do $$ declare r jsonb; begin
 r:=crm_private.marketing_creative_observation_retention_candidate(1,false);
 if r is distinct from '{"dry_run":false,"batch_limit":1,"processed":1,"batch_full":true}'::jsonb then
   raise exception 'unexpected deletion result'; end if;
end $$;
reset role;
do $$ begin
 if exists(select 1 from crm_private.marketing_creative_observation_facts where ad_id='201')
 or not exists(select 1 from crm_private.marketing_creative_observation_facts where ad_id='202')
 or (select count(*) from crm_private.marketing_creative_observation_facts)<>4 then
   raise exception 'batch did not remove exactly the oldest eligible fact'; end if;
end $$;
set local role service_role;
do $$ declare r jsonb; begin
 r:=crm_private.marketing_creative_observation_retention_candidate(200,false);
 if r->>'processed'<>'1' then raise exception 'remaining eligible batch incorrect'; end if;
 r:=crm_private.marketing_creative_observation_retention_candidate(200,false);
 if r->>'processed'<>'0' then raise exception 'repeat removed protected data'; end if;
end $$;
reset role;
do $$ begin
 if (select array_agg(ad_id order by ad_id) from crm_private.marketing_creative_observation_facts)
   is distinct from array['203','204','205']::text[] then
   raise exception 'retention deleted protected observations'; end if;
end $$;
rollback;
\echo Creative observation retention candidate checks passed
