-- CRM #1605: Personal availability is local-only for Vladimir. A shared
-- studio Calendar projection is not an authority for personal scheduling.
-- Preserve existing artist scope, grants, versioned outbox and booking checks.
alter table public.artist_availability_blocks
  add column calendar_projection_suppressed boolean not null default false;
comment on column public.artist_availability_blocks.calendar_projection_suppressed is
  'True when a personal CRM hold intentionally has no provider projection. not_connected alone is not sufficient evidence of suppression.';

create or replace function crm_private.enqueue_availability_calendar_outbox(
  p_kind public.outbox_kind,
  p_block_id uuid,
  p_artist_id uuid,
  p_calendar_version integer
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_action text;
  v_block public.artist_availability_blocks%rowtype;
  v_personal boolean;
  v_id uuid := gen_random_uuid();
begin
  v_action := case p_kind
    when 'calendar_availability_create' then 'create'
    when 'calendar_availability_update' then 'update'
    when 'calendar_availability_cancel' then 'cancel'
    else null
  end;

  if v_action is null then
    raise exception 'unsupported availability calendar outbox kind'
      using errcode = '22023';
  end if;
  if p_block_id is null or p_artist_id is null or p_calendar_version is null
     or p_calendar_version < 0 then
    raise exception 'availability calendar outbox identity is incomplete'
      using errcode = '22023';
  end if;

  -- No provider job is necessary for a fresh private hold, or a hold whose
  -- last projection was already suppressed. Existing/uncertain projections
  -- still need a versioned cleanup job; the Worker never exports those.
  select b.* into v_block
  from public.artist_availability_blocks b
  where b.id = p_block_id and b.artist_id = p_artist_id
    and b.calendar_version = p_calendar_version;
  if not found then
    raise exception 'availability calendar outbox does not match current block' using errcode = '23514';
  end if;
  v_personal := v_block.block_kind = 'personal' and exists (
    select 1 from public.artists a where a.id = p_artist_id and a.slug = 'vladimir'
  );
  if v_personal and v_block.calendar_event_id is null and (
    v_block.calendar_projection_suppressed
    or (p_calendar_version = 0 and p_kind = 'calendar_availability_create'
        and not exists (select 1 from public.integration_outbox o where o.availability_block_id = p_block_id))
  ) then
    update public.artist_availability_blocks
    set calendar_provider = 'none', calendar_event_id = null,
        calendar_sync_status = 'not_connected', calendar_projection_suppressed = true,
        calendar_last_synced_version = null, calendar_last_synced_at = null,
        calendar_last_error_code = null
    where id = p_block_id;
    return null;
  end if;
  update public.artist_availability_blocks
  set calendar_projection_suppressed = false
  where id = p_block_id and calendar_projection_suppressed;

  insert into public.integration_outbox (
    id,
    kind,
    dedupe_key,
    payload,
    artist_id,
    availability_block_id
  ) values (
    v_id,
    p_kind,
    'calendar:availability:' || v_action || ':' || p_block_id || ':' || p_calendar_version,
    jsonb_build_object(
      'availability_block_id', p_block_id,
      'calendar_version', p_calendar_version
    ),
    p_artist_id,
    p_block_id
  );

  return v_id;
exception when unique_violation then
  return null;
end;
$$;

create or replace function public.create_artist_availability_block(
  p_artist_id uuid,
  p_block_kind public.availability_block_kind,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_is_all_day boolean default false,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_id uuid;
  v_note text;
  v_actor_kind text;
  v_version integer := 0;
begin
  perform crm_private.require_artist_access(p_artist_id, 'manage_sessions');
  perform crm_private.require_active_artist(p_artist_id);

  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'time off end must be after its start' using errcode = '22023';
  end if;
  if p_end_at - p_start_at > interval '366 days' then
    raise exception 'one time off block may not exceed 366 days' using errcode = '22023';
  end if;

  v_note := nullif(btrim(p_note), '');
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'time off note may not exceed 500 characters' using errcode = '22023';
  end if;

  perform crm_private.lock_artist_schedule(p_artist_id);
  perform crm_private.assert_block_has_no_active_appointments(p_artist_id, p_start_at, p_end_at);
  perform crm_private.assert_no_other_availability_block(p_artist_id, p_start_at, p_end_at, null);

  insert into public.artist_availability_blocks (
    artist_id, block_kind, start_at, end_at, is_all_day, note,
    created_by, updated_by,
    calendar_version, calendar_sync_status, calendar_last_error_code
  ) values (
    p_artist_id, p_block_kind, p_start_at, p_end_at, coalesce(p_is_all_day, false), v_note,
    auth.uid(), auth.uid(),
    v_version, 'queued', null
  ) returning id into v_id;

  perform crm_private.enqueue_availability_calendar_outbox(
    'calendar_availability_create', v_id, p_artist_id, v_version
  );

  v_actor_kind := case when public.is_owner() then 'owner' else 'staff' end;
  perform crm_private.log_artist_activity(
    p_artist_id,
    'availability.block_created',
    v_actor_kind,
    auth.uid(),
    null, null, null, null, null,
    jsonb_build_object(
      'availability_block_id', v_id,
      'block_kind', p_block_kind,
      'start_at', p_start_at,
      'end_at', p_end_at,
      'is_all_day', coalesce(p_is_all_day, false),
      'calendar_version', v_version
    )
  );

  return jsonb_build_object(
    'availability_block_id', v_id,
    'artist_id', p_artist_id,
    'block_kind', p_block_kind,
    'start_at', p_start_at,
    'end_at', p_end_at,
    'is_all_day', coalesce(p_is_all_day, false),
    'calendar_version', v_version,
    'calendar_operation', case when (select calendar_projection_suppressed
      from public.artist_availability_blocks where id = v_id) then 'none' else 'create' end,
    'changed', true
  );
end;
$$;

create or replace function public.update_artist_availability_block(
  p_block_id uuid,
  p_block_kind public.availability_block_kind,
  p_start_at timestamptz,
  p_end_at timestamptz,
  p_is_all_day boolean default false,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_block public.artist_availability_blocks%rowtype;
  v_note text;
  v_actor_kind text;
  v_next_version integer;
  v_outbox_kind public.outbox_kind;
begin
  select b.* into v_block
  from public.artist_availability_blocks b
  where b.id = p_block_id
  for update;

  if not found then
    raise exception 'availability block % does not exist', p_block_id using errcode = '23503';
  end if;

  perform crm_private.require_artist_access(v_block.artist_id, 'manage_sessions');
  perform crm_private.require_active_artist(v_block.artist_id);

  if v_block.cancelled_at is not null then
    raise exception 'a cancelled availability block cannot be edited' using errcode = '42501';
  end if;
  if p_start_at is null or p_end_at is null or p_end_at <= p_start_at then
    raise exception 'time off end must be after its start' using errcode = '22023';
  end if;
  if p_end_at - p_start_at > interval '366 days' then
    raise exception 'one time off block may not exceed 366 days' using errcode = '22023';
  end if;

  v_note := nullif(btrim(p_note), '');
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'time off note may not exceed 500 characters' using errcode = '22023';
  end if;

  perform crm_private.lock_artist_schedule(v_block.artist_id);
  perform crm_private.assert_block_has_no_active_appointments(v_block.artist_id, p_start_at, p_end_at);
  perform crm_private.assert_no_other_availability_block(
    v_block.artist_id, p_start_at, p_end_at, p_block_id
  );

  if v_block.block_kind = p_block_kind
     and v_block.start_at = p_start_at
     and v_block.end_at = p_end_at
     and v_block.is_all_day = coalesce(p_is_all_day, false)
     and v_block.note is not distinct from v_note then
    return jsonb_build_object(
      'availability_block_id', p_block_id,
      'artist_id', v_block.artist_id,
      'calendar_version', v_block.calendar_version,
      'changed', false
    );
  end if;

  v_next_version := v_block.calendar_version + 1;
  v_outbox_kind := case
    when v_block.calendar_event_id is null
      then 'calendar_availability_create'::public.outbox_kind
    else 'calendar_availability_update'::public.outbox_kind
  end;

  update public.artist_availability_blocks b
  set block_kind = p_block_kind,
      start_at = p_start_at,
      end_at = p_end_at,
      is_all_day = coalesce(p_is_all_day, false),
      note = v_note,
      updated_by = auth.uid(),
      calendar_version = v_next_version,
      calendar_sync_status = 'queued',
      calendar_last_error_code = null
  where b.id = p_block_id;

  perform crm_private.enqueue_availability_calendar_outbox(
    v_outbox_kind, p_block_id, v_block.artist_id, v_next_version
  );

  v_actor_kind := case when public.is_owner() then 'owner' else 'staff' end;
  perform crm_private.log_artist_activity(
    v_block.artist_id,
    'availability.block_updated',
    v_actor_kind,
    auth.uid(),
    null, null, null, null, null,
    jsonb_build_object(
      'availability_block_id', p_block_id,
      'from_block_kind', v_block.block_kind,
      'from_start_at', v_block.start_at,
      'from_end_at', v_block.end_at,
      'to_block_kind', p_block_kind,
      'to_start_at', p_start_at,
      'to_end_at', p_end_at,
      'is_all_day', coalesce(p_is_all_day, false),
      'calendar_version', v_next_version
    )
  );

  return jsonb_build_object(
    'availability_block_id', p_block_id,
    'artist_id', v_block.artist_id,
    'block_kind', p_block_kind,
    'start_at', p_start_at,
    'end_at', p_end_at,
    'is_all_day', coalesce(p_is_all_day, false),
    'calendar_version', v_next_version,
    'calendar_operation', case
      when (select calendar_projection_suppressed from public.artist_availability_blocks
        where id = p_block_id) then 'none'
      when v_outbox_kind = 'calendar_availability_create' then 'create'
      else 'update'
    end,
    'changed', true
  );
end;
$$;

create or replace function public.cancel_artist_availability_block(p_block_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_block public.artist_availability_blocks%rowtype;
  v_actor_kind text;
  v_next_version integer;
begin
  select b.* into v_block
  from public.artist_availability_blocks b
  where b.id = p_block_id
  for update;

  if not found then
    raise exception 'availability block % does not exist', p_block_id using errcode = '23503';
  end if;

  perform crm_private.require_artist_access(v_block.artist_id, 'manage_sessions');
  perform crm_private.lock_artist_schedule(v_block.artist_id);

  if v_block.cancelled_at is not null then
    return jsonb_build_object(
      'availability_block_id', p_block_id,
      'artist_id', v_block.artist_id,
      'calendar_version', v_block.calendar_version,
      'changed', false
    );
  end if;

  v_next_version := v_block.calendar_version + 1;

  update public.artist_availability_blocks b
  set cancelled_at = now(),
      updated_by = auth.uid(),
      calendar_version = v_next_version,
      calendar_sync_status = 'queued',
      calendar_last_error_code = null
  where b.id = p_block_id;

  -- Always queue deterministic deletion. If a create reached Google but its
  -- acknowledgement was lost, calendar_event_id may still be NULL locally;
  -- the provider layer can derive the stable event id and delete it safely.
  perform crm_private.enqueue_availability_calendar_outbox(
    'calendar_availability_cancel', p_block_id, v_block.artist_id, v_next_version
  );

  v_actor_kind := case when public.is_owner() then 'owner' else 'staff' end;
  perform crm_private.log_artist_activity(
    v_block.artist_id,
    'availability.block_cancelled',
    v_actor_kind,
    auth.uid(),
    null, null, null, null, null,
    jsonb_build_object(
      'availability_block_id', p_block_id,
      'block_kind', v_block.block_kind,
      'start_at', v_block.start_at,
      'end_at', v_block.end_at,
      'calendar_version', v_next_version
    )
  );

  return jsonb_build_object(
    'availability_block_id', p_block_id,
    'artist_id', v_block.artist_id,
    'calendar_version', v_next_version,
    'calendar_operation', case when (select calendar_projection_suppressed
      from public.artist_availability_blocks where id = p_block_id) then 'none' else 'cancel' end,
    'changed', true
  );
end;
$$;

create or replace function public.claim_calendar_availability_outbox(
  p_worker_id text,
  p_limit integer default 10,
  p_lease_seconds integer default 120
)
returns table (
  outbox_id uuid,
  artist_id uuid,
  kind public.outbox_kind,
  availability_block_id uuid,
  calendar_version integer,
  current_calendar_version integer,
  attempt_count integer,
  max_attempts integer,
  block_kind public.availability_block_kind,
  start_at timestamptz,
  end_at timestamptz,
  is_all_day boolean,
  artist_timezone text,
  calendar_event_id text,
  cancelled boolean,
  job_valid boolean,
  obsolete boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar availability outbox leasing is backend-only'
      using errcode = '42501';
  end if;

  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'calendar worker id is invalid' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 20 then
    raise exception 'calendar availability claim limit must be between 1 and 20'
      using errcode = '22023';
  end if;
  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 600 then
    raise exception 'calendar availability lease must be between 30 and 600 seconds'
      using errcode = '22023';
  end if;

  return query
  with candidates as (
    select o.id
    from public.integration_outbox o
    where o.kind in (
        'calendar_availability_create',
        'calendar_availability_update',
        'calendar_availability_cancel'
      )
      and (
        (o.status in ('pending', 'failed') and o.next_attempt_at <= now())
        or (o.status = 'leased' and o.lease_expires_at <= now())
      )
      -- A pre-policy Worker must never receive personal cleanup jobs. The
      -- prefix is a compatibility marker, not an authorization boundary;
      -- this RPC still requires the service role and validates the lease.
      and (p_worker_id like 'calendar-availability-private-%' or not exists (
        select 1 from public.artist_availability_blocks b
        join public.artists a on a.id = b.artist_id
        where b.id = o.availability_block_id and b.artist_id = o.artist_id
          and b.block_kind = 'personal' and a.slug = 'vladimir'
      ))
      -- Defer another version while an earlier provider request owns a lease.
      and not exists (
        select 1 from public.integration_outbox other
        where other.availability_block_id = o.availability_block_id
          and other.id <> o.id and other.status = 'leased'
          and other.lease_expires_at > now()
      )
    order by o.next_attempt_at, o.created_at, o.id
    for update of o skip locked
    limit p_limit
  ),
  leased as (
    update public.integration_outbox o
    set status = 'leased',
        leased_by = p_worker_id,
        leased_at = now(),
        lease_expires_at = now() + make_interval(secs => p_lease_seconds),
        updated_at = now()
    from candidates c
    where o.id = c.id
    returning o.*
  ),
  parsed as (
    select
      l.*,
      b.id as block_row_id,
      b.artist_id as block_artist_id,
      b.calendar_version as block_calendar_version,
      b.block_kind as current_block_kind,
      b.start_at as block_start_at,
      b.end_at as block_end_at,
      b.is_all_day as block_is_all_day,
      b.calendar_event_id as block_calendar_event_id,
      b.cancelled_at,
      a.timezone as block_artist_timezone,
      case
        when coalesce(l.payload ->> 'calendar_version', '') ~ '^[0-9]{1,9}$'
          then (l.payload ->> 'calendar_version')::integer
        else null
      end as payload_calendar_version
    from leased l
    left join public.artist_availability_blocks b on b.id = l.availability_block_id
    left join public.artists a on a.id = b.artist_id
  ),
  marked_retrying as (
    update public.artist_availability_blocks b
    set calendar_sync_status = 'retrying',
        calendar_last_error_code = null
    from parsed p
    where b.id = p.block_row_id
      and p.payload_calendar_version = p.block_calendar_version
      and p.payload ->> 'availability_block_id' = p.block_row_id::text
      and p.artist_id = p.block_artist_id
      and (
        (p.kind in ('calendar_availability_create', 'calendar_availability_update')
          and p.cancelled_at is null)
        or (p.kind = 'calendar_availability_cancel' and p.cancelled_at is not null)
      )
    returning b.id
  )
  select
    p.id,
    p.artist_id,
    p.kind,
    p.availability_block_id,
    p.payload_calendar_version,
    p.block_calendar_version,
    p.attempt_count,
    p.max_attempts,
    p.current_block_kind,
    p.block_start_at,
    p.block_end_at,
    p.block_is_all_day,
    p.block_artist_timezone,
    p.block_calendar_event_id,
    p.cancelled_at is not null,
    (
      p.block_row_id is not null
      and p.payload_calendar_version is not null
      and p.payload ->> 'availability_block_id' = p.block_row_id::text
      and p.artist_id = p.block_artist_id
      and (
        p.payload_calendar_version < p.block_calendar_version
        or (
          p.payload_calendar_version = p.block_calendar_version
          and (
            (p.kind in ('calendar_availability_create', 'calendar_availability_update')
              and p.cancelled_at is null)
            or (p.kind = 'calendar_availability_cancel' and p.cancelled_at is not null)
          )
        )
      )
    ),
    (
      p.payload_calendar_version is not null
      and p.block_calendar_version is not null
      and p.payload_calendar_version < p.block_calendar_version
    )
  from parsed p
  left join marked_retrying mr on mr.id = p.block_row_id
  order by p.next_attempt_at, p.created_at, p.id;
end;
$$;

create or replace function public.record_calendar_availability_outbox_result(
  p_outbox_id uuid,
  p_worker_id text,
  p_calendar_version integer,
  p_succeeded boolean,
  p_event_id text default null,
  p_error_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_job public.integration_outbox%rowtype;
  v_block public.artist_availability_blocks%rowtype;
  v_job_version integer;
  v_attempt_count integer;
  v_status public.outbox_status;
  v_personal boolean;
  v_suppressed boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar availability outbox acknowledgement is backend-only'
      using errcode = '42501';
  end if;
  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'calendar worker id is invalid' using errcode = '22023';
  end if;
  if p_succeeded is null then
    raise exception 'calendar availability outbox result is required' using errcode = '22023';
  end if;
  if not p_succeeded
     and coalesce(p_error_code, '') !~ '^[a-z][a-z0-9_]{2,63}$' then
    raise exception 'failed calendar result requires a safe machine error code'
      using errcode = '22023';
  end if;

  select o.* into v_job
  from public.integration_outbox o
  where o.id = p_outbox_id
    and o.kind in (
      'calendar_availability_create',
      'calendar_availability_update',
      'calendar_availability_cancel'
    )
  for update;

  if not found then
    raise exception 'calendar availability outbox job is unavailable'
      using errcode = '22023';
  end if;

  if v_job.status = 'succeeded' then
    return jsonb_build_object(
      'outbox_id', p_outbox_id,
      'status', 'succeeded',
      'attempt_count', v_job.attempt_count,
      'changed', false
    );
  end if;

  if v_job.status <> 'leased' or v_job.leased_by is distinct from p_worker_id then
    raise exception 'calendar availability outbox lease is not owned by this worker'
      using errcode = '42501';
  end if;

  if coalesce(v_job.payload ->> 'calendar_version', '') !~ '^[0-9]{1,9}$' then
    if p_succeeded then
      raise exception 'calendar availability outbox version is invalid'
        using errcode = '22023';
    end if;
    return crm_private.dead_letter_calendar_availability_outbox(p_outbox_id, p_error_code);
  end if;
  v_job_version := (v_job.payload ->> 'calendar_version')::integer;

  if p_calendar_version is distinct from v_job_version then
    if p_succeeded then
      raise exception 'calendar result version does not match the leased availability job'
        using errcode = '22023';
    end if;
    return crm_private.dead_letter_calendar_availability_outbox(p_outbox_id, p_error_code);
  end if;

  select b.* into v_block
  from public.artist_availability_blocks b
  where b.id = v_job.availability_block_id
  for update;

  if not found
     or v_job.artist_id is distinct from v_block.artist_id
     or v_job.payload ->> 'availability_block_id' is distinct from v_block.id::text then
    if p_succeeded then
      raise exception 'calendar availability outbox job does not match its block'
        using errcode = '23514';
    end if;
    return crm_private.dead_letter_calendar_availability_outbox(p_outbox_id, p_error_code);
  end if;

  if v_job_version > v_block.calendar_version then
    if p_succeeded then
      raise exception 'calendar result version is ahead of the availability version'
        using errcode = '22023';
    end if;
    return crm_private.dead_letter_calendar_availability_outbox(p_outbox_id, p_error_code);
  end if;

  v_attempt_count := v_job.attempt_count + 1;

  if v_job_version < v_block.calendar_version then
    update public.integration_outbox o
    set status = 'succeeded',
        attempt_count = v_attempt_count,
        leased_by = null,
        leased_at = null,
        lease_expires_at = null,
        last_error_code = null,
        updated_at = now()
    where o.id = p_outbox_id;

    perform crm_private.log_activity(
      'outbox.succeeded', 'worker', null,
      null, null, null, null, null,
      null, null, p_outbox_id,
      jsonb_build_object(
        'availability_block_id', v_block.id,
        'attempt_count', v_attempt_count,
        'calendar_version', v_job_version,
        'obsolete', true
      )
    );

    return jsonb_build_object(
      'outbox_id', p_outbox_id,
      'status', 'succeeded',
      'attempt_count', v_attempt_count,
      'changed', true,
      'stale', true,
      'calendar_version', v_block.calendar_version
    );
  end if;

  v_personal := v_block.block_kind = 'personal' and exists (
    select 1 from public.artists a where a.id = v_block.artist_id and a.slug = 'vladimir'
  );
  v_suppressed := p_succeeded and p_error_code is not distinct from 'calendar_projection_suppressed';
  if p_succeeded then
    if v_personal is distinct from v_suppressed then
      raise exception 'calendar availability acknowledgement does not match projection policy'
        using errcode = '23514';
    end if;
    if v_suppressed then
      if p_event_id is not null or p_worker_id not like 'calendar-availability-private-%'
         or (v_job.kind = 'calendar_availability_cancel') is distinct from (v_block.cancelled_at is not null) then
        raise exception 'invalid private availability acknowledgement' using errcode = '23514';
      end if;
      update public.artist_availability_blocks
      set calendar_provider = 'none', calendar_event_id = null,
          calendar_sync_status = 'not_connected', calendar_projection_suppressed = true,
          calendar_last_synced_version = null, calendar_last_synced_at = null,
          calendar_last_error_code = null
      where id = v_block.id;
    elsif v_job.kind in ('calendar_availability_create', 'calendar_availability_update') then
      if v_block.cancelled_at is not null then
        raise exception 'active availability result does not match a cancelled block'
          using errcode = '23514';
      end if;
      if nullif(btrim(p_event_id), '') is null then
        raise exception 'successful availability create/update requires an event id'
          using errcode = '22023';
      end if;

      update public.artist_availability_blocks b
      set calendar_provider = 'google',
          calendar_event_id = btrim(p_event_id),
          calendar_sync_status = 'synced',
          calendar_last_synced_version = v_job_version,
          calendar_last_synced_at = now(),
          calendar_last_error_code = null
      where b.id = v_block.id;
    else
      if v_block.cancelled_at is null then
        raise exception 'availability cancellation result does not match block state'
          using errcode = '23514';
      end if;

      update public.artist_availability_blocks b
      set calendar_provider = 'none',
          calendar_event_id = null,
          calendar_sync_status = 'not_connected',
          calendar_last_synced_version = v_job_version,
          calendar_last_synced_at = now(),
          calendar_last_error_code = null
      where b.id = v_block.id;
    end if;

    v_status := 'succeeded';
  else
    update public.artist_availability_blocks b
    set calendar_sync_status = 'failed',
        calendar_last_error_code = left(btrim(p_error_code), 100)
    where b.id = v_block.id
      and b.calendar_version = v_job_version;

    v_status := case
      when p_error_code in (
        'artist_route_unconfigured',
        'calendar_encryption_key_invalid',
        'calendar_event_missing',
        'calendar_event_identity_mismatch',
        'calendar_not_configured',
        'calendar_oauth_expired',
        'calendar_provider_rejected',
        'calendar_scope_missing',
        'calendar_token_invalid',
        'google_account_mismatch',
        'provider_route_invalid'
      ) then 'dead'::public.outbox_status
      when v_attempt_count >= v_job.max_attempts then 'dead'::public.outbox_status
      else 'failed'::public.outbox_status
    end;
  end if;

  update public.integration_outbox o
  set status = v_status,
      attempt_count = v_attempt_count,
      next_attempt_at = case
        when p_succeeded or v_status = 'dead' then o.next_attempt_at
        else now() + make_interval(
          secs => least((power(2, least(v_job.attempt_count, 7)) * 30)::integer, 3600)
        )
      end,
      leased_by = null,
      leased_at = null,
      lease_expires_at = null,
      last_error_code = case when p_succeeded then null else p_error_code end,
      updated_at = now()
  where o.id = p_outbox_id;

  perform crm_private.log_activity(
    case when p_succeeded then 'outbox.succeeded' else 'outbox.failed' end,
    'worker', null,
    null, null, null, null, null,
    null, null, p_outbox_id,
    jsonb_build_object(
      'availability_block_id', v_block.id,
      'attempt_count', v_attempt_count,
      'calendar_version', v_job_version,
      'projection_suppressed', v_suppressed,
      'error_code', case when p_succeeded then null else p_error_code end
    )
  );

  return jsonb_build_object(
    'outbox_id', p_outbox_id,
    'status', v_status,
    'attempt_count', v_attempt_count,
    'changed', true,
    'stale', false,
    'calendar_version', v_job_version
  );
end;
$$;

create or replace function crm_private.reconcile_artist_availability_calendar(
  p_artist_id uuid
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_block public.artist_availability_blocks%rowtype;
  v_next_version integer;
  v_kind public.outbox_kind;
  v_count integer := 0;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar availability reconciliation is backend-only'
      using errcode = '42501';
  end if;

  perform crm_private.require_active_artist(p_artist_id);
  perform pg_advisory_xact_lock(hashtextextended('crm:artist-schedule:' || p_artist_id::text, 0));

  for v_block in
    select b.*
    from public.artist_availability_blocks b
    where b.artist_id = p_artist_id
      and not (b.calendar_projection_suppressed and b.calendar_sync_status = 'not_connected'
        and b.block_kind = 'personal' and exists (
          select 1 from public.artists a where a.id = b.artist_id and a.slug = 'vladimir'
        ))
      and (
        (
          b.cancelled_at is null
          and (
            b.calendar_sync_status <> 'synced'
            or b.calendar_last_synced_version is distinct from b.calendar_version
          )
        )
        or (
          b.cancelled_at is not null
          and b.calendar_last_synced_version is distinct from b.calendar_version
        )
      )
    order by b.start_at, b.id
    for update
  loop
    v_next_version := v_block.calendar_version + 1;
    v_kind := case
      when v_block.cancelled_at is not null
        then 'calendar_availability_cancel'::public.outbox_kind
      when v_block.calendar_event_id is null
        then 'calendar_availability_create'::public.outbox_kind
      else 'calendar_availability_update'::public.outbox_kind
    end;

    update public.artist_availability_blocks b
    set calendar_version = v_next_version,
        calendar_sync_status = 'queued',
        calendar_last_error_code = null
    where b.id = v_block.id;

    perform crm_private.enqueue_availability_calendar_outbox(
      v_kind, v_block.id, p_artist_id, v_next_version
    );
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;
-- Retire future legacy personal projections through the upgraded Worker.
-- Existing CRM holds and their date ranges are not changed.
-- Release preflight must drain old in-flight leases before activating this
-- migration. Old Workers cannot claim the new cleanup jobs.
do $$
declare
  v_artist uuid;
  v_block public.artist_availability_blocks%rowtype;
  v_version integer;
begin
  select id into v_artist from public.artists where slug = 'vladimir';
  if v_artist is null then return; end if;
  perform crm_private.lock_artist_schedule(v_artist);
  if exists (
    select 1 from public.integration_outbox o
    join public.artist_availability_blocks b on b.id = o.availability_block_id
    where b.artist_id = v_artist and b.block_kind = 'personal'
      and o.status = 'leased' and o.lease_expires_at > now()
  ) then
    raise exception 'private availability rollout requires drained legacy leases';
  end if;
  for v_block in
    select * from public.artist_availability_blocks
    where artist_id = v_artist and block_kind = 'personal'
      and cancelled_at is null and end_at > now()
      and not calendar_projection_suppressed
    order by id for update
  loop
    v_version := v_block.calendar_version + 1;
    update public.artist_availability_blocks
    set calendar_version = v_version, calendar_sync_status = 'queued', calendar_last_error_code = null
    where id = v_block.id;
    perform crm_private.enqueue_availability_calendar_outbox(
      case when v_block.calendar_event_id is null then 'calendar_availability_create'::public.outbox_kind
        else 'calendar_availability_update'::public.outbox_kind end,
      v_block.id, v_artist, v_version
    );
  end loop;
end;
$$;
