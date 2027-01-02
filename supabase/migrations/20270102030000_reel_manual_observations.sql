-- Dormant manual-owned Reel observations; distinct from Reels Lab variants.
-- Collection and registration still require the existing protected scheduler gates.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table crm_private.reel_insight_posts
  add column source_kind text not null default 'variant',
  alter column variant_id drop not null,
  alter column render_sha256 drop not null,
  drop constraint reel_insight_posts_placement_known,
  add constraint reel_insight_posts_source_shape check (
    (source_kind = 'variant' and placement in ('trial','regular')
      and variant_id is not null and render_sha256 is not null)
    or
    (source_kind = 'manual_owned' and placement = 'unknown'
      and variant_id is null and render_sha256 is null and graduated_at is null)
  );

-- Existing variant APIs cannot enumerate or delete manual observations.
create or replace function public.service_delete_reel_post(p_artist_id uuid, p_media_id text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  delete from crm_private.reel_insight_posts p
  where p.media_id = p_media_id and p.artist_id = p_artist_id and p.source_kind = 'variant';
  return found;
end;
$$;

create or replace function public.service_list_reel_insights(p_artist_id uuid)
returns table (
  media_id      text,
  variant_id    text,
  render_sha256 text,
  published_at  timestamptz,
  placement     text,
  graduated_at  timestamptz,
  age_hours     integer,
  status        text,
  preliminary   boolean,
  audience      text,
  graph_version text,
  bundle        jsonb
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  perform crm_private.require_active_artist(p_artist_id);
  return query
  select p.media_id, p.variant_id, p.render_sha256, p.published_at, p.placement, p.graduated_at,
         ages.hours,
         case
           when r.captured_at is not null then 'captured'
           when now() < p.published_at + make_interval(hours => ages.hours) then 'pending'
           when now() <= p.published_at + make_interval(hours => ages.hours + 2) then 'due'
           else 'missed'
         end,
         ages.hours = 24,
         case
           when r.captured_at is null then null
           when p.placement = 'regular' then 'regular'
           when p.graduated_at <= r.captured_at then 'mixed_after_graduation'
           else 'non_followers'
         end,
         r.graph_version, r.bundle
  from (
    select o.*
    from crm_private.reel_insight_posts o
    join public.artist_integrations i
      on i.artist_id = o.artist_id
     and i.integration_type = 'instagram'::public.artist_integration_type
     and i.provider = 'instagram_login'
     and i.integration_key = o.integration_key
     and i.is_enabled
     and i.configuration ->> 'instagram_user_id' = o.instagram_user_id
    where o.artist_id = p_artist_id and o.source_kind = 'variant'
      and o.published_at >= now() - crm_private.reel_insight_retention()
    order by o.published_at desc, o.media_id
    limit 300
  ) p
  cross join (values (24), (72), (168)) as ages(hours)
  left join crm_private.reel_insight_readings r
    on r.media_id = p.media_id and r.age_hours = ages.hours
  order by p.published_at, p.media_id, ages.hours;
end;
$$;

-- The Worker alone supplies the verified operator and exact provider-bound
-- account and publication time after its same-token ownership/consent checks.
-- Recheck current grants and binding under row locks at persistence. No bare
-- service role may fabricate a browser profile or choose a different account.
create function public.service_register_manual_reel_observation(
  p_profile_id uuid, p_artist_id uuid, p_media_id text,
  p_published_at timestamptz, p_integration_key text, p_instagram_user_id text
) returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_auth record;
  v_added integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'manual Reel observations are backend-only' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'manual Reel registration requires read committed' using errcode = '55000';
  end if;
  if p_media_id is null or p_media_id !~ '^[0-9]{5,40}$'
     or p_instagram_user_id is null or p_instagram_user_id !~ '^[0-9]{5,40}$'
     or p_published_at is null or p_published_at > clock_timestamp() then
    raise exception 'invalid manual Reel receipt' using errcode = '22023';
  end if;
  -- Lock only the exact existing artist/profile/membership/integration rows
  -- on which the established authorizer depends. Missing rows refuse.
  perform 1 from public.artists where id = p_artist_id and is_active for share;
  if not found then raise exception 'artist inactive' using errcode = '42501'; end if;
  perform 1 from crm_private.artist_state where artist_id = p_artist_id and is_active for share;
  if not found then raise exception 'artist inactive' using errcode = '42501'; end if;
  perform 1 from crm_private.profile_access where profile_id = p_profile_id and is_active for share;
  if not found then raise exception 'profile inactive' using errcode = '42501'; end if;
  perform 1 from crm_private.artist_access where profile_id = p_profile_id and artist_id = p_artist_id and is_active for share;
  if not found then raise exception 'artist access missing' using errcode = '42501'; end if;
  perform 1 from public.artist_integrations i
    where i.artist_id = p_artist_id and i.integration_type = 'instagram'::public.artist_integration_type
      and i.provider = 'instagram_login' and i.integration_key = p_integration_key and i.is_enabled
      and i.configuration ->> 'instagram_user_id' = p_instagram_user_id for share;
  if not found then raise exception 'Instagram connection changed' using errcode = '23503'; end if;
  select * into strict v_auth from public.service_authorize_instagram_connection(p_profile_id,p_artist_id);
  if v_auth.is_enabled is distinct from true or v_auth.integration_key is distinct from p_integration_key
      or v_auth.instagram_user_id is distinct from p_instagram_user_id then
    raise exception 'Instagram connection changed' using errcode = '23503';
  end if;

  -- Idempotent exact receipt only. No converting/overwriting variants, no
  -- manual signup for an older post whose first window has already opened.
  if exists (select 1 from crm_private.reel_insight_posts p where p.media_id=p_media_id
       and p.source_kind='manual_owned' and p.artist_id=p_artist_id and p.integration_key=p_integration_key
       and p.instagram_user_id=p_instagram_user_id and p.published_at=p_published_at) then
    return false;
  end if;
  if p_published_at <= clock_timestamp() - interval '24 hours' then
    raise exception 'manual Reel must be registered before its first window' using errcode = '22023';
  end if;
  insert into crm_private.reel_insight_posts
    (media_id,artist_id,integration_key,instagram_user_id,published_at,placement,source_kind,variant_id,render_sha256)
  values (p_media_id,p_artist_id,p_integration_key,p_instagram_user_id,p_published_at,'unknown','manual_owned',null,null)
  on conflict do nothing;
  get diagnostics v_added = row_count;
  if v_added = 0 and not exists (
      select 1 from crm_private.reel_insight_posts p where p.media_id=p_media_id
       and p.source_kind='manual_owned' and p.artist_id=p_artist_id and p.integration_key=p_integration_key
       and p.instagram_user_id=p_instagram_user_id and p.published_at=p_published_at) then
    raise exception 'this Reel already has a different receipt' using errcode = '23505';
  end if;
  return v_added=1;
end;
$$;

create function public.service_list_manual_reel_observations(p_profile_id uuid,p_artist_id uuid)
returns table (
  media_id text,published_at timestamptz,source_kind text,placement text,
  age_hours integer,status text,preliminary boolean,graph_version text,bundle jsonb
)
language plpgsql stable security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_auth record;
begin
  if not crm_private.is_service_backend() then
    raise exception 'manual Reel observations are backend-only' using errcode='42501';
  end if;
  select * into strict v_auth from public.service_authorize_instagram_connection(p_profile_id,p_artist_id);
  if v_auth.is_enabled is distinct from true then
    raise exception 'Instagram connection unavailable' using errcode='23503';
  end if;
  return query select p.media_id,p.published_at,p.source_kind,p.placement,ages.hours,
    case when r.captured_at is not null then 'captured'
         when now()<p.published_at+make_interval(hours=>ages.hours) then 'pending'
         when now()<=p.published_at+make_interval(hours=>ages.hours+2) then 'due'
         else 'missed' end,
    ages.hours=24,r.graph_version,r.bundle
  from (select o.* from crm_private.reel_insight_posts o
        where o.artist_id=p_artist_id and o.source_kind='manual_owned'
          and o.integration_key=v_auth.integration_key and o.instagram_user_id=v_auth.instagram_user_id
          and o.published_at>=now()-crm_private.reel_insight_retention()
        order by o.published_at desc,o.media_id limit 300) p
  cross join (values(24),(72),(168)) ages(hours)
  left join crm_private.reel_insight_readings r on r.media_id=p.media_id and r.age_hours=ages.hours
  order by p.published_at,p.media_id,ages.hours;
end;
$$;

create function public.service_delete_manual_reel_observation(p_profile_id uuid,p_artist_id uuid,p_media_id text)
returns boolean
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'manual Reel observations are backend-only' using errcode='42501';
  end if;
  -- Same existing artist operator authorization, even after disconnect.
  perform 1 from public.service_authorize_instagram_connection(p_profile_id,p_artist_id);
  delete from crm_private.reel_insight_posts p
  where p.media_id=p_media_id and p.artist_id=p_artist_id and p.source_kind='manual_owned';
  return found;
end;
$$;

revoke all on function public.service_register_manual_reel_observation(uuid,uuid,text,timestamptz,text,text) from public,anon,authenticated,service_role;
revoke all on function public.service_list_manual_reel_observations(uuid,uuid) from public,anon,authenticated,service_role;
revoke all on function public.service_delete_manual_reel_observation(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.service_register_manual_reel_observation(uuid,uuid,text,timestamptz,text,text) to service_role;
grant execute on function public.service_list_manual_reel_observations(uuid,uuid) to service_role;
grant execute on function public.service_delete_manual_reel_observation(uuid,uuid,text) to service_role;
-- Existing claim/record/retention operate on both explicitly registered sources,
-- with unchanged exact age windows, current account checks and immutable receipts.
commit;
