-- Preserve original, artist-bound audio in the existing private communication-media bucket.
-- No policy/grant widening. Legacy WhatsApp jobs remain in their original queue.
alter table public.communication_messages drop constraint communication_messages_media_path_shape;
alter table public.communication_messages add constraint communication_messages_media_path_shape check (
  (media_path is null and media_state <> 'stored')
  or (media_state='stored' and coalesce(
    (message_type='image' and media_path ~ ('^artists/' || artist_id::text || '/messages/' || id::text || '\.(jpg|png|webp)$'))
    or (message_type='audio' and media_path ~ ('^artists/' || artist_id::text || '/messages/' || id::text || '\.(ogg|m4a|mp3|aac|amr|wav)$')),false))
);
update storage.buckets
set allowed_mime_types = array['image/jpeg','image/png','image/webp','audio/ogg','audio/mp4','audio/mpeg','audio/aac','audio/amr','audio/wav']
where id='communication-media' and public=false;
comment on column public.communication_messages.media_path is
  'Artist-scoped original image or voice message object; service-only staging, existing private Storage RLS.';
comment on column public.communication_messages.media_state is
  'Original-media lifecycle; audio may be stored independently of its transcription in body.';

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
  limit 1 for update of m;
  if not found then
    raise exception 'media message not recorded for artist' using errcode = '22023';
  end if;

  -- Existing legacy jobs remain owned by their original queue; a webhook
  -- replay must never schedule a second transcription for that message.
  if p_channel='whatsapp' and p_kind='audio' and v_message.direction::text='inbound'
     and exists(select 1 from crm_private.whatsapp_audio_transcription_jobs w where w.communication_message_id=v_message.id) then
    if not exists(select 1 from crm_private.whatsapp_audio_transcription_jobs w
       where w.communication_message_id=v_message.id and w.artist_id=p_artist_id
         and w.integration_key=p_integration_key and (w.media_id=v_media_id or w.state in ('done','failed')))
    then raise exception 'conflicting legacy media job for message' using errcode='23514'; end if;
    return jsonb_build_object('queued',true,'reason','legacy_whatsapp_audio_queue');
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

  if p_kind in ('image','audio') then
    update public.communication_messages
    set media_state = 'pending', updated_at = now()
    where id = v_message.id and media_state = 'not_ingested';
    if p_kind='image' and v_caption is not null then
      update public.communication_messages
      set body = v_caption, updated_at = now()
      where id = v_message.id and (body is null or body = '');
    end if;
  end if;

  return jsonb_build_object('queued', true);
end;
$function$;

create or replace function public.service_queue_whatsapp_audio_transcription(
  p_artist_id uuid,
  p_integration_key text,
  p_provider_message_id text,
  p_media_id text
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare v_message_id uuid;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode='42501';
  end if;
  if coalesce(p_media_id,'') !~ '^[0-9]{5,32}$'
     or coalesce(p_provider_message_id,'') !~ '^[A-Za-z0-9_=./-]{8,255}$'
     or coalesce(p_integration_key,'') !~ '^[a-z][a-z0-9_-]{2,79}$' then
    raise exception 'invalid audio route' using errcode='22023';
  end if;

  select m.id into v_message_id
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id
  where m.artist_id = p_artist_id
    and c.artist_id = p_artist_id
    and c.integration_key = p_integration_key
    and c.channel::text = 'whatsapp'
    and m.channel::text = 'whatsapp'
    and m.direction::text = 'inbound'
    and m.message_type = 'audio'
    and m.provider_message_id = p_provider_message_id
  order by m.created_at desc
  limit 1 for update of m;

  if v_message_id is null then
    raise exception 'audio message not recorded for artist' using errcode='22023';
  end if;

  -- An in-flight old webhook may arrive after the shared queue wins the
  -- exact same message lock. Do not create a second legacy job.
  if exists(select 1 from crm_private.communication_media_jobs j where j.communication_message_id=v_message_id) then
    if not exists(select 1 from crm_private.communication_media_jobs j
      where j.communication_message_id=v_message_id and j.artist_id=p_artist_id and j.integration_key=p_integration_key
        and j.channel='whatsapp' and j.kind='audio' and (j.media_id=p_media_id or j.state in ('done','failed')))
    then raise exception 'conflicting shared media job for message' using errcode='23514'; end if;
    return jsonb_build_object('queued',true,'reason','shared_audio_queue');
  end if;
  insert into crm_private.whatsapp_audio_transcription_jobs
    (communication_message_id,artist_id,integration_key,media_id)
  values (v_message_id,p_artist_id,p_integration_key,p_media_id)
  on conflict (communication_message_id) do nothing;

  if not exists (
    select 1 from crm_private.whatsapp_audio_transcription_jobs
    where communication_message_id=v_message_id
      and artist_id=p_artist_id and integration_key=p_integration_key
      and media_id=p_media_id
  ) then
    raise exception 'conflicting media id for message' using errcode='23514';
  end if;
  return jsonb_build_object('queued',true);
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
  where m.id = e.communication_message_id and e.kind in ('image','audio') and m.media_state = 'pending';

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
  where m.id = e.communication_message_id and e.kind in ('image','audio') and m.media_state = 'pending';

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
  if not found or v_job.state <> 'processing' or v_job.lease_owner is distinct from p_worker_id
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
    if v_final and v_job.kind in ('image','audio') then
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


-- Durable storage checkpoint before inference. The only writable object is
-- the exact leased message path, and the object must already exist. Retry
-- reads this checkpoint, not a second upstream download. No user role grants.
create or replace function public.service_stage_communication_audio(
  p_job_id uuid, p_worker_id text, p_media_path text default null
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare
  v_job crm_private.communication_media_jobs%rowtype;
  v_message public.communication_messages%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select * into v_job from crm_private.communication_media_jobs where id=p_job_id for update;
  if not found or v_job.kind <> 'audio' or v_job.state <> 'processing'
     or v_job.lease_owner is distinct from p_worker_id or v_job.lease_expires_at<=now() then
    raise exception 'audio lease no longer owned' using errcode='23514';
  end if;
  select * into v_message from public.communication_messages
  where id=v_job.communication_message_id and artist_id=v_job.artist_id
    and channel::text=v_job.channel and message_type='audio' for update;
  if not found then raise exception 'audio message changed or missing' using errcode='23514'; end if;
  if p_media_path is not null then
    if p_media_path !~ ('^artists/'||v_job.artist_id::text||'/messages/'||v_job.communication_message_id::text||'\.(ogg|m4a|mp3|aac|amr|wav)$')
       or (v_message.media_path is not null and v_message.media_path<>p_media_path)
       or not exists (select 1 from storage.objects where bucket_id='communication-media' and name=p_media_path)
    then raise exception 'invalid audio object path' using errcode='22023'; end if;
    update public.communication_messages set media_state='stored',media_path=p_media_path,updated_at=now()
    where id=v_message.id and artist_id=v_job.artist_id returning * into v_message;
  end if;
  return jsonb_build_object('media_path',v_message.media_path,'transcript',nullif(btrim(v_message.body),''));
end;
$$;
revoke all on function public.service_stage_communication_audio(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.service_stage_communication_audio(uuid,text,text) to service_role;

-- Recover expired or rejected Instagram voice sources through the existing
-- Instagram token custodian. One bounded attempt at a time, no provider
-- credential or CDN URL leaves the private queue. Older rows without immutable
-- account evidence are intentionally not assigned to a potentially new account.
alter table crm_private.communication_media_jobs
  add column recovery_attempts integer not null default 0 check (recovery_attempts between 0 and 3),
  add column recovery_token uuid,
  add column recovery_after timestamptz;

create or replace function public.service_claim_instagram_voice_recovery()
returns table(job_id uuid,recovery_token uuid,artist_id uuid,integration_key text,
  provider_message_id text,instagram_user_id text,external_contact_id text,account_fingerprint text)
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_job uuid; v_candidate record;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select m.id, m.artist_id, e.integration_key, m.provider_message_id,
         i.configuration->>'instagram_user_id' as account_id, c.external_contact_id,e.account_fingerprint
    into v_candidate
  from public.communication_messages m
  join crm_private.communication_account_evidence e on e.message_id=m.id and e.artist_id=m.artist_id
    and e.conversation_id=m.conversation_id and e.channel='instagram'
    and e.provider_message_id=m.provider_message_id
  join public.communication_conversations c on c.id=m.conversation_id and c.artist_id=m.artist_id
    and c.channel::text='instagram' and c.integration_key=e.integration_key
  join public.artist_integrations i on i.artist_id=m.artist_id and i.integration_key=e.integration_key
    and i.provider='instagram_login' and i.is_enabled and i.integration_type::text='instagram'
  left join crm_private.communication_media_jobs j on j.communication_message_id=m.id
  where m.channel::text='instagram' and m.direction::text='inbound' and m.message_type='audio'
    and m.media_path is null and m.created_at>=now()-interval '7 days'
    and coalesce(i.configuration->>'instagram_user_id','') ~ '^[0-9]{5,40}$'
    and e.account_fingerprint=encode(extensions.digest('vishar-provider-account:v1:instagram:'||(i.configuration->>'instagram_user_id'),'sha256'),'hex')
    and (j.id is null or (j.state='failed' and j.artist_id=m.artist_id and j.integration_key=e.integration_key
      and j.kind='audio' and j.recovery_attempts<3 and coalesce(j.recovery_after,'-infinity')<=now()
      and j.error_code in ('media_source_invalid','media_source_expired','media_redirect_host_refused',
        'media_redirect_limit','media_download_failed','media_expired','media_recovery_retry')))
    and (select count(*) from public.communication_messages newer where newer.artist_id=m.artist_id
      and newer.conversation_id=m.conversation_id and newer.created_at>m.created_at)<20
  order by m.created_at desc,m.id
  limit 1 for update of m skip locked;
  if not found then return; end if;
  insert into crm_private.communication_media_jobs(communication_message_id,artist_id,channel,integration_key,kind,state,error_code,finished_at)
    values(v_candidate.id,v_candidate.artist_id,'instagram',v_candidate.integration_key,'audio','failed','media_recovery_retry',now())
    on conflict(communication_message_id) do nothing;
  update crm_private.communication_media_jobs j
  set recovery_attempts=j.recovery_attempts+1,recovery_token=gen_random_uuid(),recovery_after=now()+interval '5 minutes'
  where j.communication_message_id=v_candidate.id and j.state='failed' and j.recovery_attempts<3
    and j.artist_id=v_candidate.artist_id and j.integration_key=v_candidate.integration_key
    and j.channel='instagram' and j.kind='audio'
    and coalesce(j.recovery_after,'-infinity')<=now()
  returning j.id into v_job;
  if not found then return; end if;
  return query select j.id,j.recovery_token,v_candidate.artist_id,v_candidate.integration_key,
    v_candidate.provider_message_id,v_candidate.account_id,v_candidate.external_contact_id,v_candidate.account_fingerprint
  from crm_private.communication_media_jobs j where j.id=v_job;
end;
$$;

create or replace function public.service_complete_instagram_voice_recovery(
  p_job_id uuid,p_recovery_token uuid,p_media_url text default null,p_retry boolean default false
) returns jsonb
language plpgsql security definer
set search_path=pg_catalog,public,crm_private
as $$
declare v_job crm_private.communication_media_jobs%rowtype;
begin
  if not crm_private.is_service_backend() then raise exception 'backend only' using errcode='42501'; end if;
  select * into v_job from crm_private.communication_media_jobs where id=p_job_id for update;
  if not found or v_job.channel<>'instagram' or v_job.kind<>'audio' or v_job.state<>'failed'
    or p_recovery_token is null or v_job.recovery_token is distinct from p_recovery_token
    or v_job.recovery_after is null or v_job.recovery_after<=now() then
    raise exception 'recovery lease no longer owned' using errcode='23514';
  end if;
  if not exists(select 1 from public.communication_messages m
    join crm_private.communication_account_evidence e on e.message_id=m.id and e.artist_id=m.artist_id
      and e.conversation_id=m.conversation_id and e.channel='instagram'
      and e.provider_message_id=m.provider_message_id and e.integration_key=v_job.integration_key
    join public.communication_conversations c on c.id=m.conversation_id and c.artist_id=m.artist_id
      and c.integration_key=v_job.integration_key and c.channel::text='instagram'
    join public.artist_integrations i on i.artist_id=m.artist_id and i.integration_key=v_job.integration_key
      and i.provider='instagram_login' and i.is_enabled and i.integration_type::text='instagram'
    where m.id=v_job.communication_message_id and m.artist_id=v_job.artist_id and m.media_path is null
      and m.message_type='audio' and m.direction::text='inbound'
      and e.account_fingerprint=encode(extensions.digest('vishar-provider-account:v1:instagram:'||(i.configuration->>'instagram_user_id'),'sha256'),'hex'))
  then raise exception 'recovery provenance changed' using errcode='23514'; end if;
  if p_media_url is not null then
    update crm_private.communication_media_jobs set state='pending',media_url=p_media_url,media_id=null,
      attempts=0,next_attempt_at=now(),finished_at=null,error_code=null,recovery_token=null,recovery_after=null,updated_at=now(),
      recovery_attempts=3
    where id=v_job.id;
    update public.communication_messages set media_state='pending',updated_at=now()
      where id=v_job.communication_message_id and media_path is null;
    return jsonb_build_object('requeued',true);
  end if;
  update crm_private.communication_media_jobs set recovery_token=null,
    recovery_after=now()+interval '10 minutes',
    error_code=case when p_retry and v_job.recovery_attempts<3 then 'media_recovery_retry' else 'media_recovery_unavailable' end,
    updated_at=now()
    where id=v_job.id;
  return jsonb_build_object('requeued',false);
end;
$$;
revoke all on function public.service_claim_instagram_voice_recovery() from public,anon,authenticated,service_role;
revoke all on function public.service_complete_instagram_voice_recovery(uuid,uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.service_claim_instagram_voice_recovery() to service_role;
grant execute on function public.service_complete_instagram_voice_recovery(uuid,uuid,text,boolean) to service_role;
