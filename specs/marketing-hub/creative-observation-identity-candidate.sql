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
