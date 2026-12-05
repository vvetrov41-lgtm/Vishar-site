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
