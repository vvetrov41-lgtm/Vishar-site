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
