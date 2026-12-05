-- Additive M05 migration. All definitions derive from the tested private storage,
-- transaction, identity, civil-date read, retention and RPC wrapper contracts.
-- Explicit grants only; no public table access, retention scheduler or deletion.
-- Worker and UI flags remain OFF until protected release and acceptance.

-- Source: specs/marketing-hub/creative-observation-storage-candidate.sql
-- Candidate only. No production migration or callable RPC.
create table crm_private.marketing_creative_observation_facts (
 artist_id uuid not null,
 ad_account_id text not null check (ad_account_id ~ '^[1-9][0-9]{1,24}$'),
 verified_at timestamptz not null,
 timezone_name text not null check (length(timezone_name) between 1 and 80),
 ad_id text not null check (ad_id ~ '^[1-9][0-9]{1,24}$'),
 source text not null check (source in ('meta_activity','approved_operation_readback')),
 event_type text not null,
 observed_event_at timestamptz not null,
 attempt_started_at timestamptz,
 detail text not null,
 old_creative_id text check (old_creative_id ~ '^[1-9][0-9]{1,24}$'),
 new_creative_id text check (new_creative_id ~ '^[1-9][0-9]{1,24}$'),
 first_observed_at timestamptz not null,
 last_observed_at timestamptz not null,
 check (first_observed_at <= last_observed_at and first_observed_at >= verified_at),
 check (observed_event_at <= first_observed_at + interval '1 minute'),
 check ((source='meta_activity' and event_type in ('create_ad','update_ad_creative','edit_and_update_ad_creative') and attempt_started_at is null)
 or (source='approved_operation_readback' and event_type='creative_readback' and attempt_started_at is not null and attempt_started_at<=observed_event_at
 and detail='pair' and old_creative_id is not null and new_creative_id is not null and old_creative_id<>new_creative_id)),
 check ((detail='pair' and old_creative_id is not null and new_creative_id is not null)
 or (detail='one_sided' and ((old_creative_id is null) <> (new_creative_id is null)))
 or (detail in ('missing','unsupported','oversized','malformed','conflicting_or_invalid','untyped_scalar','unrecognized') and old_creative_id is null and new_creative_id is null)),
 unique nulls not distinct (artist_id,ad_account_id,verified_at,timezone_name,ad_id,source,event_type,observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id)
);
create index marketing_creative_observation_scope_idx on crm_private.marketing_creative_observation_facts
 (artist_id,ad_account_id,verified_at,ad_id,observed_event_at desc);
create index marketing_creative_observation_account_idx on crm_private.marketing_creative_observation_facts(ad_account_id);
alter table crm_private.marketing_creative_observation_facts enable row level security;
revoke all on crm_private.marketing_creative_observation_facts from public,anon,authenticated,service_role;

-- Source: specs/marketing-hub/creative-observation-transaction-candidate.sql
-- Candidate only: not a migration, no exposed RPC or grants.
-- Caller must resolve expected registry epoch from trusted server state, not the producer body.
create function crm_private.store_marketing_creative_observation_candidate(
 p_snapshot jsonb, p_expected_account_id text, p_expected_verified_at timestamptz, p_expected_artist_id uuid
) returns text
language plpgsql security definer set search_path=pg_catalog
as $$
declare
 v_account text; v_artist uuid; v_zone text; v_epoch timestamptz;
 v_observed timestamptz; v_since timestamptz; v_until timestamptz;
 v_at timestamptz; v_attempt timestamptz; f jsonb;
 v_now timestamptz := statement_timestamp();
 v_iso constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$';
 v_id constant text := '^[1-9][0-9]{1,24}$';
 v_fmt constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
begin
 if current_setting('role',true) is distinct from 'service_role' and session_user <> 'service_role' then
   raise exception 'service only' using errcode='42501';
 end if;
 if jsonb_typeof(p_snapshot) is distinct from 'object' then
   raise exception 'invalid observation envelope' using errcode='22023';
 end if;
 if not (p_snapshot ?& array['version','account_id','timezone','ad_id','since','until','observed_at','history_complete','facts'])
    or (select count(*) from jsonb_object_keys(p_snapshot)) <> 9
    or p_snapshot->'version' is distinct from '1'::jsonb
    or p_snapshot->'history_complete' is distinct from 'false'::jsonb
    or jsonb_typeof(p_snapshot->'account_id') is distinct from 'string'
    or coalesce(p_snapshot->>'account_id','') !~ ('^act_'||substr(v_id,2))
    or jsonb_typeof(p_snapshot->'timezone') is distinct from 'string'
    or jsonb_typeof(p_snapshot->'ad_id') is distinct from 'string'
    or coalesce(p_snapshot->>'ad_id','') !~ v_id
    or jsonb_typeof(p_snapshot->'since') is distinct from 'number'
    or jsonb_typeof(p_snapshot->'until') is distinct from 'number'
    or coalesce(p_snapshot->>'since','') !~ '^[0-9]{1,10}$'
    or coalesce(p_snapshot->>'until','') !~ '^[0-9]{1,10}$'
    or jsonb_typeof(p_snapshot->'observed_at') is distinct from 'string'
    or coalesce(p_snapshot->>'observed_at','') !~ v_iso
    or jsonb_typeof(p_snapshot->'facts') is distinct from 'array'
    or p_expected_verified_at is null or p_expected_artist_id is null
    or p_snapshot->>'account_id' is distinct from p_expected_account_id then
   raise exception 'invalid observation envelope' using errcode='22023';
 end if;
 if jsonb_array_length(p_snapshot->'facts')>200 then
   raise exception 'observation batch exceeds limit' using errcode='22023';
 end if;
 v_since:=to_timestamp((p_snapshot->>'since')::bigint);
 v_until:=to_timestamp((p_snapshot->>'until')::bigint);
 v_observed:=(p_snapshot->>'observed_at')::timestamptz;
 if to_char(v_observed at time zone 'UTC',v_fmt)<>p_snapshot->>'observed_at'
    or v_observed<v_now-interval '15 minutes' or v_observed>v_now+interval '1 minute'
    or extract(epoch from v_since)<floor(extract(epoch from v_observed))-90*86400
    or v_until<=v_since
    or v_until-v_since>interval '7 days' or v_until>v_observed+interval '1 minute' then
   raise exception 'invalid observation interval' using errcode='22023';
 end if;
 v_account:=substr(p_snapshot->>'account_id',5);
 -- Exclusive lock serializes writers and registry changes for this account.
 select artist_id,timezone_name,verified_at into v_artist,v_zone,v_epoch
 from crm_private.meta_ad_account_identity where ad_account_id=v_account for update;
 if not found or v_artist is distinct from p_expected_artist_id or v_zone is distinct from p_snapshot->>'timezone'
    or v_epoch is distinct from p_expected_verified_at or v_observed<v_epoch then
   raise exception 'unverified or changed observation identity' using errcode='22023';
 end if;
 for f in select value from jsonb_array_elements(p_snapshot->'facts') loop
   if jsonb_typeof(f) is distinct from 'object' then
     raise exception 'invalid observation fact' using errcode='22023';
   end if;
   if not (f ?& array['source','event_type','at','attempt_started_at','detail','old_creative_id','new_creative_id'])
      or (select count(*) from jsonb_object_keys(f))<>7
      or jsonb_typeof(f->'source') is distinct from 'string'
      or jsonb_typeof(f->'event_type') is distinct from 'string'
      or jsonb_typeof(f->'detail') is distinct from 'string'
      or jsonb_typeof(f->'at') is distinct from 'string'
      or coalesce(f->>'at','') !~ v_iso
      or (f->'attempt_started_at'<>'null'::jsonb and
           (jsonb_typeof(f->'attempt_started_at') is distinct from 'string' or coalesce(f->>'attempt_started_at','') !~ v_iso))
      or (f->'old_creative_id'<>'null'::jsonb and
           (jsonb_typeof(f->'old_creative_id') is distinct from 'string' or coalesce(f->>'old_creative_id','') !~ v_id))
      or (f->'new_creative_id'<>'null'::jsonb and
           (jsonb_typeof(f->'new_creative_id') is distinct from 'string' or coalesce(f->>'new_creative_id','') !~ v_id)) then
     raise exception 'invalid observation fact' using errcode='22023';
   end if;
   v_at:=(f->>'at')::timestamptz;
   v_attempt:=(f->>'attempt_started_at')::timestamptz;
   if to_char(v_at at time zone 'UTC',v_fmt)<>f->>'at' or v_at<v_since or v_at>v_until
      or (v_attempt is not null and
          (to_char(v_attempt at time zone 'UTC',v_fmt)<>f->>'attempt_started_at' or v_attempt<to_timestamp(0) or v_attempt>v_at)) then
     raise exception 'invalid observation fact interval' using errcode='22023';
   end if;
   -- Table checks enforce allowed event/detail combinations and IDs.
   insert into crm_private.marketing_creative_observation_facts as t
     (artist_id,ad_account_id,verified_at,timezone_name,ad_id,source,event_type,observed_event_at,
      attempt_started_at,detail,old_creative_id,new_creative_id,first_observed_at,last_observed_at)
   values(v_artist,v_account,v_epoch,v_zone,p_snapshot->>'ad_id',f->>'source',f->>'event_type',v_at,
      v_attempt,f->>'detail',f->>'old_creative_id',f->>'new_creative_id',v_observed,v_observed)
   on conflict(artist_id,ad_account_id,verified_at,timezone_name,ad_id,source,event_type,
     observed_event_at,attempt_started_at,detail,old_creative_id,new_creative_id)
   do update set first_observed_at=least(t.first_observed_at,excluded.first_observed_at),
                 last_observed_at=greatest(t.last_observed_at,excluded.last_observed_at)
   where excluded.first_observed_at<t.first_observed_at or excluded.last_observed_at>t.last_observed_at;
 end loop;
 -- Quota is checked under the registry lock. Failure rolls back every write in this call.
 if (select count(*) from crm_private.marketing_creative_observation_facts
     where artist_id=v_artist and ad_account_id=v_account and verified_at=v_epoch)>5000 then
   raise exception 'observation storage quota exceeded' using errcode='22023';
 end if;
 -- Include every previous epoch and artist for this account. Rebinding must
 -- not reset the total storage cap; do not delete existing facts to fit a batch.
 if (select count(*) from crm_private.marketing_creative_observation_facts
     where ad_account_id=v_account)>10000 then
   raise exception 'observation account storage quota exceeded' using errcode='22023';
 end if;
 -- Empty reads do not erase history. Coverage/receipts remain a separate future contract.
 return 'accepted';
end $$;
revoke all on function crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid)
 from public,anon,authenticated,service_role;

-- Source: specs/marketing-hub/creative-observation-identity-candidate.sql
-- Candidate only. Not installed, not exposed, no callable grants.
-- Expected artist must originate from a trusted server-owned actor/account
-- mapping, never from a signed or unsigned producer payload.
create function crm_private.marketing_creative_observation_identity_candidate(
 p_account_id text, p_expected_artist_id uuid
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog
as $$
declare v_identity jsonb;
begin
 if current_setting('role',true) is distinct from 'service_role' and session_user <> 'service_role' then
   raise exception 'service only' using errcode='42501';
 end if;
 if coalesce(p_account_id,'') !~ '^act_[1-9][0-9]{1,24}$' or p_expected_artist_id is null then
   return null;
 end if;
 select jsonb_build_object('account_id',p_account_id,'timezone',i.timezone_name,
   'verified_at',to_char(i.verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
 into v_identity
 from crm_private.meta_ad_account_identity i
 where i.ad_account_id=substr(p_account_id,5) and i.artist_id=p_expected_artist_id
 and isfinite(i.verified_at) and i.verified_at<=statement_timestamp()
 and length(i.timezone_name) between 1 and 80
 and exists(select 1 from pg_timezone_names z where z.name=i.timezone_name);
 return v_identity;
end $$;
revoke all on function crm_private.marketing_creative_observation_identity_candidate(text,uuid)
 from public,anon,authenticated,service_role;

-- Source: specs/marketing-hub/creative-observation-read-candidate.sql
-- Candidate only. No production migration or callable grants.
-- One explicitly selected artist/account/ad. The current registry is the
-- authority for ownership, time zone and the verification epoch.
create function crm_private.marketing_creative_observation_read_candidate(
 p_artist_id uuid, p_account_id text, p_ad_id text, p_since date, p_until date
) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog
as $$
declare
 v_zone text; v_epoch timestamptz; v_today date;
 v_start timestamptz; v_end timestamptz;
 v_items jsonb; v_truncated boolean;
begin
 if crm_private.jwt_role() is distinct from 'authenticated' or auth.uid() is null
    or p_artist_id is null
    or crm_private.has_artist_capability(p_artist_id,'view_enquiries') is distinct from true
    or crm_private.has_artist_capability(p_artist_id,'view_finance') is distinct from true then
   raise exception 'not_authorized' using errcode='42501';
 end if;
 if coalesce(p_account_id,'') !~ '^act_[1-9][0-9]{1,24}$'
    or coalesce(p_ad_id,'') !~ '^[1-9][0-9]{1,24}$'
    or p_since is null or p_until is null or not isfinite(p_since) or not isfinite(p_until)
    or p_until<p_since or p_until-p_since>30 then
   raise exception 'invalid_observation_period' using errcode='22023';
 end if;
 select i.timezone_name,i.verified_at into v_zone,v_epoch
 from crm_private.meta_ad_account_identity i
 where i.artist_id=p_artist_id and i.ad_account_id=substr(p_account_id,5)
 and isfinite(i.verified_at) and i.verified_at<=statement_timestamp()
 and exists(select 1 from pg_timezone_names z where z.name=i.timezone_name);
 if not found then
   raise exception 'not_authorized' using errcode='42501';
 end if;
 v_today:=(statement_timestamp() at time zone v_zone)::date;
 if p_since<v_today-90 or p_until>v_today then
   raise exception 'invalid_observation_period' using errcode='22023';
 end if;
 -- UTC prefilter is deliberately conservative: civil dates may repeat or skip at midnight.
 v_start:=(p_since::timestamp at time zone 'UTC')-interval '1 day';
 v_end:=((p_until+1)::timestamp at time zone 'UTC')+interval '1 day';
 with bounded as (
   select f.source,f.event_type,f.observed_event_at,f.attempt_started_at,f.detail,
          f.old_creative_id,f.new_creative_id,f.first_observed_at,f.last_observed_at,
          row_number() over(order by f.observed_event_at desc,f.source,f.event_type,
            f.attempt_started_at nulls last,f.detail,f.old_creative_id nulls last,f.new_creative_id nulls last) as n
   from crm_private.marketing_creative_observation_facts f
   where f.artist_id=p_artist_id and f.ad_account_id=substr(p_account_id,5)
     and f.ad_id=p_ad_id and f.timezone_name=v_zone and f.verified_at=v_epoch
     and f.observed_event_at>=v_start and f.observed_event_at<v_end
     and (f.observed_event_at at time zone v_zone)::date between p_since and p_until
   order by n limit 101
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'source',source,'event_type',event_type,
   'at',to_char(observed_event_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'attempt_started_at',to_char(attempt_started_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'detail',detail,'old_creative_id',old_creative_id,'new_creative_id',new_creative_id,
   'first_observed_at',to_char(first_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'last_observed_at',to_char(last_observed_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 ) order by n) filter(where n<=100),'[]'::jsonb),count(*)>100
 into v_items,v_truncated from bounded;
 -- Absence of observations is not absence of changes. Neither evidence source
 -- establishes delivery time, coverage or money allocated to a creative.
 return jsonb_build_object('version',1,'account_id',p_account_id,'ad_id',p_ad_id,
   'timezone',v_zone,'since',p_since,'until',p_until,
   'status',case when jsonb_array_length(v_items)>0 then 'observations_present' else 'no_observations' end,
   'history_complete',false,'truncated',v_truncated,'observations',v_items);
end $$;
revoke all on function crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date)
 from public,anon,authenticated,service_role;

-- Source: specs/marketing-hub/creative-observation-retention-candidate.sql
-- Candidate only. No migration, grants, scheduler or enabled deletion.
-- Proposed retention: 92 elapsed days from the observed event (two extra
-- days beyond the 90-day UTC ingestion/local-date read windows), plus a
-- 24-hour grace after the last observation. Neither clock is caller supplied.
-- Old epochs remain invisible to reads; the same age policy applies to them.
create index marketing_creative_observation_retention_idx
 on crm_private.marketing_creative_observation_facts(observed_event_at,last_observed_at);

create function crm_private.marketing_creative_observation_retention_candidate(
 p_batch_size integer default 100, p_dry_run boolean default true
) returns jsonb
language plpgsql security definer set search_path=pg_catalog
as $$
declare
 v_cutoff timestamptz:=statement_timestamp()-interval '2208 hours';
 v_grace timestamptz:=statement_timestamp()-interval '24 hours';
 v_count integer;
begin
 if current_setting('role',true) is distinct from 'service_role' and session_user <> 'service_role' then
   raise exception 'service only' using errcode='42501';
 end if;
 if p_batch_size is null or p_batch_size not between 1 and 200 or p_dry_run is null then
   raise exception 'invalid retention batch' using errcode='22023';
 end if;
 if p_dry_run then
   -- Bounded preview, not a full-table total or an authorization to delete.
   select count(*) into v_count from (
     select 1 from crm_private.marketing_creative_observation_facts f
     where f.observed_event_at<v_cutoff and f.last_observed_at<v_grace
     order by f.observed_event_at,f.last_observed_at,f.ctid
     limit p_batch_size
   ) preview;
 else
   -- Lock rows before removing them, skip rows busy with another transaction.
   -- Recheck the fixed age predicates in the delete statement. No registry
   -- mutation, money/client data, or pruning merely to accept new observations.
   with batch as materialized (
     select f.ctid from crm_private.marketing_creative_observation_facts f
     where f.observed_event_at<v_cutoff and f.last_observed_at<v_grace
     order by f.observed_event_at,f.last_observed_at,f.ctid
     limit p_batch_size for update skip locked
   ), removed as (
     delete from crm_private.marketing_creative_observation_facts f using batch b
     where f.ctid=b.ctid and f.observed_event_at<v_cutoff and f.last_observed_at<v_grace
     returning 1
   )
   select count(*) into v_count from removed;
 end if;
 return jsonb_build_object('dry_run',p_dry_run,'batch_limit',p_batch_size,
   'processed',v_count,'batch_full',v_count=p_batch_size);
end $$;
revoke all on function crm_private.marketing_creative_observation_retention_candidate(integer,boolean)
 from public,anon,authenticated,service_role;

-- Source: specs/marketing-hub/creative-observation-rpc-wrappers.sql
-- Deployment-ready wrapper contract, installed only in disposable CI here.
-- The canonical migration will embed the reviewed private definitions and
-- these wrappers. Existing private schema USAGE is required, no table grants.
grant execute on function crm_private.marketing_creative_observation_identity_candidate(text,uuid) to service_role;
grant execute on function crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid) to service_role;
grant execute on function crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date) to authenticated;

create function public.service_marketing_creative_observation_identity(p_account_id text,p_expected_artist_id uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select crm_private.marketing_creative_observation_identity_candidate(p_account_id,p_expected_artist_id);
$$;
revoke all on function public.service_marketing_creative_observation_identity(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.service_marketing_creative_observation_identity(text,uuid) to service_role;

create function public.service_store_marketing_creative_observations(p_snapshot jsonb,p_expected_account_id text,p_expected_verified_at timestamptz,p_expected_artist_id uuid)
returns text language sql security invoker set search_path=pg_catalog as $$
 select crm_private.store_marketing_creative_observation_candidate(p_snapshot,p_expected_account_id,p_expected_verified_at,p_expected_artist_id);
$$;
revoke all on function public.service_store_marketing_creative_observations(jsonb,text,timestamptz,uuid) from public,anon,authenticated,service_role;
grant execute on function public.service_store_marketing_creative_observations(jsonb,text,timestamptz,uuid) to service_role;

create function public.get_marketing_creative_observations(p_artist_id uuid,p_account_id text,p_ad_id text,p_since date,p_until date)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
 select crm_private.marketing_creative_observation_read_candidate(p_artist_id,p_account_id,p_ad_id,p_since,p_until);
$$;
revoke all on function public.get_marketing_creative_observations(uuid,text,text,date,date) from public,anon,authenticated,service_role;
grant execute on function public.get_marketing_creative_observations(uuid,text,text,date,date) to authenticated;
-- Maintenance retains no grants; activation is a separate policy decision.
