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
