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
