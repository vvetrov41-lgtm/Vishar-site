-- DRAFT. Not a migration: no version is reserved and no release manifest names
-- it. See README.md for the contract and for what must happen before it moves
-- to supabase/migrations.
--
-- Same-age insights of published Reels, for the existing Instagram connector.
-- Every function is callable by the service backend only. No token, URL,
-- caption, participant or client data has a place to be stored here.

begin;

-- ---------------------------------------------------------------------------
-- Published Reels
-- ---------------------------------------------------------------------------

-- Kept for 90 days after publication: the last reading is taken on day 7, and
-- Reels Lab keeps its own copy.
create function crm_private.reel_insight_retention()
returns interval language sql immutable as $$ select interval '90 days' $$;
revoke all on function crm_private.reel_insight_retention()
  from public, anon, authenticated, service_role;

create table crm_private.reel_insight_posts (
  media_id          text primary key,
  artist_id         uuid not null references public.artists(id) on delete cascade,
  -- The account that published it, fixed at registration. A later reconnect to
  -- another account can therefore never read or answer for this post.
  integration_key   text not null,
  instagram_user_id text not null,
  published_at      timestamptz not null,
  placement         text not null,
  graduated_at      timestamptz,
  -- Provenance: the exact approved Reels Lab variant and rendered file.
  variant_id        text not null,
  render_sha256     text not null,
  registered_at     timestamptz not null default now(),

  constraint reel_insight_posts_variant_key unique (artist_id, variant_id),
  constraint reel_insight_posts_media_shape check (media_id ~ '^[0-9]{5,40}$'),
  constraint reel_insight_posts_account_shape check (instagram_user_id ~ '^[0-9]{5,40}$'),
  constraint reel_insight_posts_placement_known check (placement in ('trial', 'regular')),
  constraint reel_insight_posts_variant_shape check (variant_id ~ '^[0-9a-f]{64}$'),
  constraint reel_insight_posts_render_shape check (render_sha256 ~ '^[0-9a-f]{64}$'),
  constraint reel_insight_posts_graduation_valid
    check (graduated_at is null or (placement = 'trial' and graduated_at >= published_at))
);

-- ---------------------------------------------------------------------------
-- One reading per post and age
-- ---------------------------------------------------------------------------

create table crm_private.reel_insight_readings (
  media_id      text not null references crm_private.reel_insight_posts(media_id) on delete cascade,
  age_hours     integer not null,
  claim_token   uuid not null,
  claimed_at    timestamptz not null,
  attempts      integer not null default 1,
  captured_at   timestamptz,
  recorded_at   timestamptz,
  graph_version text,
  bundle        jsonb,

  primary key (media_id, age_hours),
  constraint reel_insight_readings_claim_key unique (claim_token),
  constraint reel_insight_readings_age_known check (age_hours in (24, 72, 168)),
  constraint reel_insight_readings_complete
    check (num_nonnulls(captured_at, recorded_at, graph_version, bundle) in (0, 4)),
  constraint reel_insight_readings_bundle_size
    check (bundle is null or pg_column_size(bundle) <= 4096)
);

alter table crm_private.reel_insight_posts enable row level security;
alter table crm_private.reel_insight_readings enable row level security;
revoke all on crm_private.reel_insight_posts, crm_private.reel_insight_readings
  from public, anon, authenticated, service_role;

comment on table crm_private.reel_insight_posts is
  'Published Reels to be read at 24, 72 and 168 hours, with the publishing account and Reels Lab provenance. No token or caption.';
comment on table crm_private.reel_insight_readings is
  'One immutable reading per Reel and age. A slot without captured_at is only a claim; a slot that was never captured in its window stays missed.';

-- ---------------------------------------------------------------------------
-- Registration and trial graduation
-- ---------------------------------------------------------------------------

create function public.service_register_reel_post(
  p_artist_id     uuid,
  p_media_id      text,
  p_published_at  timestamptz,
  p_placement     text,
  p_variant_id    text,
  p_render_sha256 text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_key     text;
  v_account text;
  v_added   integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  perform crm_private.require_active_artist(p_artist_id);
  if p_published_at is null or p_published_at > now() then
    raise exception 'the publication time is missing or in the future' using errcode = '22023';
  end if;
  if p_published_at < now() - crm_private.reel_insight_retention() then
    raise exception 'this Reel is older than the retention period' using errcode = '22023';
  end if;

  select i.integration_key, i.configuration ->> 'instagram_user_id'
    into v_key, v_account
  from public.artist_integrations i
  join public.artists a on a.id = i.artist_id
  where i.artist_id = p_artist_id
    and i.integration_type = 'instagram'::public.artist_integration_type
    and i.provider = 'instagram_login'
    and i.integration_key = a.slug || '-instagram'
    and i.is_enabled;
  if v_account is null then
    raise exception 'this artist has no connected Instagram account' using errcode = '23503';
  end if;

  insert into crm_private.reel_insight_posts
    (media_id, artist_id, integration_key, instagram_user_id, published_at,
     placement, variant_id, render_sha256)
  values
    (p_media_id, p_artist_id, v_key, v_account, p_published_at,
     p_placement, p_variant_id, p_render_sha256)
  on conflict do nothing;
  get diagnostics v_added = row_count;

  -- A repeat of the same receipt is fine; any different one is refused.
  if v_added = 0 and not exists (
    select 1 from crm_private.reel_insight_posts p
    where p.media_id = p_media_id
      and p.artist_id = p_artist_id
      and p.instagram_user_id = v_account
      and p.published_at = p_published_at
      and p.placement = p_placement
      and p.variant_id = p_variant_id
      and p.render_sha256 = p_render_sha256
  ) then
    raise exception 'this Reel or variant already has a different receipt' using errcode = '23505';
  end if;
  return v_added = 1;
end;
$$;

create function public.service_record_reel_graduation(
  p_artist_id    uuid,
  p_media_id     text,
  p_graduated_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_post crm_private.reel_insight_posts;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  select * into v_post
  from crm_private.reel_insight_posts p
  where p.media_id = p_media_id and p.artist_id = p_artist_id
  for update;
  if not found then
    raise exception 'this artist has no such Reel' using errcode = '23503';
  end if;
  if v_post.placement <> 'trial' then
    raise exception 'only a trial Reel can graduate' using errcode = '22023';
  end if;
  if p_graduated_at is null or p_graduated_at > now() or p_graduated_at < v_post.published_at then
    raise exception 'the graduation time is outside the life of this Reel' using errcode = '22023';
  end if;
  if v_post.graduated_at is not null then
    if v_post.graduated_at = p_graduated_at then return false; end if;
    raise exception 'this Reel already has a different graduation time' using errcode = '23505';
  end if;
  update crm_private.reel_insight_posts p
    set graduated_at = p_graduated_at
  where p.media_id = p_media_id;
  return true;
end;
$$;

-- Removes one Reel with its readings, whichever account published it. A live
-- claim for it stops working. Nothing on Instagram changes.
create function public.service_delete_reel_post(p_artist_id uuid, p_media_id text)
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
  where p.media_id = p_media_id and p.artist_id = p_artist_id;
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- Claim and record
-- ---------------------------------------------------------------------------

-- Leases slots that are open right now: from the exact age until two hours
-- later. An unfinished lease frees itself after four minutes, so the next
-- five-minute tick retries it. A closed window is never offered again.
-- The same call removes what is past retention, so no other job is needed.
create function public.service_claim_reel_insights(p_limit integer default 5)
returns table (
  claim_token       uuid,
  artist_id         uuid,
  integration_key   text,
  instagram_user_id text,
  media_id          text,
  age_hours         integer
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
#variable_conflict use_column
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 20 then
    raise exception 'the claim limit must be between 1 and 20' using errcode = '22023';
  end if;

  delete from crm_private.reel_insight_posts p
  where p.published_at < now() - crm_private.reel_insight_retention();

  return query
  with due as (
    select p.media_id, ages.hours
    from crm_private.reel_insight_posts p
    cross join (values (24), (72), (168)) as ages(hours)
    join crm_private.artist_state s on s.artist_id = p.artist_id and s.is_active
    join public.artist_integrations i
      on i.artist_id = p.artist_id
     and i.integration_type = 'instagram'::public.artist_integration_type
     and i.provider = 'instagram_login'
     and i.integration_key = p.integration_key
     and i.is_enabled
     and i.configuration ->> 'instagram_user_id' = p.instagram_user_id
    left join crm_private.reel_insight_readings r
      on r.media_id = p.media_id and r.age_hours = ages.hours
    where now() >= p.published_at + make_interval(hours => ages.hours)
      and now() <= p.published_at + make_interval(hours => ages.hours + 2)
      and r.captured_at is null
      and (r.claimed_at is null or r.claimed_at < now() - interval '4 minutes')
    -- Fewest attempts first, so failing posts cannot starve the others.
    order by coalesce(r.attempts, 0), p.published_at, p.media_id
    limit p_limit
  ), leased as (
    insert into crm_private.reel_insight_readings as r (media_id, age_hours, claim_token, claimed_at)
    select d.media_id, d.hours, gen_random_uuid(), now() from due d
    on conflict (media_id, age_hours) do update
      set claim_token = excluded.claim_token,
          claimed_at = excluded.claimed_at,
          attempts = r.attempts + 1
      where r.captured_at is null and r.claimed_at < now() - interval '4 minutes'
    returning r.claim_token, r.media_id, r.age_hours
  )
  select l.claim_token, p.artist_id, p.integration_key, p.instagram_user_id, l.media_id, l.age_hours
  from leased l
  join crm_private.reel_insight_posts p on p.media_id = l.media_id
  order by p.artist_id, l.media_id;
end;
$$;

-- Stores one reading for a live claim. The bundle is accepted only in its exact
-- shape, so nothing but contract fields (and never a token) can be stored.
create function public.service_record_reel_insights(
  p_claim_token   uuid,
  p_graph_version text,
  p_bundle        jsonb
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_reading  crm_private.reel_insight_readings;
  v_post     crm_private.reel_insight_posts;
  v_now      timestamptz;
  v_opens    timestamptz;
  v_captured timestamptz;
  v_media_at timestamptz;
  v_entry    jsonb;
  v_name     text;
  v_value    jsonb;
  v_seen     text[] := '{}';
  v_values   integer := 0;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel insights are backend-only' using errcode = '42501';
  end if;
  if p_claim_token is null or p_bundle is null
     or p_graph_version is null or p_graph_version !~ '^v[0-9]{1,3}\.[0-9]{1,2}$' then
    raise exception 'a claim, a bundle and a Graph version are required' using errcode = '22023';
  end if;

  select * into v_reading
  from crm_private.reel_insight_readings r
  where r.claim_token = p_claim_token
  for update;
  if not found then
    raise exception 'this claim was replaced or never existed' using errcode = '55000';
  end if;
  if v_reading.captured_at is not null then
    if v_reading.bundle = p_bundle and v_reading.graph_version = p_graph_version then return false; end if;
    raise exception 'this reading is already recorded' using errcode = '23505';
  end if;
  -- Wall clock after the lock: now() would still be the transaction's start.
  v_now := clock_timestamp();
  -- An expired lease is dead even if nobody has claimed the slot again.
  if v_reading.claimed_at < v_now - interval '4 minutes' then
    raise exception 'this claim has expired' using errcode = '55000';
  end if;
  select * into strict v_post from crm_private.reel_insight_posts p where p.media_id = v_reading.media_id;
  -- The connection may have changed since the claim.
  if not exists (
    select 1
    from public.artist_integrations i
    join crm_private.artist_state s on s.artist_id = i.artist_id and s.is_active
    where i.artist_id = v_post.artist_id
      and i.integration_type = 'instagram'::public.artist_integration_type
      and i.provider = 'instagram_login'
      and i.integration_key = v_post.integration_key
      and i.is_enabled
      and i.configuration ->> 'instagram_user_id' = v_post.instagram_user_id
  ) then
    raise exception 'this Reel no longer has its connected account' using errcode = '55000';
  end if;

  -- Exact shape. `is distinct from` also refuses missing and null parts.
  if (select array_agg(k order by k) from jsonb_object_keys(
        case when jsonb_typeof(p_bundle) = 'object' then p_bundle else '{}' end) k)
       is distinct from array['captured_at', 'insights', 'media']
     or p_bundle -> 'media' is distinct from jsonb_build_object(
          'id', v_post.media_id,
          'owner', jsonb_build_object('id', v_post.instagram_user_id),
          'timestamp', p_bundle #> '{media,timestamp}')
     or p_bundle -> 'insights' is distinct from jsonb_build_object('data', p_bundle #> '{insights,data}')
     or jsonb_typeof(p_bundle #> '{insights,data}') is distinct from 'array'
     or jsonb_typeof(p_bundle -> 'captured_at') is distinct from 'string'
     or jsonb_typeof(p_bundle #> '{media,timestamp}') is distinct from 'string'
     or p_bundle ->> 'captured_at'
          !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:?[0-9]{2})$'
     or p_bundle #>> '{media,timestamp}'
          !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:?[0-9]{2})$'
  then
    raise exception 'the bundle is not a reading of this Reel by its own account' using errcode = '22023';
  end if;

  for v_entry in select e from jsonb_array_elements(p_bundle #> '{insights,data}') e loop
    v_name := v_entry ->> 'name';
    v_value := v_entry #> '{values,0,value}';
    if v_name is null
       or v_name not in ('views', 'reach', 'shares', 'saved', 'reels_skip_rate')
       or v_name = any (v_seen)
       or v_entry is distinct from jsonb_build_object(
            'id', v_post.media_id || '/insights/' || v_name || '/lifetime',
            'name', v_name,
            'period', 'lifetime',
            'values', case when v_value is null then '[]'::jsonb
                           else jsonb_build_array(jsonb_build_object('value', v_value)) end)
    then
      raise exception 'an insights entry is not in the contract' using errcode = '22023';
    end if;
    v_seen := v_seen || v_name;
    if v_value is not null then
      if jsonb_typeof(v_value) <> 'number' then
        raise exception 'an insights value is not a number' using errcode = '22023';
      end if;
      if v_value::text::numeric < 0
         or (v_name = 'reels_skip_rate' and v_value::text::numeric > 100)
         or (v_name <> 'reels_skip_rate' and v_value::text::numeric % 1 <> 0) then
        raise exception 'an insights value is out of range' using errcode = '22023';
      end if;
      v_values := v_values + 1;
    end if;
  end loop;
  if not 'reels_skip_rate' = any (v_seen) then
    raise exception 'this media is not proven to be a Reel' using errcode = '22023';
  end if;
  if v_values = 0 then
    raise exception 'no metric has a value yet' using errcode = '22023';
  end if;

  v_captured := (p_bundle ->> 'captured_at')::timestamptz;
  v_media_at := (p_bundle #>> '{media,timestamp}')::timestamptz;
  if abs(extract(epoch from v_media_at - v_post.published_at)) > 600 then
    raise exception 'the receipt and Instagram disagree about the publication time' using errcode = '22023';
  end if;
  -- Lifetime totals cannot be backfilled. The read must belong to this claim
  -- and to the slot's own window, never before the exact age. One minute covers
  -- clock difference against the claim and the present, not the age.
  v_opens := v_post.published_at + make_interval(hours => v_reading.age_hours);
  if v_captured < v_opens
     or v_captured < v_reading.claimed_at - interval '1 minute'
     or v_captured > v_now + interval '1 minute'
     or v_captured > v_opens + interval '2 hours'
     or v_now > v_opens + interval '2 hours 5 minutes' then
    raise exception 'this reading was not taken in its own window' using errcode = '22023';
  end if;

  update crm_private.reel_insight_readings r
    set captured_at = v_captured, recorded_at = v_now,
        graph_version = p_graph_version, bundle = p_bundle
  where r.media_id = v_reading.media_id and r.age_hours = v_reading.age_hours;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read back, one artist at a time
-- ---------------------------------------------------------------------------

-- `audience` is derived on read, so a graduation recorded later reclassifies
-- the readings taken after it: 'non_followers' for a trial before graduation,
-- 'mixed_after_graduation' for lifetime totals that include followers.
-- Only Reels of the artist's current, enabled account are listed: the newest 300, which
-- keeps three rows per Reel under the API's 1000-row limit.
create function public.service_list_reel_insights(p_artist_id uuid)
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
    where o.artist_id = p_artist_id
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

do $$
declare
  v_function regprocedure;
begin
  foreach v_function in array array[
    'public.service_register_reel_post(uuid, text, timestamptz, text, text, text)',
    'public.service_record_reel_graduation(uuid, text, timestamptz)',
    'public.service_delete_reel_post(uuid, text)',
    'public.service_claim_reel_insights(integer)',
    'public.service_record_reel_insights(uuid, text, jsonb)',
    'public.service_list_reel_insights(uuid)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_function);
    execute format('grant execute on function %s to service_role', v_function);
  end loop;
end;
$$;

commit;
