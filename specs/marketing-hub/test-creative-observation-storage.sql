\set ON_ERROR_STOP on
-- Run only in a disposable PostgreSQL 15+ database named creative_observation_test.
-- No CRM connection, real data, migrations, or persistent changes.
begin;
do $$
begin
  if current_database() <> 'creative_observation_test'
     or to_regnamespace('crm_private') is not null
     or current_setting('server_version_num')::int < 150000 then
    raise exception 'disposable PostgreSQL 15+ database required';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
\ir creative-observation-storage-candidate.sql

insert into crm_private.marketing_creative_observation_facts values
 ('00000000-0000-4000-8000-000000000001','101','2026-12-01Z','UTC','201',
  'meta_activity','update_ad_creative','2026-12-02 10:00Z',null,'unrecognized',null,null,
  '2026-12-03Z','2026-12-03Z');
-- NULL fields must participate in exact replay identity.
insert into crm_private.marketing_creative_observation_facts
 select * from crm_private.marketing_creative_observation_facts
 on conflict do nothing;
do $$
begin
 if (select count(*) from crm_private.marketing_creative_observation_facts) <> 1 then
   raise exception 'null identity replay duplicated';
 end if;
end $$;
-- Different identities remain separate; this does not prove authorization.
insert into crm_private.marketing_creative_observation_facts
 select artist_id,'102',verified_at,timezone_name,ad_id,source,event_type,
 observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id,
 first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts where ad_account_id='101';
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,'2026-12-02Z',timezone_name,ad_id,source,event_type,
 observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id,
 first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts where ad_account_id='101';
insert into crm_private.marketing_creative_observation_facts values
 ('00000000-0000-4000-8000-000000000001','101','2026-12-01Z','UTC','201',
 'meta_activity','update_ad_creative','2026-12-02 10:00Z',null,'pair','301','302','2026-12-03Z','2026-12-03Z'),
 ('00000000-0000-4000-8000-000000000001','101','2026-12-01Z','UTC','201',
 'meta_activity','update_ad_creative','2026-12-02 10:00Z',null,'pair','301','303','2026-12-03Z','2026-12-03Z'),
 ('00000000-0000-4000-8000-000000000001','101','2026-12-01Z','UTC','201',
 'approved_operation_readback','creative_readback','2026-12-02 10:00Z','2026-12-02 09:59Z','pair','301','302','2026-12-03Z','2026-12-03Z');

do $$
declare r text;
begin
 if (select count(*) from crm_private.marketing_creative_observation_facts) <> 6 then
   raise exception 'distinct account, epoch, conflicts or source lost';
 end if;
 if not (select relrowsecurity from pg_class where oid='crm_private.marketing_creative_observation_facts'::regclass) then
   raise exception 'RLS disabled';
 end if;
 foreach r in array array['anon','authenticated','service_role'] loop
   if has_table_privilege(r,'crm_private.marketing_creative_observation_facts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
     raise exception 'unexpected direct grant for %',r;
   end if;
 end loop;
 begin
   update crm_private.marketing_creative_observation_facts
      set last_observed_at='2026-11-30Z' where ad_account_id='101';
   raise exception 'invalid observation order accepted';
 exception when check_violation then null;
 end;
 begin
   update crm_private.marketing_creative_observation_facts
      set new_creative_id=old_creative_id where source='approved_operation_readback';
   raise exception 'same-ID readback accepted';
 exception when check_violation then null;
 end;
 begin
   update crm_private.marketing_creative_observation_facts
      set detail='pair' where detail='unrecognized';
   raise exception 'invalid candidate detail accepted';
 exception when check_violation then null;
 end;
end $$;
rollback;
\echo Creative observation candidate schema checks passed
