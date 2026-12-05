-- Client photos and voice transcripts in Messages (specs/messages-media).
--
-- Images from WhatsApp and Instagram are copied once by the service backend
-- into a private bucket. A message row names its own object path, and that
-- row is the only thing that makes the object readable: a forged path has no
-- row and fails. Voice notes are transcribed and never stored.
--
-- Provider media ids and expiring CDN URLs live only in a private, leased
-- queue, are wiped when a job ends and expire after 7 days. The existing
-- WhatsApp inbound voice queue (whatsapp_audio_transcription_jobs) is left
-- unchanged; this queue covers images and the remaining voice notes.
--
-- Forward-only.

-- ---------------------------------------------------------------------------
-- Message media path
-- ---------------------------------------------------------------------------
alter table public.communication_messages
  add column media_path text;

alter table public.communication_messages
  add constraint communication_messages_media_path_shape check (
    (media_path is null and media_state <> 'stored')
    or (
      media_state = 'stored'
      and coalesce(media_path ~ ('^artists/' || artist_id::text || '/messages/' || id::text || '\.(jpg|png|webp)$'), false)
    )
  );

create index communication_messages_media_path_idx
  on public.communication_messages (media_path)
  where media_path is not null;

comment on column public.communication_messages.media_path is
  'Private communication-media object for a stored image: artists/<artist_id>/messages/<id>.<jpg|png|webp>. Set only by the service backend with media_state = stored.';
comment on column public.communication_messages.media_state is
  'Image copy lifecycle: not_ingested (never queued), pending (queued), stored (media_path set), unavailable (expired, refused or invalid). Voice notes stay not_ingested; their transcript is the body.';

-- ---------------------------------------------------------------------------
-- Private bucket and read policy
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'communication-media',
  'communication-media',
  false,
  8 * 1024 * 1024,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- True only for an object that a stored message row names exactly and that
-- the caller may see under the message table's own artist rule.
create or replace function crm_private.communication_media_object_readable(p_name text)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select exists (
    select 1
    from public.communication_messages m
    where m.media_path = p_name
      and m.media_state = 'stored'
      and (crm_private.is_service_backend() or public.can_access_artist(m.artist_id))
  );
$$;

revoke all on function crm_private.communication_media_object_readable(text) from public, anon;
grant execute on function crm_private.communication_media_object_readable(text) to authenticated, service_role;

-- Reads only. Objects are written by the service backend; no browser role can
-- insert, update or delete in this bucket.
create policy communication_media_read on storage.objects
  for select to authenticated, service_role
  using (
    bucket_id = 'communication-media'
    and crm_private.communication_media_object_readable(name)
  );

-- ---------------------------------------------------------------------------
-- Private job queue
-- ---------------------------------------------------------------------------
create table crm_private.communication_media_jobs (
  id uuid primary key default gen_random_uuid(),
  communication_message_id uuid not null unique
    references public.communication_messages(id) on delete cascade,
  artist_id uuid not null,
  channel text not null check (channel in ('whatsapp', 'instagram')),
  integration_key text not null check (integration_key ~ '^[a-z][a-z0-9_-]{2,79}$'),
  kind text not null check (kind in ('image', 'audio')),
  media_id text check (media_id is null or media_id ~ '^[0-9]{5,32}$'),
  media_url text check (media_url is null or (
    length(media_url) <= 2048
    and media_url ~ '^https://(lookaside\.fbsbx\.com|([a-z0-9-]+\.)+fbcdn\.net|([a-z0-9-]+\.)+cdninstagram\.com)(/[^[:space:]]*)?$'
  )),
  state text not null default 'pending'
    check (state in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  next_attempt_at timestamptz not null default now(),
  lease_owner text,
  lease_expires_at timestamptz,
  error_code text check (error_code is null or error_code ~ '^[a-z][a-z0-9_]{2,63}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  constraint communication_media_lease_shape check (
    (state = 'processing' and lease_owner is not null and lease_expires_at is not null)
    or (state <> 'processing' and lease_owner is null and lease_expires_at is null)
  ),
  -- An open job has exactly the source its channel uses; a finished job keeps
  -- neither.
  constraint communication_media_source_shape check (
    (state in ('done', 'failed') and media_id is null and media_url is null)
    or (channel = 'whatsapp' and media_id is not null and media_url is null)
    or (channel = 'instagram' and media_url is not null and media_id is null)
  )
);

create index communication_media_jobs_open_idx
  on crm_private.communication_media_jobs (next_attempt_at, created_at)
  where state in ('pending', 'processing');

alter table crm_private.communication_media_jobs enable row level security;
revoke all on crm_private.communication_media_jobs from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Service RPCs
-- ---------------------------------------------------------------------------
create or replace function public.service_queue_communication_media(
  p_artist_id uuid,
  p_channel text,
  p_integration_key text,
  p_provider_message_id text,
  p_kind text,
  p_media_id text default null,
  p_media_url text default null,
  p_caption text default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_message public.communication_messages%rowtype;
  v_media_id text := nullif(btrim(coalesce(p_media_id, '')), '');
  v_media_url text := nullif(btrim(coalesce(p_media_url, '')), '');
  v_caption text := nullif(btrim(coalesce(p_caption, '')), '');
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_channel, '') not in ('whatsapp', 'instagram')
     or coalesce(p_kind, '') not in ('image', 'audio')
     or coalesce(p_integration_key, '') !~ '^[a-z][a-z0-9_-]{2,79}$'
     or coalesce(p_provider_message_id, '') !~ '^[A-Za-z0-9_=./:+-]{8,255}$' then
    raise exception 'invalid media route' using errcode = '22023';
  end if;
  if (p_channel = 'whatsapp' and (v_media_id is null or v_media_url is not null))
     or (p_channel = 'instagram' and (v_media_url is null or v_media_id is not null)) then
    raise exception 'media source does not match channel' using errcode = '22023';
  end if;
  -- A photo caption is the sender's own text; the intake RPCs keep non-text
  -- messages bodiless, so the caption arrives here with the media source.
  if v_caption is not null and (p_kind <> 'image' or char_length(v_caption) > 4096) then
    raise exception 'invalid caption' using errcode = '22023';
  end if;

  select m.* into v_message
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id
  where m.artist_id = p_artist_id
    and c.artist_id = p_artist_id
    and c.integration_key = p_integration_key
    and c.channel::text = p_channel
    and m.channel::text = p_channel
    and m.message_type = p_kind
    and m.provider_message_id = p_provider_message_id
  order by m.created_at desc
  limit 1;
  if not found then
    raise exception 'media message not recorded for artist' using errcode = '22023';
  end if;

  -- WhatsApp inbound voice notes already have their own transcription queue.
  if p_channel = 'whatsapp' and p_kind = 'audio' and v_message.direction::text = 'inbound' then
    return jsonb_build_object('queued', false, 'reason', 'whatsapp_inbound_audio_queue');
  end if;

  insert into crm_private.communication_media_jobs
    (communication_message_id, artist_id, channel, integration_key, kind, media_id, media_url)
  values (v_message.id, p_artist_id, p_channel, p_integration_key, p_kind, v_media_id, v_media_url)
  on conflict (communication_message_id) do nothing;

  if not exists (
    select 1 from crm_private.communication_media_jobs j
    where j.communication_message_id = v_message.id
      and j.artist_id = p_artist_id
      and j.channel = p_channel
      and j.kind = p_kind
  ) then
    raise exception 'conflicting media job for message' using errcode = '23514';
  end if;

  if p_kind = 'image' then
    update public.communication_messages
    set media_state = 'pending', updated_at = now()
    where id = v_message.id and media_state = 'not_ingested';
    if v_caption is not null then
      update public.communication_messages
      set body = v_caption, updated_at = now()
      where id = v_message.id and (body is null or body = '');
    end if;
  end if;

  return jsonb_build_object('queued', true);
end;
$function$;

create or replace function public.service_claim_communication_media(
  p_worker_id text,
  p_limit integer default 3,
  p_lease_seconds integer default 180
)
returns table (
  job_id uuid,
  message_id uuid,
  artist_id uuid,
  channel text,
  integration_key text,
  kind text,
  media_id text,
  media_url text
)
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$'
     or p_limit not between 1 and 5 or p_lease_seconds not between 60 and 600 then
    raise exception 'invalid lease' using errcode = '22023';
  end if;

  -- Provider media ids and CDN URLs expire. Never keep them past 7 days.
  with expired as (
    update crm_private.communication_media_jobs j
    set state = 'failed', error_code = 'media_expired', media_id = null, media_url = null,
        lease_owner = null, lease_expires_at = null, finished_at = now(), updated_at = now()
    where j.state in ('pending', 'processing') and j.created_at < now() - interval '7 days'
    returning j.communication_message_id, j.kind
  )
  update public.communication_messages m
  set media_state = 'unavailable', updated_at = now()
  from expired e
  where m.id = e.communication_message_id and e.kind = 'image' and m.media_state = 'pending';

  with exhausted as (
    update crm_private.communication_media_jobs j
    set state = 'failed', error_code = 'attempts_exhausted', media_id = null, media_url = null,
        lease_owner = null, lease_expires_at = null, finished_at = now(), updated_at = now()
    where j.state = 'processing' and j.attempts >= 5 and j.lease_expires_at < now()
    returning j.communication_message_id, j.kind
  )
  update public.communication_messages m
  set media_state = 'unavailable', updated_at = now()
  from exhausted e
  where m.id = e.communication_message_id and e.kind = 'image' and m.media_state = 'pending';

  return query
  with candidate as (
    select j.id from crm_private.communication_media_jobs j
    where (j.state = 'pending' and j.next_attempt_at <= now())
       or (j.state = 'processing' and j.lease_expires_at < now() and j.attempts < 5)
    order by j.created_at, j.id
    limit p_limit for update skip locked
  )
  update crm_private.communication_media_jobs j
  set state = 'processing', attempts = j.attempts + 1,
      lease_owner = p_worker_id,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  from candidate c where j.id = c.id
  returning j.id, j.communication_message_id, j.artist_id, j.channel, j.integration_key,
            j.kind, j.media_id, j.media_url;
end;
$function$;

create or replace function public.service_complete_communication_media(
  p_job_id uuid,
  p_worker_id text,
  p_media_path text default null,
  p_transcript text default null,
  p_error_code text default null,
  p_retry boolean default true
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_job crm_private.communication_media_jobs%rowtype;
  v_text text := btrim(coalesce(p_transcript, ''));
  v_final boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  select * into v_job from crm_private.communication_media_jobs
  where id = p_job_id for update;
  if not found or v_job.state <> 'processing' or v_job.lease_owner <> p_worker_id
     or v_job.lease_expires_at <= now() then
    raise exception 'lease no longer owned' using errcode = '23514';
  end if;
  if (p_media_path is not null)::int + (p_transcript is not null)::int + (p_error_code is not null)::int <> 1 then
    raise exception 'exactly one outcome' using errcode = '22023';
  end if;

  if p_media_path is not null then
    if v_job.kind <> 'image' or p_media_path !~ (
      '^artists/' || v_job.artist_id::text || '/messages/'
      || v_job.communication_message_id::text || '\.(jpg|png|webp)$'
    ) then
      raise exception 'invalid media path' using errcode = '22023';
    end if;
    update public.communication_messages m
    set media_state = 'stored', media_path = p_media_path, updated_at = now()
    where m.id = v_job.communication_message_id and m.artist_id = v_job.artist_id
      and m.message_type = 'image';
    if not found then
      raise exception 'image message changed or missing' using errcode = '23514';
    end if;
  elsif p_transcript is not null then
    if v_job.kind <> 'audio' or length(v_text) < 1 or length(v_text) > 4096 then
      raise exception 'invalid transcript' using errcode = '22023';
    end if;
    update public.communication_messages m
    set body = v_text, updated_at = now()
    where m.id = v_job.communication_message_id and m.artist_id = v_job.artist_id
      and m.message_type = 'audio' and (m.body is null or m.body = '' or m.body = v_text);
    if not found then
      raise exception 'audio message changed or missing' using errcode = '23514';
    end if;
  else
    if p_error_code !~ '^[a-z][a-z0-9_]{2,63}$' then
      raise exception 'invalid error code' using errcode = '22023';
    end if;
    v_final := not coalesce(p_retry, true) or v_job.attempts >= 5;
    update crm_private.communication_media_jobs
    set state = case when v_final then 'failed' else 'pending' end,
        next_attempt_at = now() + make_interval(mins => least(30, attempts * 3)),
        lease_owner = null, lease_expires_at = null, updated_at = now(),
        finished_at = case when v_final then now() else null end,
        error_code = p_error_code,
        media_id = case when v_final then null else media_id end,
        media_url = case when v_final then null else media_url end
    where id = p_job_id;
    if v_final and v_job.kind = 'image' then
      update public.communication_messages
      set media_state = 'unavailable', updated_at = now()
      where id = v_job.communication_message_id and media_state = 'pending';
    end if;
    return jsonb_build_object('completed', false, 'final', v_final);
  end if;

  update crm_private.communication_media_jobs
  set state = 'done', lease_owner = null, lease_expires_at = null, finished_at = now(),
      updated_at = now(), error_code = null, media_id = null, media_url = null
  where id = p_job_id;
  return jsonb_build_object('completed', true);
end;
$function$;

revoke all on function public.service_queue_communication_media(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.service_claim_communication_media(text, integer, integer)
  from public, anon, authenticated;
revoke all on function public.service_complete_communication_media(uuid, text, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.service_queue_communication_media(uuid, text, text, text, text, text, text, text) to service_role;
grant execute on function public.service_claim_communication_media(text, integer, integer) to service_role;
grant execute on function public.service_complete_communication_media(uuid, text, text, text, text, boolean) to service_role;
