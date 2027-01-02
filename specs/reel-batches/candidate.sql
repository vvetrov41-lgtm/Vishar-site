-- DRAFT. Not a migration: no version is reserved and no release manifest names
-- it. See README.md.
--
-- Packages of finished Video Studio Reels: one operator review, a limited
-- schedule, and a publication record that never repeats an unknown result.
-- Additive only. The existing Reel registry, its functions and its 24/72/168h
-- readings are called, never altered. No token, URL or client data is stored.

begin;

-- Private and without policies: only the Worker reads or writes it, through
-- short-lived signed URLs.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('reel-packages', 'reel-packages', false, 100 * 1024 * 1024, array['video/mp4'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create table crm_private.reel_batches (
  id                uuid primary key default gen_random_uuid(),
  artist_id         uuid not null references public.artists(id) on delete cascade,
  -- The account the package was prepared for. A reconnect to another account
  -- can never publish it.
  integration_key   text not null,
  instagram_user_id text not null check (instagram_user_id ~ '^[0-9]{5,40}$'),
  package_id        text not null check (package_id ~ '^[0-9a-f]{64}$'),
  -- Changes with every edit, so an approval covers exactly what was on screen.
  revision          integer not null default 1,
  created_at        timestamptz not null default now()
);

create table crm_private.reel_batch_items (
  id              uuid primary key default gen_random_uuid(),
  batch_id        uuid not null references crm_private.reel_batches(id) on delete cascade,
  artist_id       uuid not null references public.artists(id) on delete cascade,
  position        integer not null check (position between 1 and 5),
  variant_id      text not null check (variant_id ~ '^[0-9a-f]{64}$'),
  render_sha256   text not null check (render_sha256 ~ '^[0-9a-f]{64}$'),
  bytes           bigint not null check (bytes between 1 and 104857600),
  duration_ms     integer not null check (duration_ms between 3000 and 900000),
  style           text not null check (style ~ '^[a-z][a-z0-9_]{1,39}$'),
  tempo_bpm       numeric(6,2) check (tempo_bpm > 0 and tempo_bpm <= 400),
  caption         text not null check (char_length(caption) <= 2200),
  cover_ms        integer not null default 0 check (cover_ms >= 0),
  -- null: not chosen. {"source":"none"}: deliberately silent.
  -- {"source":"manual",...}: a note for a person, never publishable by API.
  -- {"source":"library","audio_id",...}: metadata the Worker read from Meta.
  audio           jsonb,
  scheduled_at    timestamptz,
  state           text not null default 'draft',
  -- An object may exist from the moment an upload URL is issued.
  has_object      boolean not null default false,
  upload_attempt  uuid,
  upload_attempts uuid[] not null default '{}',
  upload_issued_at timestamptz,
  verified_object_version text,
  approved_connection_anchor text,
  approved_consent_anchor uuid,
  approved_integration_id uuid,
  approved_integration_updated_at timestamptz,
  linkage_source text check (linkage_source in ('provider_publish', 'operator_attested')),
  verified_at     timestamptz,
  approved_by     uuid,
  approved_at     timestamptz,
  container_id    text check (container_id ~ '^[0-9]{5,40}$'),
  publish_started_at timestamptz,
  media_id        text unique check (media_id ~ '^[0-9]{5,40}$'),
  published_at    timestamptz,
  error_code      text check (error_code ~ '^[a-z][a-z0-9_]{2,63}$'),
  claim_token     uuid,
  claimed_at      timestamptz,
  updated_at      timestamptz not null default now(),

  constraint reel_batch_items_position_key unique (batch_id, position),
  constraint reel_batch_items_state_known check (state in (
    'draft',       -- editable
    'scheduled',   -- approved, waiting for its time
    'container',   -- Meta is processing the video; nothing is public
    'publishing',  -- the single publish call may have been sent
    'unknown',     -- its result is not known; it is never sent again
    'confirming',  -- Meta returned a media id; its time is being read
    'published', 'failed', 'missed', 'cancelled')),
  constraint reel_batch_items_cover_inside check (cover_ms < duration_ms),
  constraint reel_batch_items_audio_shape check (audio is null or (
    jsonb_typeof(audio) = 'object'
    and coalesce(audio ->> 'source', '') in ('none', 'manual', 'library')
    and ((audio ->> 'source' = 'library') = (coalesce(audio ->> 'audio_id', '') ~ '^[0-9]{5,40}$'))
    and pg_column_size(audio) < 2048)),
  constraint reel_batch_items_approved_whole check (state not in ('scheduled', 'container', 'publishing') or
    (approved_by is not null and scheduled_at is not null and verified_at is not null
      and verified_object_version is not null and upload_attempt is not null
      and approved_connection_anchor is not null and approved_consent_anchor is not null
      and approved_integration_id is not null and approved_integration_updated_at is not null
      and audio ->> 'source' in ('none', 'library'))),
  constraint reel_batch_items_published_whole check (state <> 'published' or (media_id is not null and published_at is not null))
);
-- One live copy of a variant per artist; a cancelled package can be imported again.
create unique index reel_batch_items_variant_key on crm_private.reel_batch_items (artist_id, variant_id)
  where state <> 'cancelled';
create index reel_batch_items_work_idx on crm_private.reel_batch_items (scheduled_at)
  where state in ('scheduled', 'container', 'publishing', 'unknown', 'confirming');
alter table crm_private.reel_batches enable row level security;
alter table crm_private.reel_batch_items enable row level security;
revoke all on crm_private.reel_batches, crm_private.reel_batch_items
  from public, anon, authenticated, service_role;

-- A digest can be attested by only one artist. This authenticates the
-- operator, not the authorship of self-declared Video Studio metadata.
create table crm_private.reel_render_owners (
  render_sha256 text primary key check (render_sha256 ~ '^[0-9a-f]{64}$'),
  artist_id uuid not null references public.artists(id) on delete restrict,
  attested_by uuid not null,
  attested_at timestamptz not null default now()
);
create table crm_private.reel_publishing_consents (
  artist_id uuid primary key references public.artists(id) on delete cascade,
  integration_id uuid not null,
  integration_updated_at timestamptz not null,
  connection_anchor text not null check (connection_anchor ~ '^[0-9a-f]{64}$'),
  consent_anchor uuid not null,
  expires_at timestamptz not null
);
alter table crm_private.reel_render_owners enable row level security;
alter table crm_private.reel_publishing_consents enable row level security;
revoke all on crm_private.reel_render_owners, crm_private.reel_publishing_consents
  from public, anon, authenticated, service_role;

create function crm_private.reel_object_path(p_artist uuid, p_batch uuid, p_item uuid, p_attempt uuid)
returns text language sql immutable set search_path = pg_catalog
as $$ select format('artists/%s/%s/%s/%s.mp4', p_artist, p_batch, p_item, p_attempt) $$;
-- Storage metadata is read only. The signed upload is write-once.
create function crm_private.reel_object_version(p_item crm_private.reel_batch_items)
returns text language sql stable set search_path = pg_catalog, crm_private, storage
as $$ select o.version from storage.objects o where o.bucket_id='reel-packages'
  and o.name=crm_private.reel_object_path((p_item).artist_id,(p_item).batch_id,(p_item).id,(p_item).upload_attempt) $$;

-- How late an approved Reel may still go out. After that a person decides again.
create function crm_private.reel_publish_window()
returns interval language sql immutable as $$ select interval '2 hours' $$;
-- Minimum distance between two Reels of one artist.
create function crm_private.reel_publish_gap()
returns interval language sql immutable as $$ select interval '3 hours' $$;

-- One authorization for every operator action: the verified CRM profile, the
-- exact artist and, unless only own records are being closed, the live account.
create function crm_private.reel_batch_scope(p_profile_id uuid, p_artist_id uuid, p_live boolean)
returns table (integration_key text, instagram_user_id text)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare v_auth record;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel batches are backend-only' using errcode = '42501';
  end if;
  select * into strict v_auth from public.service_authorize_instagram_connection(p_profile_id, p_artist_id);
  if p_live and v_auth.is_enabled is distinct from true then
    raise exception 'Instagram connection unavailable' using errcode = '23503';
  end if;
  return query select v_auth.integration_key::text, v_auth.instagram_user_id::text;
end;
$$;

-- Capture the exact DB connection generation before starting OAuth.
create function public.service_reel_consent_binding(p_profile_id uuid,p_artist_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare v_scope record; v_result jsonb;
begin
  select * into strict v_scope from crm_private.reel_batch_scope(p_profile_id,p_artist_id,true);
  select jsonb_build_object('integration_id',g.id,'integration_updated_at',g.updated_at) into strict v_result
  from public.artist_integrations g where g.artist_id=p_artist_id
    and g.integration_type='instagram'::public.artist_integration_type and g.provider='instagram_login'
    and g.integration_key=v_scope.integration_key and g.configuration->>'instagram_user_id'=v_scope.instagram_user_id and g.is_enabled;
  return v_result;
end $$;

-- The Worker records a consent only after the actual separate Meta grant.
-- Its random generation and non-secret digest are never exposed to the browser.
create function public.service_record_reel_consent(p_profile_id uuid, p_artist_id uuid,
  p_connection_anchor text, p_consent_anchor uuid, p_expires_at timestamptz,
  p_integration_id uuid,p_integration_updated_at timestamptz)
returns boolean language plpgsql security definer set search_path = pg_catalog, public, crm_private as $$
declare v_scope record; v_integration public.artist_integrations;
begin
  select * into strict v_scope from crm_private.reel_batch_scope(p_profile_id,p_artist_id,true);
  select * into strict v_integration from public.artist_integrations g where g.artist_id=p_artist_id
    and g.integration_type='instagram'::public.artist_integration_type and g.provider='instagram_login'
    and g.integration_key=v_scope.integration_key and g.configuration->>'instagram_user_id'=v_scope.instagram_user_id
    and g.is_enabled and g.id=p_integration_id and g.updated_at=p_integration_updated_at for share;
  if p_connection_anchor is null or p_connection_anchor !~ '^[0-9a-f]{64}$'
    or p_consent_anchor is null or p_expires_at is null or p_expires_at<=clock_timestamp() then
    raise exception 'invalid consent generation' using errcode='22023';
  end if;
  insert into crm_private.reel_publishing_consents values
    (p_artist_id,v_integration.id,v_integration.updated_at,p_connection_anchor,p_consent_anchor,p_expires_at)
  on conflict(artist_id) do update set integration_id=excluded.integration_id,
    integration_updated_at=excluded.integration_updated_at,connection_anchor=excluded.connection_anchor,
    consent_anchor=excluded.consent_anchor,expires_at=excluded.expires_at;
  return true;
end $$;

-- Locks the batch and refuses an edit made from an outdated screen.
create function crm_private.reel_batch_lock(p_artist_id uuid, p_batch_id uuid, p_revision integer)
returns crm_private.reel_batches
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare v_batch crm_private.reel_batches;
begin
  select * into v_batch from crm_private.reel_batches b
  where b.id = p_batch_id and b.artist_id = p_artist_id for update;
  if not found then raise exception 'this artist has no such package' using errcode = 'P0002'; end if;
  if v_batch.revision is distinct from p_revision then
    raise exception 'the package changed since it was shown' using errcode = '55006';
  end if;
  return v_batch;
end;
$$;

create function public.service_import_reel_batch(
  p_profile_id uuid, p_artist_id uuid, p_package_id text, p_items jsonb
) returns uuid
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_scope record;
  v_batch uuid;
begin
  select * into strict v_scope from crm_private.reel_batch_scope(p_profile_id, p_artist_id, true);
  perform pg_advisory_xact_lock(hashtextextended('reel-schedule:' || p_artist_id::text, 0));
  select b.id into v_batch from crm_private.reel_batches b
  where b.artist_id = p_artist_id and b.package_id = p_package_id
    and exists (select 1 from crm_private.reel_batch_items i where i.batch_id = b.id and i.state <> 'cancelled');
  if found then return v_batch; end if;  -- the same package again
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) <> 5 then
    raise exception 'a package has exactly five videos' using errcode = '22023';
  end if;
  insert into crm_private.reel_render_owners(render_sha256,artist_id,attested_by)
  select distinct i.render_sha256,p_artist_id,p_profile_id from jsonb_to_recordset(p_items) i(render_sha256 text)
  order by i.render_sha256 on conflict(render_sha256) do nothing;
  if exists(select 1 from jsonb_to_recordset(p_items) i(render_sha256 text)
    join crm_private.reel_render_owners o using(render_sha256) where o.artist_id<>p_artist_id) then
    raise exception 'render already attested to another artist' using errcode='23505';
  end if;
  insert into crm_private.reel_batches (artist_id, integration_key, instagram_user_id, package_id)
  values (p_artist_id, v_scope.integration_key, v_scope.instagram_user_id, p_package_id)
  returning id into v_batch;
  insert into crm_private.reel_batch_items
    (batch_id, artist_id, position, variant_id, render_sha256, bytes, duration_ms, style, tempo_bpm, caption, cover_ms)
  select v_batch, p_artist_id, i.position, i.variant_id, i.render_sha256, i.bytes, i.duration_ms,
         i.style, i.tempo_bpm, i.caption, i.cover_ms
  from jsonb_to_recordset(p_items) as i(position integer, variant_id text, render_sha256 text, bytes bigint,
    duration_ms integer, style text, tempo_bpm numeric, caption text, cover_ms integer);
  return v_batch;
end;
$$;

-- Reads one item for an upload, preview or link, and notes what the Worker did.
create function public.service_reel_batch_item(
  p_profile_id uuid, p_artist_id uuid, p_item_id uuid, p_event text default null,
  p_attempt uuid default null, p_object_version text default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare v_item crm_private.reel_batch_items; v_version text; v_attempt uuid;
begin
  perform 1 from crm_private.reel_batch_scope(p_profile_id, p_artist_id, true);
  select * into v_item from crm_private.reel_batch_items i
  where i.id = p_item_id and i.artist_id = p_artist_id for update;
  if not found then raise exception 'this artist has no such video' using errcode = 'P0002'; end if;
  if p_event = 'upload_issued' then
    if v_item.state <> 'draft' or v_item.verified_at is not null
      or cardinality(v_item.upload_attempts) >= 3 then
      raise exception 'this video cannot be uploaded now' using errcode='55000';
    end if;
    v_attempt := gen_random_uuid();
    update crm_private.reel_batch_items i set upload_attempt=v_attempt,
      upload_attempts=array_append(i.upload_attempts,v_attempt),upload_issued_at=clock_timestamp(),
      has_object=true,updated_at=now() where i.id=p_item_id returning * into v_item;
  elsif p_event in ('upload_probe','upload_verified','upload_rejected') then
    if v_item.state <> 'draft' or v_item.verified_at is not null or p_attempt is null
      or v_item.upload_attempt is distinct from p_attempt then
      raise exception 'this upload attempt is no longer current' using errcode='55000';
    end if;
    v_version:=crm_private.reel_object_version(v_item);
    if v_version is null or (p_event <> 'upload_probe' and v_version is distinct from p_object_version) then
      raise exception 'this storage object is not current' using errcode='55000';
    end if;
    if p_event='upload_verified' then
      update crm_private.reel_batch_items i set verified_at=now(),verified_object_version=v_version,
        updated_at=now() where i.id=p_item_id returning * into v_item;
    elsif p_event='upload_rejected' then
      -- Do not delete here: the signed token may still be live. Keep path for
      -- terminal cleanup, but make this attempt permanently ineligible.
      update crm_private.reel_batch_items i set upload_attempt=null,updated_at=now()
        where i.id=p_item_id returning * into v_item;
    end if;
  elsif p_event is not null then
    raise exception 'invalid upload event' using errcode='22023';
  elsif v_item.verified_at is not null and crm_private.reel_object_version(v_item) is distinct from v_item.verified_object_version then
    raise exception 'this storage object is not current' using errcode='55000';
  end if;
  return to_jsonb(v_item) || jsonb_build_object('path',case when v_item.upload_attempt is not null then
    crm_private.reel_object_path(v_item.artist_id,v_item.batch_id,v_item.id,v_item.upload_attempt) end,
    'object_version',v_version);
end;
$$;

create function public.service_save_reel_batch(
  p_profile_id uuid, p_artist_id uuid, p_batch_id uuid, p_revision integer, p_items jsonb
) returns integer
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_batch crm_private.reel_batches;
  v_count integer;
begin
  perform 1 from crm_private.reel_batch_scope(p_profile_id, p_artist_id, true);
  v_batch := crm_private.reel_batch_lock(p_artist_id, p_batch_id, p_revision);
  update crm_private.reel_batch_items i set
    caption = e.caption, cover_ms = e.cover_ms, audio = e.audio, scheduled_at = e.scheduled_at, updated_at = now()
  from jsonb_to_recordset(p_items) as e(id uuid, caption text, cover_ms integer, audio jsonb, scheduled_at timestamptz)
  where i.id = e.id and i.batch_id = p_batch_id and i.state = 'draft';
  get diagnostics v_count = row_count;
  if v_count = 0 or v_count <> jsonb_array_length(p_items) then
    raise exception 'only draft videos of this package can be edited' using errcode = '55000';
  end if;
  update crm_private.reel_batches b set revision = b.revision + 1 where b.id = p_batch_id
  returning b.revision into v_count;
  return v_count;
end;
$$;

-- One approval for every draft of the package, exactly as shown at p_revision.
create function public.service_approve_reel_batch(
  p_profile_id uuid, p_artist_id uuid, p_batch_id uuid, p_revision integer,
  p_connection_anchor text, p_consent_anchor uuid
) returns integer
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_scope record;
  v_batch crm_private.reel_batches;
  v_count integer; v_consent crm_private.reel_publishing_consents;
begin
  select * into strict v_scope from crm_private.reel_batch_scope(p_profile_id, p_artist_id, true);
  -- Two packages of one artist cannot be approved into the same gap.
  perform pg_advisory_xact_lock(hashtextextended('reel-schedule:' || p_artist_id::text, 0));
  v_batch := crm_private.reel_batch_lock(p_artist_id, p_batch_id, p_revision);
  if v_batch.instagram_user_id <> v_scope.instagram_user_id or v_batch.integration_key <> v_scope.integration_key then
    raise exception 'the package was prepared for another Instagram account' using errcode = '23503';
  end if;
  select c.* into v_consent from crm_private.reel_publishing_consents c
    join public.artist_integrations g on g.id=c.integration_id and g.artist_id=c.artist_id
      and g.updated_at=c.integration_updated_at and g.is_enabled and g.integration_key=v_scope.integration_key
      and g.integration_type='instagram'::public.artist_integration_type and g.provider='instagram_login'
      and g.configuration->>'instagram_user_id'=v_scope.instagram_user_id
    where c.artist_id=p_artist_id and c.connection_anchor=p_connection_anchor and c.consent_anchor=p_consent_anchor
      and c.expires_at>clock_timestamp() for share of c,g;
  if not found then raise exception 'publishing consent changed' using errcode='55000'; end if;
  if exists (select 1 from crm_private.reel_batch_items i where i.batch_id = p_batch_id and i.state = 'draft'
      and (i.verified_at is null or i.verified_object_version is null or crm_private.reel_object_version(i) is distinct from i.verified_object_version or i.scheduled_at is null
           or coalesce(i.audio ->> 'source', '') not in ('none', 'library')
           or i.scheduled_at < clock_timestamp() + interval '10 minutes'
           or i.scheduled_at > clock_timestamp() + interval '30 days')) then
    raise exception 'a video is not uploaded, has no audio decision or its time is outside the schedule' using errcode = '22023';
  end if;
  update crm_private.reel_batch_items i set
    state = 'scheduled', approved_by = p_profile_id, approved_at = now(),
    approved_connection_anchor=v_consent.connection_anchor,approved_consent_anchor=v_consent.consent_anchor,
    approved_integration_id=v_consent.integration_id,approved_integration_updated_at=v_consent.integration_updated_at,error_code = null, updated_at = now()
  where i.batch_id = p_batch_id and i.state = 'draft';
  get diagnostics v_count = row_count;
  if v_count = 0 then raise exception 'nothing to approve' using errcode = '55000'; end if;
  if exists (
    select 1 from crm_private.reel_batch_items a
    join crm_private.reel_batch_items b on b.artist_id = a.artist_id and b.id <> a.id
      and b.state in ('scheduled', 'container', 'publishing', 'unknown', 'confirming', 'published')
      and abs(extract(epoch from coalesce(b.published_at, b.scheduled_at) - a.scheduled_at))
          < extract(epoch from crm_private.reel_publish_gap())
    where a.batch_id = p_batch_id and a.state = 'scheduled') then
    raise exception 'two videos of this artist are closer than three hours' using errcode = '23P01';
  end if;
  update crm_private.reel_batches b set revision = b.revision + 1 where b.id = p_batch_id;
  return v_count;
end;
$$;

-- 'reopen' returns not yet started videos to editing, 'cancel' closes them.
-- A video whose publish call may have been sent is never touched by either.
create function public.service_withdraw_reel_batch(
  p_profile_id uuid, p_artist_id uuid, p_batch_id uuid, p_item_id uuid, p_action text
) returns integer
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare v_count integer;
begin
  -- Possible after a disconnect too.
  perform 1 from crm_private.reel_batch_scope(p_profile_id, p_artist_id, false);
  if p_action is null or p_action not in ('reopen', 'cancel') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  perform 1 from crm_private.reel_batches b where b.id = p_batch_id and b.artist_id = p_artist_id for update;
  if not found then raise exception 'this artist has no such package' using errcode = 'P0002'; end if;
  update crm_private.reel_batch_items i set
    state = case p_action when 'cancel' then 'cancelled' else 'draft' end,
    container_id = null, publish_started_at = null, approved_by = null, approved_at = null,
    approved_connection_anchor=null,approved_consent_anchor=null,approved_integration_id=null,approved_integration_updated_at=null,
    claim_token = null, claimed_at = null, error_code = null, updated_at = now()
  where i.batch_id = p_batch_id and (p_item_id is null or i.id = p_item_id)
    and (i.state in ('scheduled', 'container', 'failed', 'missed') or (p_action = 'cancel' and i.state = 'draft'));
  get diagnostics v_count = row_count;
  if v_count = 0 then raise exception 'nothing can be changed any more' using errcode = '55000'; end if;
  update crm_private.reel_batches b set revision = b.revision + 1 where b.id = p_batch_id;
  return v_count;
end;
$$;

-- A Reel a person published in the app, or an unknown result they resolved.
-- The Worker read the owner and the publication time from Meta.
create function public.service_link_reel_publication(
  p_profile_id uuid, p_artist_id uuid, p_item_id uuid, p_media_id text, p_published_at timestamptz, p_placement text
) returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_scope record;
  v_item crm_private.reel_batch_items;
begin
  select * into strict v_scope from crm_private.reel_batch_scope(p_profile_id, p_artist_id, true);
  select i.* into v_item from crm_private.reel_batch_items i
  join crm_private.reel_batches b on b.id = i.batch_id
    and b.integration_key = v_scope.integration_key and b.instagram_user_id = v_scope.instagram_user_id
  where i.id = p_item_id and i.artist_id = p_artist_id for update of i;
  if not found then raise exception 'this account has no such video' using errcode = 'P0002'; end if;
  if v_item.state = 'published' and v_item.media_id = p_media_id then return false; end if;
  if v_item.state not in ('draft', 'missed', 'failed', 'unknown')
     or (v_item.state = 'unknown' and p_placement is distinct from 'trial') then
    raise exception 'this video cannot be linked now' using errcode = '55000';
  end if;
  perform public.service_register_reel_post(
    p_artist_id, p_media_id, p_published_at, p_placement, v_item.variant_id, v_item.render_sha256);
  update crm_private.reel_batch_items i set
    state = 'published', linkage_source='operator_attested', media_id = p_media_id, published_at = p_published_at, error_code = null,
    claim_token = null, claimed_at = null, updated_at = now()
  where i.id = p_item_id;
  update crm_private.reel_batches b set revision = b.revision + 1 where b.id = v_item.batch_id;
  return true;
end;
$$;

create function public.service_list_reel_batches(p_profile_id uuid, p_artist_id uuid)
returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  perform 1 from crm_private.reel_batch_scope(p_profile_id, p_artist_id, false);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', b.id, 'package_id', b.package_id, 'revision', b.revision, 'created_at', b.created_at,
      'items', (select jsonb_agg(jsonb_build_object(
          'id', i.id, 'position', i.position, 'variant_id', i.variant_id, 'render_sha256', i.render_sha256,
          'duration_ms', i.duration_ms, 'style', i.style, 'tempo_bpm', i.tempo_bpm, 'caption', i.caption,
          'cover_ms', i.cover_ms, 'audio', i.audio, 'scheduled_at', i.scheduled_at, 'state', i.state,
          'uploaded', i.verified_at is not null, 'has_file', i.has_object, 'media_id', i.media_id,
          'published_at', i.published_at, 'error_code', i.error_code, 'linkage_source',i.linkage_source,
          'placement', p.placement, 'graduated_at', p.graduated_at) order by i.position)
        from crm_private.reel_batch_items i
        left join crm_private.reel_insight_posts p
          on p.media_id = i.media_id and p.artist_id = i.artist_id and p.source_kind = 'variant'
        where i.batch_id = b.id)) order by b.created_at desc)
    from (select * from crm_private.reel_batches o where o.artist_id = p_artist_id
          order by o.created_at desc limit 12) b), '[]'::jsonb);
end;
$$;

-- Work for one scheduler tick. Leases for four minutes, like the readings.
-- Also closes what is too late, turns an interrupted publish call into an
-- unknown result, and hands out stored files that are no longer needed.
-- Without p_publish only that closing and cleaning is done.
create function public.service_claim_reel_publications(p_limit integer, p_publish boolean)
returns table (
  claim_token uuid, item_id uuid, artist_id uuid, integration_key text, instagram_user_id text, state text,
  path text, caption text, cover_ms integer, audio jsonb, container_id text, media_id text, publish_started_at timestamptz,
  connection_anchor text, consent_anchor uuid, cleanup_paths text[]
)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
#variable_conflict use_column
declare v_now timestamptz := clock_timestamp();
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel batches are backend-only' using errcode = '42501';
  end if;
  if p_publish is null or p_limit is null or p_limit not between 1 and 10 then
    raise exception 'invalid claim' using errcode = '22023';
  end if;
  update crm_private.reel_batch_items i set state = 'unknown', error_code = 'publish_result_unknown', updated_at = v_now
  where i.state = 'publishing' and i.claimed_at < v_now - interval '4 minutes';
  update crm_private.reel_batch_items i set state = 'missed', error_code = 'publish_window_missed', updated_at = v_now
  where i.state in ('scheduled', 'container') and i.scheduled_at < v_now - crm_private.reel_publish_window()
    and (i.claimed_at is null or i.claimed_at < v_now - interval '4 minutes');
  update crm_private.reel_batch_items i set state = 'cancelled', updated_at = v_now
  where i.state in ('draft', 'missed', 'failed') and i.updated_at < v_now - interval '30 days';
  delete from crm_private.reel_batches b
  where b.created_at < v_now - crm_private.reel_insight_retention() - interval '30 days'
    and not exists (select 1 from crm_private.reel_batch_items i where i.batch_id = b.id
      and (i.has_object or i.state not in ('published', 'cancelled', 'unknown')));

  return query
  with due as (
    select i.id
    from crm_private.reel_batch_items i
    join crm_private.reel_batches b on b.id = i.batch_id
    left join public.artists a on a.id = i.artist_id and a.is_active
    left join public.artist_integrations g on g.artist_id = i.artist_id
      and g.integration_type = 'instagram'::public.artist_integration_type and g.provider = 'instagram_login'
      and g.integration_key = b.integration_key and g.is_enabled
      and g.configuration ->> 'instagram_user_id' = b.instagram_user_id
      and g.id=i.approved_integration_id and g.updated_at=i.approved_integration_updated_at
    left join crm_private.reel_publishing_consents c on c.artist_id=i.artist_id
      and c.integration_id=g.id and c.integration_updated_at=g.updated_at
      and c.connection_anchor=i.approved_connection_anchor and c.consent_anchor=i.approved_consent_anchor
      and c.expires_at>v_now
    where (i.claimed_at is null or i.claimed_at < v_now - interval '4 minutes')
      and (
        (i.has_object and i.state in ('published', 'cancelled') and i.upload_issued_at < v_now - interval '3 hours')
        or (p_publish and a.id is not null and g.artist_id is not null and c.artist_id is not null and (
          (i.state in ('scheduled', 'container') and i.scheduled_at <= v_now
            and i.verified_object_version is not null and crm_private.reel_object_version(i)=i.verified_object_version)
          or i.state = 'confirming'
          or (i.state = 'unknown' and i.publish_started_at > v_now - interval '26 hours')))
      )
    order by (i.state in ('published', 'cancelled')), i.scheduled_at nulls last, i.id
    limit p_limit
    for update of i skip locked
  ), leased as (
    update crm_private.reel_batch_items i
      set claim_token = gen_random_uuid(), claimed_at = v_now
    from due where i.id = due.id
    returning i.*
  )
  select l.claim_token, l.id, l.artist_id, b.integration_key, b.instagram_user_id, l.state,
         case when l.upload_attempt is not null then crm_private.reel_object_path(l.artist_id,l.batch_id,l.id,l.upload_attempt) end,
         l.caption, l.cover_ms, l.audio, l.container_id, l.media_id, l.publish_started_at,
         l.approved_connection_anchor,l.approved_consent_anchor,
         array(select crm_private.reel_object_path(l.artist_id,l.batch_id,l.id,x) from unnest(l.upload_attempts) x)
  from leased l join crm_private.reel_batches b on b.id = l.batch_id;
end;
$$;

-- The only way a publication moves forward. 'begin' succeeds once per approval
-- and must be stored before the publish call is sent.
create function public.service_record_reel_publication(p_claim_token uuid, p_event text, p_value text default null,
  p_connection_anchor text default null,p_consent_anchor uuid default null)
returns boolean
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_item crm_private.reel_batch_items;
  v_batch crm_private.reel_batches;
  v_now timestamptz;
  v_live boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'Reel batches are backend-only' using errcode = '42501';
  end if;
  select * into v_item from crm_private.reel_batch_items i where i.claim_token = p_claim_token for update;
  v_now := clock_timestamp();
  if not found then raise exception 'this lease is gone' using errcode = '55000'; end if;
  select * into strict v_batch from crm_private.reel_batches b where b.id = v_item.batch_id;
  -- A known media id is kept even from a late answer; nothing else is.
  if v_item.claimed_at < v_now - interval '4 minutes'
     and not (p_event = 'media' and v_item.state in ('publishing', 'unknown')) then
    raise exception 'this lease has expired' using errcode = '55000';
  end if;

  if p_event = 'wait' then
    update crm_private.reel_batch_items i set claim_token = null, error_code = p_value, updated_at = v_now
    where i.id = v_item.id;  -- claimed_at stays, so the next try is not immediate
  elsif p_event = 'container' and v_item.state = 'scheduled' then
    update crm_private.reel_batch_items i set state = 'container', container_id = p_value, error_code = null,
      claim_token = null, updated_at = v_now where i.id = v_item.id;
  elsif p_event = 'begin' and v_item.state = 'container' then
    v_live := exists (
      select 1 from public.artist_integrations g join public.artists a on a.id = g.artist_id and a.is_active
      join crm_private.reel_publishing_consents c on c.artist_id=g.artist_id and c.integration_id=g.id and c.integration_updated_at=g.updated_at
      where g.artist_id = v_item.artist_id and g.integration_type = 'instagram'::public.artist_integration_type
        and g.provider = 'instagram_login' and g.integration_key = v_batch.integration_key and g.is_enabled
        and g.configuration ->> 'instagram_user_id' = v_batch.instagram_user_id
        and g.id=v_item.approved_integration_id and g.updated_at=v_item.approved_integration_updated_at
        and c.connection_anchor=v_item.approved_connection_anchor and c.consent_anchor=v_item.approved_consent_anchor
        and c.connection_anchor=p_connection_anchor and c.consent_anchor=p_consent_anchor and c.expires_at>v_now
      for share of g,c);
    if not v_live or v_item.verified_object_version is null or crm_private.reel_object_version(v_item) is distinct from v_item.verified_object_version or v_now > v_item.scheduled_at + crm_private.reel_publish_window() then
      raise exception 'this video may no longer be published' using errcode = '55000';
    end if;
    update crm_private.reel_batch_items i set state = 'publishing', publish_started_at = v_now, updated_at = v_now
    where i.id = v_item.id;
  elsif p_event = 'unknown' and v_item.state in ('publishing', 'unknown') then
    update crm_private.reel_batch_items i set state = 'unknown', error_code = 'publish_result_unknown',
      claim_token = null, updated_at = v_now where i.id = v_item.id;
  elsif p_event = 'media' and v_item.state in ('publishing', 'unknown') then
    update crm_private.reel_batch_items i set state = 'confirming', media_id = p_value, error_code = null,
      claimed_at = v_now, updated_at = v_now where i.id = v_item.id;
  elsif p_event = 'confirmed' and v_item.state = 'confirming' then
    perform public.service_register_reel_post(v_item.artist_id, v_item.media_id, p_value::timestamptz, 'trial',
      v_item.variant_id, v_item.render_sha256);
    update crm_private.reel_batch_items i set state = 'published', linkage_source='provider_publish', published_at = p_value::timestamptz,
      error_code = null, claim_token = null, claimed_at = null, updated_at = v_now where i.id = v_item.id;
  elsif p_event = 'failed' and v_item.state in ('scheduled', 'container', 'publishing', 'unknown') then
    update crm_private.reel_batch_items i set state = 'failed', error_code = coalesce(p_value, 'publish_failed'),
      container_id = null, claim_token = null, updated_at = v_now where i.id = v_item.id;
  elsif p_event = 'cleaned' and v_item.state in ('published', 'cancelled') then
    update crm_private.reel_batch_items i set has_object = false, verified_at = null, verified_object_version=null,upload_attempt=null,upload_attempts='{}',claim_token = null,
      updated_at = v_now where i.id = v_item.id;
  else
    raise exception 'this step is not possible now' using errcode = '55000';
  end if;
  return true;
end;
$$;

do $$
declare v_function regprocedure;
begin
  foreach v_function in array array[
    'crm_private.reel_publish_window()', 'crm_private.reel_publish_gap()',
    'crm_private.reel_object_path(uuid,uuid,uuid,uuid)', 'crm_private.reel_object_version(crm_private.reel_batch_items)',
    'crm_private.reel_batch_scope(uuid, uuid, boolean)', 'crm_private.reel_batch_lock(uuid, uuid, integer)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_function);
  end loop;
  foreach v_function in array array[
    'public.service_import_reel_batch(uuid, uuid, text, jsonb)',
    'public.service_reel_batch_item(uuid, uuid, uuid, text, uuid, text)',
    'public.service_save_reel_batch(uuid, uuid, uuid, integer, jsonb)',
    'public.service_approve_reel_batch(uuid, uuid, uuid, integer, text, uuid)',
    'public.service_record_reel_consent(uuid,uuid,text,uuid,timestamptz,uuid,timestamptz)',
    'public.service_reel_consent_binding(uuid,uuid)',
    'public.service_withdraw_reel_batch(uuid, uuid, uuid, uuid, text)',
    'public.service_link_reel_publication(uuid, uuid, uuid, text, timestamptz, text)',
    'public.service_list_reel_batches(uuid, uuid)',
    'public.service_claim_reel_publications(integer, boolean)',
    'public.service_record_reel_publication(uuid, text, text, text, uuid)'
  ]::regprocedure[] loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', v_function);
    execute format('grant execute on function %s to service_role', v_function);
  end loop;
end;
$$;

commit;
