\set ON_ERROR_STOP on
begin;
do $$ begin
 if current_database()<>'creative_observation_test' or to_regnamespace('crm_private') is not null
    or current_setting('server_version_num')::int<150000 then
   raise exception 'disposable PostgreSQL 15+ database required';
 end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema crm_private;
-- Minimal registry fixture matching the existing production identity columns.
create table crm_private.meta_ad_account_identity(
 artist_id uuid primary key, ad_account_id text not null unique,
 timezone_name text not null, verified_at timestamptz not null
);
insert into crm_private.meta_ad_account_identity values
 ('00000000-0000-4000-8000-000000000001','101','UTC',date_trunc('second',now()-interval '1 day')),
 ('00000000-0000-4000-8000-000000000002','102','UTC',date_trunc('second',now()-interval '1 day'));
\ir creative-observation-storage-candidate.sql
\ir creative-observation-transaction-candidate.sql

do $$ declare r text; begin
 foreach r in array array['anon','authenticated','service_role'] loop
   if has_function_privilege(r,'crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid)','EXECUTE') then
     raise exception 'candidate unexpectedly callable by %',r;
   end if;
 end loop;
end $$;

create temp table observation_payload as
select verified_at as epoch,
 jsonb_build_object('version',1,'account_id','act_101','timezone','UTC','ad_id','201',
 'since',floor(extract(epoch from now()-interval '1 hour'))::bigint,
 'until',floor(extract(epoch from now()-interval '5 minutes'))::bigint,
 'observed_at',to_char((now()-interval '2 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'history_complete',false,'facts',jsonb_build_array(jsonb_build_object(
 'source','meta_activity','event_type','update_ad_creative',
 'at',to_char((now()-interval '10 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'attempt_started_at',null,'detail','unrecognized','old_creative_id',null,'new_creative_id',null))) as payload
from crm_private.meta_ad_account_identity where ad_account_id='101';
-- Fixture-only invocation. The candidate itself installs no grants.
grant usage on schema crm_private to service_role,anon;
grant execute on function crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid) to service_role,anon;
grant select on observation_payload to service_role,anon;
set local role anon;
do $$ declare f record; begin
 select * into f from observation_payload;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'anon accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
-- Preserve the inclusive cutoff second even when transport consumes time.
do $$ declare f record; edge jsonb; observed timestamptz; earliest bigint; begin
 select * into f from observation_payload;
 observed:=date_trunc('second',now()-interval '2 minutes')+interval '125 milliseconds';
 earliest:=floor(extract(epoch from observed))::bigint-90*86400;
 edge:=f.payload||jsonb_build_object('observed_at',to_char(observed at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'since',earliest,'until',earliest+60,'facts','[]'::jsonb);
 if crm_private.store_marketing_creative_observation_candidate(edge,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001')<>'accepted' then
   raise exception 'cutoff second rejected';
 end if;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(edge||jsonb_build_object('since',earliest-1),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'second before cutoff accepted';
 exception when invalid_parameter_value then null; end;
end $$;
do $$ declare f record; late jsonb; bad jsonb; begin
 select * into f from observation_payload;
 if crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001')<>'accepted' then
   raise exception 'valid observation rejected'; end if;
 late:=jsonb_set(f.payload,'{observed_at}',to_jsonb(to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
 perform crm_private.store_marketing_creative_observation_candidate(late,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
 perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
 perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{facts}','[]'),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch-interval '1 second','00000000-0000-4000-8000-000000000001');
   raise exception 'stale registry epoch accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{account_id}','"act_999"'),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'unknown account accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{account_id}','"act_102"'),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'different registered account accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000002');
   raise exception 'different artist with matching account and epoch accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{timezone}','"Europe/London"'),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'wrong timezone accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload||'{"artist_id":"forged"}','act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'forged artist accepted';
 exception when invalid_parameter_value then null; end;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{observed_at}',to_jsonb(to_char((now()+interval '2 minutes') at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'future snapshot accepted';
 exception when invalid_parameter_value then null; end;
 bad:=jsonb_set(jsonb_set(f.payload,'{ad_id}','"202"'),'{facts}',(f.payload->'facts')||jsonb_build_array((f.payload->'facts'->0)||'{"detail":"pair"}'));
 begin
   perform crm_private.store_marketing_creative_observation_candidate(bad,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'malformed second fact accepted';
 exception when check_violation then null; end;
end $$;
reset role;
do $$ begin
 if (select count(*) from crm_private.marketing_creative_observation_facts)<>1 then
   raise exception 'replay, empty snapshot or failed batch changed fact count'; end if;
 if not exists(select 1 from crm_private.marketing_creative_observation_facts
   where artist_id='00000000-0000-4000-8000-000000000001' and ad_account_id='101'
   and first_observed_at=date_trunc('milliseconds',now()-interval '2 minutes')
   and last_observed_at=date_trunc('milliseconds',now())) then
   raise exception 'registry ownership or monotonic observation times incorrect'; end if;
end $$;
-- Reverification invalidates the old epoch even when the account is unchanged.
update crm_private.meta_ad_account_identity set verified_at=now() where ad_account_id='101';
set local role service_role;
do $$ declare f record; begin
 select * into f from observation_payload;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'old identity after reverification accepted';
 exception when invalid_parameter_value then null; end;
end $$;
reset role;
-- Restore the fixture epoch and fill the exact per-account quota.
update crm_private.meta_ad_account_identity set verified_at=(select epoch from observation_payload) where ad_account_id='101';
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,verified_at,timezone_name,(1000+i)::text,source,event_type,
 observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id,first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts cross join generate_series(1,4999) i;
set local role service_role;
do $$ declare f record; begin
 select * into f from observation_payload;
 perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
 begin
   perform crm_private.store_marketing_creative_observation_candidate(jsonb_set(f.payload,'{ad_id}','"9999"'),'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'quota overflow accepted';
 exception when invalid_parameter_value then null; end;
end $$;
reset role;
do $$ begin
 if (select count(*) from crm_private.marketing_creative_observation_facts)<>5000 then
   raise exception 'quota rollback failed'; end if;
end $$;
-- Rebinding must not reset the total account quota.
-- Populate 5000 prior-epoch facts; then move one current fact to an older
-- epoch so a new fact can pass the epoch cap but not the account cap.
insert into crm_private.marketing_creative_observation_facts
 select artist_id,ad_account_id,verified_at-interval '1 day',timezone_name,ad_id,source,event_type,
 observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id,first_observed_at,last_observed_at
 from crm_private.marketing_creative_observation_facts;
update crm_private.marketing_creative_observation_facts
 set verified_at=verified_at-interval '2 days'
 where ad_id='201' and verified_at=(select epoch from observation_payload);
set local role service_role;
do $$ declare f record; begin
 select * into f from observation_payload;
 begin
   perform crm_private.store_marketing_creative_observation_candidate(f.payload,'act_101',f.epoch,'00000000-0000-4000-8000-000000000001');
   raise exception 'cross-epoch account quota bypassed';
 exception when invalid_parameter_value then
   if sqlerrm<>'observation account storage quota exceeded' then raise; end if;
 end;
end $$;
reset role;
do $$ begin
 if (select count(*) from crm_private.marketing_creative_observation_facts where ad_account_id='101')<>10000
 or (select count(*) from crm_private.marketing_creative_observation_facts where ad_account_id='101' and verified_at=(select epoch from observation_payload))<>4999 then
   raise exception 'cross-epoch quota rejection altered data'; end if;
end $$;
rollback;
\echo Creative observation transaction candidate checks passed
