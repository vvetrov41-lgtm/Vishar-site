\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'creative_observation_test' or to_regnamespace('crm_private') is not null
    or to_regnamespace('auth') is not null or current_setting('server_version_num')::int<150000 then
   raise exception 'disposable PostgreSQL 15+ database required';
 end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
create schema auth;
-- Fixture authorization only; production uses its existing JWT/capability functions.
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
 artist_id uuid primary key, ad_account_id text not null unique,
 timezone_name text not null, verified_at timestamptz not null
);
insert into crm_private.meta_ad_account_identity values
 ('00000000-0000-4000-8000-000000000001','101','Asia/Tokyo',now()-interval '30 days'),
 ('00000000-0000-4000-8000-000000000002','102','Asia/Tokyo',now()-interval '30 days');
\ir creative-observation-storage-candidate.sql
\ir creative-observation-read-candidate.sql
create temp table observation_dates as
 select (now() at time zone 'Asia/Tokyo')::date-2 as day;
-- Include both sides of account-local midnight, old verification epoch,
-- a distinct ad, and another artist/account with the same ad ID.
insert into crm_private.marketing_creative_observation_facts
 (artist_id,ad_account_id,verified_at,timezone_name,ad_id,source,event_type,
 observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id,first_observed_at,last_observed_at)
 select i.artist_id,i.ad_account_id,i.verified_at-x.epoch_shift,i.timezone_name,x.ad,
 'meta_activity','update_ad_creative',
 (d.day::timestamp at time zone 'Asia/Tokyo')+x.event_offset,null,'unrecognized',null,null,now()-interval '1 day',now()
 from crm_private.meta_ad_account_identity i cross join observation_dates d
 cross join (values
 ('201',interval '0 seconds',interval '0 seconds'),
 ('201',interval '-1 millisecond',interval '0 seconds'),
 ('201',interval '1 day',interval '0 seconds'),
 ('201',interval '1 second',interval '1 day'),
 ('202',interval '1 second',interval '0 seconds')
 ) x(ad,event_offset,epoch_shift);
-- A second source and a conflicting candidate pair remain distinct facts.
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,verified_at,timezone_name,'201','approved_operation_readback',
 'creative_readback',observed_event_at,observed_event_at-interval '1 second','pair','301','302',
 first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts
 where ad_account_id='101' and ad_id='202';
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,verified_at,timezone_name,'201','meta_activity',
 'update_ad_creative',observed_event_at,null,'pair','301','303',first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts where ad_account_id='101' and ad_id='202';
-- 101 facts for one ad to exercise explicit truncation and bounded ordering.
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,verified_at,timezone_name,'203','meta_activity',
 'update_ad_creative',observed_event_at+i*interval '1 second',null,'unrecognized',null,null,
 first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts cross join generate_series(1,101) i
 where ad_account_id='101' and ad_id='202';
do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,'crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date)','EXECUTE') then
     raise exception 'unexpected candidate grant %',r; end if;
 end loop;
end $$;
grant usage on schema crm_private,auth to authenticated,anon,service_role;
grant execute on function crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date) to authenticated,anon,service_role;
grant select on observation_dates to authenticated,anon,service_role;
set local test.actor_id='00000000-0000-4000-8000-000000000099';
set local test.enquiries='yes';
set local test.finance='yes';
set local role anon;
do $$ declare d date:=(select day from observation_dates); begin
 begin
  perform crm_private.marketing_creative_observation_read_candidate('00000000-0000-4000-8000-000000000001','act_101','201',d,d);
  raise exception 'anonymous read accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role authenticated;
do $$ declare a constant uuid:='00000000-0000-4000-8000-000000000001'; d date:=(select day from observation_dates); r jsonb; begin
 r:=crm_private.marketing_creative_observation_read_candidate(a,'act_101','201',d,d);
 if r->>'status'<>'observations_present' or r->'history_complete' is distinct from 'false'::jsonb
 or r->'truncated' is distinct from 'false'::jsonb or jsonb_array_length(r->'observations')<>3
 or r->>'timezone'<>'Asia/Tokyo' or r->>'since'<>d::text
 or r ? 'spend_minor' or r ? 'artist_id'
 or not exists(select 1 from jsonb_array_elements(r->'observations') f where f->>'source'='approved_operation_readback' and f->>'new_creative_id'='302')
 or not exists(select 1 from jsonb_array_elements(r->'observations') f where f->>'source'='meta_activity' and f->>'new_creative_id'='303')
 or exists(select 1 from jsonb_array_elements(r->'observations') f where f ? 'artist_id' or f ? 'spend_minor') then
   raise exception 'incorrect scoped period, provenance or fields: %',r; end if;
 r:=crm_private.marketing_creative_observation_read_candidate(a,'act_101','999',d,d);
 if r->>'status'<>'no_observations' or r->'observations'<>'[]'::jsonb or r->'history_complete'<>'false'::jsonb then
   raise exception 'empty result invented completeness'; end if;
 r:=crm_private.marketing_creative_observation_read_candidate(a,'act_101','203',d,d);
 if r->'truncated'<>'true'::jsonb or jsonb_array_length(r->'observations')<>100
 or (r->'observations'->0->>'at')::timestamptz <= (r->'observations'->99->>'at')::timestamptz then
   raise exception 'incorrect bounded ordering'; end if;
 begin
   perform crm_private.marketing_creative_observation_read_candidate(a,'act_102','201',d,d);
   raise exception 'foreign account accepted';
 exception when insufficient_privilege then null; end;
 begin
   perform crm_private.marketing_creative_observation_read_candidate('00000000-0000-4000-8000-000000000002','act_102','201',d,d);
   raise exception 'foreign artist accepted';
 exception when insufficient_privilege then null; end;
 begin
   perform crm_private.marketing_creative_observation_read_candidate(a,'act_101','201',d-31,d);
   raise exception 'unbounded period accepted';
 exception when invalid_parameter_value then null; end;
 perform set_config('test.finance','no',true);
 begin
   perform crm_private.marketing_creative_observation_read_candidate(a,'act_101','201',d,d);
   raise exception 'finance denial ignored';
 exception when insufficient_privilege then null; end;
 perform set_config('test.finance','yes',true);
 perform set_config('test.enquiries','no',true);
 begin
   perform crm_private.marketing_creative_observation_read_candidate(a,'act_101','201',d,d);
   raise exception 'enquiry denial ignored';
 exception when insufficient_privilege then null; end;
 perform set_config('test.enquiries','yes',true);
 perform set_config('test.actor_id','',true);
 begin
   perform crm_private.marketing_creative_observation_read_candidate(a,'act_101','201',d,d);
   raise exception 'missing identity accepted';
 exception when insufficient_privilege then null; end;
 perform set_config('test.actor_id','00000000-0000-4000-8000-000000000099',true);
end $$;
reset role;
-- A newly verified epoch cannot expose previously collected observations.
update crm_private.meta_ad_account_identity set verified_at=now() where ad_account_id='101';
set local role authenticated;
do $$ declare d date:=(select day from observation_dates); r jsonb; begin
 r:=crm_private.marketing_creative_observation_read_candidate('00000000-0000-4000-8000-000000000001','act_101','201',d,d);
 if r->>'status'<>'no_observations' or r->'observations'<>'[]'::jsonb then
   raise exception 'old epoch visible'; end if;
end $$;
reset role;
rollback;
\echo Creative observation scoped read candidate checks passed
