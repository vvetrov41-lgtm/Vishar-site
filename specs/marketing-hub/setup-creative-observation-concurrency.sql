\set ON_ERROR_STOP on
-- Dedicated disposable CI service only. Committed fixture needed by two
-- separate sessions. Never run against an installed CRM database.
begin;
do $$ begin
 if current_database()<>'creative_observation_test'
 or to_regnamespace('crm_private') is not null
 or to_regnamespace('auth') is not null
 or exists(select 1 from pg_roles where rolname in ('anon','authenticated','service_role'))
 or current_setting('server_version_num')::int<150000 then
   raise exception 'fresh disposable PostgreSQL 15+ database required'; end if;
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
 ('00000000-0000-4000-8000-000000000001','101','UTC','2020-01-01T00:00:00Z');
\ir creative-observation-storage-candidate.sql
\ir creative-observation-transaction-candidate.sql
\ir creative-observation-retention-candidate.sql
grant usage on schema crm_private to service_role;
grant execute on function crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid) to service_role;
grant execute on function crm_private.marketing_creative_observation_retention_candidate(integer,boolean) to service_role;
commit;
