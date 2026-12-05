\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'creative_observation_test' or to_regnamespace('crm_private') is not null then
   raise exception 'disposable database required'; end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
create table crm_private.meta_ad_account_identity(
 artist_id uuid primary key, ad_account_id text not null unique,
 timezone_name text not null, verified_at timestamptz not null
);
insert into crm_private.meta_ad_account_identity values
 ('00000000-0000-4000-8000-000000000001','101','Europe/London','2026-01-01 02:03:04.123456+02'),
 ('00000000-0000-4000-8000-000000000002','102','UTC','2026-01-01 00:03:04.123456+00');
\ir creative-observation-identity-candidate.sql
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,'crm_private.marketing_creative_observation_identity_candidate(text,uuid)','EXECUTE') then
     raise exception 'unexpected callable grant %',r; end if;
 end loop;
end $$;
grant usage on schema crm_private to service_role,anon;
grant execute on function crm_private.marketing_creative_observation_identity_candidate(text,uuid) to service_role,anon;
set local role anon;
do $$ begin
 begin
   perform crm_private.marketing_creative_observation_identity_candidate('act_101','00000000-0000-4000-8000-000000000001');
   raise exception 'anonymous lookup accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local time zone 'America/Los_Angeles';
set local role service_role;
do $$ declare a constant uuid:='00000000-0000-4000-8000-000000000001'; i jsonb; begin
 i:=crm_private.marketing_creative_observation_identity_candidate('act_101',a);
 if i is distinct from '{"account_id":"act_101","timezone":"Europe/London","verified_at":"2026-01-01T00:03:04.123456Z"}'::jsonb then
   raise exception 'identity fields or exact microsecond epoch incorrect'; end if;
 if crm_private.marketing_creative_observation_identity_candidate('act_102',a) is not null
 or crm_private.marketing_creative_observation_identity_candidate('act_999',a) is not null
 or crm_private.marketing_creative_observation_identity_candidate('101',a) is not null
 or crm_private.marketing_creative_observation_identity_candidate('act_101',null) is not null then
   raise exception 'untrusted identity accepted'; end if;
end $$;
reset role;
update crm_private.meta_ad_account_identity set verified_at=verified_at+interval '1 microsecond' where ad_account_id='101';
set local role service_role;
do $$ begin
 if crm_private.marketing_creative_observation_identity_candidate('act_101','00000000-0000-4000-8000-000000000001')->>'verified_at' is distinct from '2026-01-01T00:03:04.123457Z' then
   raise exception 'identity recheck lost epoch precision'; end if;
end $$;
reset role;
update crm_private.meta_ad_account_identity set timezone_name='Not/AZone' where ad_account_id='101';
set local role service_role;
do $$ begin
 if crm_private.marketing_creative_observation_identity_candidate('act_101','00000000-0000-4000-8000-000000000001') is not null then
   raise exception 'invalid registry timezone accepted'; end if;
end $$;
reset role;
rollback;
\echo Creative observation identity candidate checks passed
