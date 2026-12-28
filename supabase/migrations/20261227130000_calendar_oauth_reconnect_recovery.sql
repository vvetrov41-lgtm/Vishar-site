-- 20261227130000_calendar_oauth_reconnect_recovery.sql
--
-- Issue #1596. A calendar job that fails with calendar_oauth_expired goes dead
-- at once, and nothing revived it after the artist reconnected Google.
--
-- What may be replayed is decided by what the failed attempt actually used, not
-- by what the route says when the job dies or when Google is reconnected.
--
-- * Before it asks Google for a token, the Worker records an attempt receipt:
--   job, lease, artist, integration, account, effective calendar, version and
--   type. Receipts cannot be changed.
-- * When that same lease ends the job as dead with calendar_oauth_expired, the
--   receipt becomes the dead proof. No receipt, no proof: jobs that died before
--   this migration, or under a Worker without receipts, are never replayed.
-- * A verified reconnect opens a new epoch. A sweep requeues at most 50 jobs per
--   transaction, only from attempts made in an earlier epoch, and only when the
--   route still matches the receipt.
-- * Only calendar_create is replayed. Its stable event id makes a repeat against
--   the same calendar harmless. calendar_update needs a provider read first, and
--   calendar_cancel needs proof of which calendar holds the event.
-- * The requeue binds the job to that receipt. A bound job is leased only by
--   service_claim_calendar_recovery_outbox, and only while the route still
--   matches. The same comparison runs again before the Worker asks Google for a
--   token. A moved route, or a missing receipt, ends the job as dead with
--   calendar_recovery_route_changed.
--
-- Rollout order does not matter. The old Worker writes no receipts and cannot
-- lease a bound job, and the new one carries on syncing if these functions are
-- not there yet.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.calendar_attempt_receipts (
  id uuid primary key default gen_random_uuid(),
  outbox_id uuid not null references public.integration_outbox(id) on delete cascade,
  worker_id text not null,
  leased_at timestamptz not null,
  attempt_count integer not null,
  artist_id uuid not null references public.artists(id) on delete cascade,
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  account_label text not null,
  calendar_id text not null,
  calendar_version integer not null,
  appointment_type text not null,
  kind public.outbox_kind not null,
  reconnect_epoch bigint not null,
  captured_at timestamptz not null default now(),
  unique (outbox_id, worker_id, leased_at, attempt_count)
);

create table crm_private.calendar_oauth_dead_proofs (
  outbox_id uuid primary key references public.integration_outbox(id) on delete cascade,
  receipt_id uuid not null references crm_private.calendar_attempt_receipts(id) on delete cascade,
  died_at timestamptz not null default now(),
  consumed_at timestamptz,
  consumed_epoch bigint
);

create table crm_private.calendar_oauth_recovery_sweeps (
  artist_id uuid not null references public.artists(id) on delete cascade,
  integration_id uuid not null references public.artist_integrations(id) on delete cascade,
  epoch bigint not null default 1,
  state text not null check (state in ('pending', 'done', 'disconnected')),
  next_run_at timestamptz not null default now(),
  idle_runs integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (artist_id, integration_id)
);

-- No foreign key on purpose: a receipt that has gone missing must stop the job,
-- and "on delete set null" would quietly turn it back into an ordinary one.
alter table public.integration_outbox add column calendar_recovery_receipt_id uuid;
comment on column public.integration_outbox.calendar_recovery_receipt_id is
  'Set when a dead calendar job is requeued: the only destination it may use.';

alter table crm_private.calendar_attempt_receipts enable row level security;
alter table crm_private.calendar_oauth_dead_proofs enable row level security;
alter table crm_private.calendar_oauth_recovery_sweeps enable row level security;
revoke all on table crm_private.calendar_attempt_receipts
  from public, anon, authenticated, service_role;
revoke all on table crm_private.calendar_oauth_dead_proofs
  from public, anon, authenticated, service_role;
revoke all on table crm_private.calendar_oauth_recovery_sweeps
  from public, anon, authenticated, service_role;

create or replace function crm_private.refuse_calendar_receipt_change()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'calendar attempt receipts cannot be changed' using errcode = '55000';
end;
$$;

revoke all on function crm_private.refuse_calendar_receipt_change()
  from public, anon, authenticated, service_role;

create trigger calendar_attempt_receipts_immutable
before update on crm_private.calendar_attempt_receipts
for each row execute function crm_private.refuse_calendar_receipt_change();

-- True only while the route is still the one the bound receipt names.
create or replace function crm_private.calendar_recovery_route_holds(p_outbox_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select exists (
    select 1
    from public.integration_outbox o
    join crm_private.calendar_attempt_receipts r
      on r.id = o.calendar_recovery_receipt_id
     and r.outbox_id = o.id
     and r.artist_id = o.artist_id
    join public.sessions s on s.id = o.session_id and s.artist_id = o.artist_id
    join public.artists a on a.id = o.artist_id and a.is_active
    join crm_private.artist_state t on t.artist_id = o.artist_id and t.is_active
    join public.artist_integrations i
      on i.id = r.integration_id
     and i.artist_id = r.artist_id
     and i.integration_type = 'calendar'::public.artist_integration_type
     and i.provider = 'google'
     and i.integration_key = 'google_calendar_' || a.slug
     and i.is_enabled
    where o.id = p_outbox_id
      and r.calendar_version = s.calendar_version
      and r.appointment_type = s.appointment_type::text
      and r.account_label = lower(btrim(i.external_account_label))
      and r.calendar_id = case
        when s.appointment_type::text = 'video_consultation' then 'primary'
        else btrim(i.configuration ->> 'calendar_id')
      end
  );
$$;

revoke all on function crm_private.calendar_recovery_route_holds(uuid)
  from public, anon, authenticated, service_role;

-- The caller holds the job's row lock and has seen that the appointment is still
-- at the job's version.
create or replace function crm_private.hold_calendar_recovery(p_outbox_id uuid)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  perform crm_private.dead_letter_calendar_outbox(p_outbox_id, 'calendar_recovery_route_changed');
  perform public.record_calendar_sync_result(
    s.id, s.calendar_version, false, 'google', null, 'calendar_recovery_route_changed')
  from public.integration_outbox o
  join public.sessions s on s.id = o.session_id
  where o.id = p_outbox_id;
end;
$$;

revoke all on function crm_private.hold_calendar_recovery(uuid)
  from public, anon, authenticated, service_role;

-- Recorded = false means this attempt can never be replayed. For an ordinary job
-- it is not an error and the Worker carries on. For a requeued job it is a
-- refusal: nothing may be sent to Google.
create or replace function public.service_record_calendar_attempt(
  p_outbox_id uuid,
  p_worker_id text,
  p_calendar_version integer,
  p_integration_key text,
  p_account_label text,
  p_calendar_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_job public.integration_outbox%rowtype;
  v_type text;
  v_integration_id uuid;
  v_account text;
  v_epoch bigint;
  v_recorded boolean;
  v_matched boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar attempt receipts are backend-only'
      using errcode = '42501';
  end if;

  select o.* into v_job
  from public.integration_outbox o
  where o.id = p_outbox_id
    and o.kind in ('calendar_create', 'calendar_update', 'calendar_cancel')
    and o.status = 'leased'
    and o.leased_by = p_worker_id
    and o.lease_expires_at > now()
    and o.payload ->> 'calendar_version' = p_calendar_version::text
  for update;

  if not found then
    return jsonb_build_object('recorded', false);
  end if;

  select s.appointment_type::text, i.id, lower(btrim(i.external_account_label))
    into v_type, v_integration_id, v_account
  from public.sessions s
  join public.artists a on a.id = s.artist_id
  join public.artist_integrations i
    on i.artist_id = s.artist_id
   and i.integration_type = 'calendar'::public.artist_integration_type
   and i.provider = 'google'
   and i.integration_key = 'google_calendar_' || a.slug
   and i.is_enabled
  where s.id = v_job.session_id
    and s.artist_id = v_job.artist_id
    and s.calendar_version = p_calendar_version
    and v_job.payload ->> 'appointment_type' = s.appointment_type::text
    and i.integration_key = p_integration_key
    and lower(btrim(i.external_account_label)) = lower(btrim(p_account_label))
    -- The destination the Worker is about to write to must be the one on
    -- record. A video consultation always goes to the primary calendar.
    and p_calendar_id = case
      when s.appointment_type::text = 'video_consultation' then 'primary'
      else btrim(i.configuration ->> 'calendar_id')
    end;
  v_matched := found;

  if v_job.calendar_recovery_receipt_id is not null
     and not (v_matched and crm_private.calendar_recovery_route_holds(v_job.id)) then
    if exists (
      select 1 from public.sessions s
      where s.id = v_job.session_id and s.calendar_version = p_calendar_version
    ) then
      perform crm_private.hold_calendar_recovery(v_job.id);
      return jsonb_build_object('recorded', false, 'held', true);
    end if;
    return jsonb_build_object('recorded', false);
  end if;

  if not v_matched then
    return jsonb_build_object('recorded', false);
  end if;

  select coalesce(max(w.epoch), 0) into v_epoch
  from crm_private.calendar_oauth_recovery_sweeps w
  where w.artist_id = v_job.artist_id and w.integration_id = v_integration_id;

  insert into crm_private.calendar_attempt_receipts (
    outbox_id, worker_id, leased_at, attempt_count, artist_id, integration_id,
    account_label, calendar_id, calendar_version, appointment_type, kind, reconnect_epoch
  ) values (
    v_job.id, p_worker_id, v_job.leased_at, v_job.attempt_count, v_job.artist_id,
    v_integration_id, v_account, p_calendar_id, p_calendar_version, v_type,
    v_job.kind, v_epoch
  )
  on conflict (outbox_id, worker_id, leased_at, attempt_count) do nothing;

  select exists (
    select 1 from crm_private.calendar_attempt_receipts r
    where r.outbox_id = v_job.id
      and r.worker_id = p_worker_id
      and r.leased_at = v_job.leased_at
      and r.attempt_count = v_job.attempt_count
      and r.integration_id = v_integration_id
      and r.account_label = v_account
      and r.calendar_id = p_calendar_id
  ) into v_recorded;

  return jsonb_build_object('recorded', v_recorded);
end;
$$;

revoke all on function public.service_record_calendar_attempt(uuid,text,integer,text,text,text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_record_calendar_attempt(uuid,text,integer,text,text,text)
  to service_role;

-- Fires inside the finalize transaction and reads only the lease it is ending.
create or replace function crm_private.capture_calendar_oauth_dead_proof()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_receipt crm_private.calendar_attempt_receipts%rowtype;
begin
  select r.* into v_receipt
  from crm_private.calendar_attempt_receipts r
  where r.outbox_id = new.id
    and r.worker_id = old.leased_by
    and r.leased_at = old.leased_at
    and r.attempt_count = old.attempt_count;

  if not found then
    delete from crm_private.calendar_oauth_dead_proofs p where p.outbox_id = new.id;
    return null;
  end if;

  insert into crm_private.calendar_oauth_dead_proofs (outbox_id, receipt_id)
  values (new.id, v_receipt.id)
  on conflict (outbox_id) do update
    set receipt_id = excluded.receipt_id,
        died_at = now(),
        consumed_at = null,
        consumed_epoch = null;

  -- Google was reconnected while this attempt was still in flight.
  update crm_private.calendar_oauth_recovery_sweeps w
  set state = 'pending', next_run_at = now(), idle_runs = 0, updated_at = now()
  where w.artist_id = v_receipt.artist_id
    and w.integration_id = v_receipt.integration_id
    and w.state = 'done'
    and w.epoch > v_receipt.reconnect_epoch;

  return null;
end;
$$;

revoke all on function crm_private.capture_calendar_oauth_dead_proof()
  from public, anon, authenticated, service_role;

create trigger integration_outbox_calendar_oauth_dead_proof
after update of status on public.integration_outbox
for each row
when (old.status = 'leased'
  and new.status = 'dead'
  and new.last_error_code = 'calendar_oauth_expired'
  and new.kind in ('calendar_create', 'calendar_update', 'calendar_cancel'))
execute function crm_private.capture_calendar_oauth_dead_proof();

-- The single definition of "safe to replay now". The sweep selects from it and
-- also asks it, without locks, whether anything is left.
create view crm_private.calendar_oauth_recoverable
with (security_invoker = true)
as
select o.id as outbox_id, r.artist_id, r.integration_id, p.receipt_id
from crm_private.calendar_oauth_dead_proofs p
join crm_private.calendar_attempt_receipts r on r.id = p.receipt_id
join crm_private.calendar_oauth_recovery_sweeps w
  on w.artist_id = r.artist_id
 and w.integration_id = r.integration_id
 and w.state = 'pending'
 and w.epoch > r.reconnect_epoch
join public.integration_outbox o
  on o.id = p.outbox_id and o.artist_id = r.artist_id and o.kind = r.kind
join public.sessions s on s.id = o.session_id and s.artist_id = o.artist_id
join public.artists a on a.id = o.artist_id and a.is_active
join crm_private.artist_state t on t.artist_id = o.artist_id and t.is_active
join public.artist_integrations i
  on i.id = r.integration_id
 and i.artist_id = r.artist_id
 and i.integration_type = 'calendar'::public.artist_integration_type
 and i.provider = 'google'
 and i.integration_key = 'google_calendar_' || a.slug
 and i.is_enabled
where p.consumed_at is null
  and o.status = 'dead'
  and o.last_error_code = 'calendar_oauth_expired'
  and o.kind = 'calendar_create'
  and lower(btrim(i.external_account_label)) = r.account_label
  and r.calendar_id = case
    when s.appointment_type::text = 'video_consultation' then 'primary'
    else btrim(i.configuration ->> 'calendar_id')
  end
  and o.payload ->> 'session_id' = s.id::text
  and o.payload ->> 'appointment_type' = s.appointment_type::text
  and r.appointment_type = s.appointment_type::text
  and o.payload ->> 'calendar_version' = s.calendar_version::text
  and r.calendar_version = s.calendar_version
  and s.status = 'confirmed'
  and s.calendar_event_id is null
  and s.end_at > now()
  -- An earlier attempt on this job that used another destination may have left
  -- an event there.
  and not exists (
    select 1 from crm_private.calendar_attempt_receipts other
    where other.outbox_id = o.id
      and (other.integration_id, other.account_label, other.calendar_id)
        is distinct from (r.integration_id, r.account_label, r.calendar_id)
  );

revoke all on table crm_private.calendar_oauth_recoverable
  from public, anon, authenticated, service_role;

create or replace function crm_private.request_calendar_oauth_recovery(
  p_artist_id uuid,
  p_integration_id uuid,
  p_connected boolean
)
returns void
language sql
security definer
set search_path = pg_catalog, public, crm_private
as $$
  insert into crm_private.calendar_oauth_recovery_sweeps as w (artist_id, integration_id, state)
  values (p_artist_id, p_integration_id, case when p_connected then 'pending' else 'disconnected' end)
  on conflict (artist_id, integration_id) do update
    set epoch = w.epoch + 1,
        state = excluded.state,
        next_run_at = now(),
        idle_runs = 0,
        updated_at = now();
$$;

revoke all on function crm_private.request_calendar_oauth_recovery(uuid,uuid,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.service_run_calendar_oauth_recovery(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_sweep crm_private.calendar_oauth_recovery_sweeps%rowtype;
  v_job record;
  v_left integer := p_limit;
  v_batch integer;
  v_recovered integer := 0;
  v_remaining boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar recovery is backend-only'
      using errcode = '42501';
  end if;

  if p_limit is null or p_limit < 1 or p_limit > 50 then
    raise exception 'calendar recovery limit must be between 1 and 50'
      using errcode = '22023';
  end if;

  for v_sweep in
    select w.* from crm_private.calendar_oauth_recovery_sweeps w
    where w.state = 'pending' and w.next_run_at <= now()
    order by w.next_run_at, w.artist_id, w.integration_id
    for update skip locked
    limit 10
  loop
    exit when v_left = 0;
    v_batch := 0;

    for v_job in
      select o.id, o.kind, o.client_id, o.enquiry_id, o.project_id, o.session_id,
             o.attempt_count, c.receipt_id
      from crm_private.calendar_oauth_recoverable c
      join public.integration_outbox o on o.id = c.outbox_id
      where c.artist_id = v_sweep.artist_id and c.integration_id = v_sweep.integration_id
      order by o.created_at, o.id
      limit v_left
      for update of o skip locked
    loop
      update public.integration_outbox o
      set status = 'pending',
          next_attempt_at = now(),
          leased_by = null,
          leased_at = null,
          lease_expires_at = null,
          last_error_code = null,
          calendar_recovery_receipt_id = v_job.receipt_id,
          updated_at = now()
      where o.id = v_job.id
        and o.status = 'dead'
        and o.last_error_code = 'calendar_oauth_expired';

      continue when not found;

      update crm_private.calendar_oauth_dead_proofs p
      set consumed_at = now(), consumed_epoch = v_sweep.epoch
      where p.outbox_id = v_job.id;

      perform crm_private.log_activity(
        'outbox.calendar_oauth_recovered', 'worker', null,
        v_job.client_id, v_job.enquiry_id, v_job.project_id, v_job.session_id,
        null, null, null, v_job.id,
        jsonb_build_object(
          'reason', 'verified_calendar_oauth_reconnect',
          'kind', v_job.kind,
          'reconnect_epoch', v_sweep.epoch,
          'attempt_count', v_job.attempt_count
        )
      );
      v_batch := v_batch + 1;
    end loop;

    v_left := v_left - v_batch;
    v_recovered := v_recovered + v_batch;

    -- No locks here, so a job another transaction holds still counts and the
    -- sweep stays open for it.
    select exists (
      select 1 from crm_private.calendar_oauth_recoverable c
      where c.artist_id = v_sweep.artist_id and c.integration_id = v_sweep.integration_id
    ) into v_remaining;

    update crm_private.calendar_oauth_recovery_sweeps w
    set state = case when v_remaining then 'pending' else 'done' end,
        idle_runs = case when v_remaining and v_batch = 0 then w.idle_runs + 1 else 0 end,
        next_run_at = case
          when v_remaining and v_batch = 0
            then now() + make_interval(mins => least(power(2, least(w.idle_runs, 5))::integer, 30))
          else now()
        end,
        updated_at = now()
    where w.artist_id = v_sweep.artist_id and w.integration_id = v_sweep.integration_id;
  end loop;

  return jsonb_build_object('recovered', v_recovered);
end;
$$;

revoke all on function public.service_run_calendar_oauth_recovery(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.service_run_calendar_oauth_recovery(integer)
  to service_role;

-- Lease admission. The body is the 0029 claim; the two additions are the
-- recovery filters. Ordinary claims never see a requeued job.
create or replace function crm_private.claim_calendar_outbox_rows(
  p_worker_id text,
  p_limit integer,
  p_lease_seconds integer,
  p_recovery boolean
)
returns table (
  outbox_id uuid,
  artist_id uuid,
  kind public.outbox_kind,
  session_id uuid,
  calendar_version integer,
  current_calendar_version integer,
  attempt_count integer,
  max_attempts integer,
  appointment_type public.appointment_type,
  appointment_status public.session_status,
  start_at timestamptz,
  end_at timestamptz,
  calendar_event_id text,
  client_display_name text,
  job_valid boolean,
  obsolete boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_held record;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar outbox leasing is backend-only'
      using errcode = '42501';
  end if;

  if coalesce(p_worker_id, '') !~ '^[a-z][a-z0-9_-]{2,127}$' then
    raise exception 'calendar worker id is invalid'
      using errcode = '22023';
  end if;

  if p_limit is null or p_limit < 1 or p_limit > 20 then
    raise exception 'calendar claim limit must be between 1 and 20'
      using errcode = '22023';
  end if;

  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 600 then
    raise exception 'calendar lease must be between 30 and 600 seconds'
      using errcode = '22023';
  end if;

  if p_recovery then
    for v_held in
      select o.id
      from public.integration_outbox o
      join public.sessions s on s.id = o.session_id
      where o.calendar_recovery_receipt_id is not null
        and o.kind in ('calendar_create', 'calendar_update', 'calendar_cancel')
        and (
          (o.status in ('pending', 'failed') and o.next_attempt_at <= now())
          or (o.status = 'leased' and o.lease_expires_at <= now())
        )
        and o.payload ->> 'calendar_version' = s.calendar_version::text
        and not crm_private.calendar_recovery_route_holds(o.id)
      order by o.next_attempt_at, o.created_at, o.id
      limit p_limit
      for update of o skip locked
    loop
      perform crm_private.hold_calendar_recovery(v_held.id);
    end loop;
  end if;

  return query
  with candidates as (
    select o.id
    from public.integration_outbox o
    where o.kind in ('calendar_create', 'calendar_update', 'calendar_cancel')
      and (
        (o.status in ('pending', 'failed') and o.next_attempt_at <= now())
        or (o.status = 'leased' and o.lease_expires_at <= now())
      )
      and (o.calendar_recovery_receipt_id is not null) = p_recovery
      -- A job whose appointment has moved on is still leased, to be retired
      -- without a provider call.
      and (
        not p_recovery
        or crm_private.calendar_recovery_route_holds(o.id)
        or exists (
          select 1 from public.sessions m
          where m.id = o.session_id
            and m.calendar_version::text <> o.payload ->> 'calendar_version'
        )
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
      s.id as session_row_id,
      s.calendar_version as session_calendar_version,
      s.appointment_type as session_appointment_type,
      s.status as session_status,
      s.start_at as session_start_at,
      s.end_at as session_end_at,
      s.calendar_event_id as session_calendar_event_id,
      s.artist_id as session_artist_id,
      c.full_name as client_name,
      case
        when coalesce(l.payload ->> 'calendar_version', '') ~ '^[0-9]{1,9}$'
          then (l.payload ->> 'calendar_version')::integer
        else null
      end as payload_calendar_version
    from leased l
    left join public.sessions s on s.id = l.session_id
    left join public.clients c on c.id = s.client_id
  ),
  marked_retrying as (
    update public.sessions s
    set calendar_sync_status = 'retrying',
        calendar_last_error_code = null,
        updated_at = now()
    from parsed p
    where s.id = p.session_row_id
      and p.payload_calendar_version = p.session_calendar_version
      and p.payload ->> 'session_id' = p.session_row_id::text
      and p.payload ->> 'appointment_type' = p.session_appointment_type::text
      and p.artist_id = p.session_artist_id
      and (
        (p.kind = 'calendar_create'
          and p.session_status = 'confirmed'
          and p.session_calendar_event_id is null)
        or (p.kind = 'calendar_update'
          and p.session_status = 'confirmed'
          and p.session_calendar_event_id is not null)
        or (p.kind = 'calendar_cancel'
          and p.session_status = 'cancelled'
          and p.session_calendar_event_id is not null)
      )
    returning s.id
  )
  select
    p.id,
    p.artist_id,
    p.kind,
    p.session_id,
    p.payload_calendar_version,
    p.session_calendar_version,
    p.attempt_count,
    p.max_attempts,
    p.session_appointment_type,
    p.session_status,
    p.session_start_at,
    p.session_end_at,
    p.session_calendar_event_id,
    p.client_name,
    (
      p.session_row_id is not null
      and p.payload_calendar_version is not null
      and p.payload ->> 'session_id' = p.session_row_id::text
      and p.payload ->> 'appointment_type' = p.session_appointment_type::text
      and p.artist_id = p.session_artist_id
      and (
        p.payload_calendar_version < p.session_calendar_version
        or (
          p.payload_calendar_version = p.session_calendar_version
          and (
            (p.kind = 'calendar_create'
              and p.session_status = 'confirmed'
              and p.session_calendar_event_id is null)
            or (p.kind = 'calendar_update'
              and p.session_status = 'confirmed'
              and p.session_calendar_event_id is not null)
            or (p.kind = 'calendar_cancel'
              and p.session_status = 'cancelled'
              and p.session_calendar_event_id is not null)
          )
        )
      )
    ) as job_valid,
    (
      p.payload_calendar_version is not null
      and p.session_calendar_version is not null
      and p.payload_calendar_version < p.session_calendar_version
    ) as obsolete
  from parsed p
  left join marked_retrying mr on mr.id = p.session_row_id
  order by p.next_attempt_at, p.created_at, p.id;
end;
$$;

revoke all on function crm_private.claim_calendar_outbox_rows(text,integer,integer,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.claim_calendar_outbox(
  p_worker_id text,
  p_limit integer default 10,
  p_lease_seconds integer default 120
)
returns table (
  outbox_id uuid,
  artist_id uuid,
  kind public.outbox_kind,
  session_id uuid,
  calendar_version integer,
  current_calendar_version integer,
  attempt_count integer,
  max_attempts integer,
  appointment_type public.appointment_type,
  appointment_status public.session_status,
  start_at timestamptz,
  end_at timestamptz,
  calendar_event_id text,
  client_display_name text,
  job_valid boolean,
  obsolete boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  return query
  select * from crm_private.claim_calendar_outbox_rows(p_worker_id, p_limit, p_lease_seconds, false);
end;
$$;

create or replace function public.service_claim_calendar_recovery_outbox(
  p_worker_id text,
  p_limit integer default 10,
  p_lease_seconds integer default 120
)
returns table (
  outbox_id uuid,
  artist_id uuid,
  kind public.outbox_kind,
  session_id uuid,
  calendar_version integer,
  current_calendar_version integer,
  attempt_count integer,
  max_attempts integer,
  appointment_type public.appointment_type,
  appointment_status public.session_status,
  start_at timestamptz,
  end_at timestamptz,
  calendar_event_id text,
  client_display_name text,
  job_valid boolean,
  obsolete boolean
)
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  return query
  select * from crm_private.claim_calendar_outbox_rows(p_worker_id, p_limit, p_lease_seconds, true);
end;
$$;

revoke all on function public.service_claim_calendar_recovery_outbox(text,integer,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.service_claim_calendar_recovery_outbox(text,integer,integer)
  to service_role;

-- Same definition as 20260921150000, plus the one recovery request.
create or replace function public.set_calendar_connection_metadata(
  p_artist_id uuid,
  p_integration_key text,
  p_external_account_label text,
  p_is_enabled boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_artist_slug text;
  v_external_account_label text;
  v_existing_label text;
  v_existing_configuration jsonb;
  v_calendar_id text;
  v_destination_event_label_id text;
  v_presentation jsonb;
  v_integration_id uuid;
  v_reconciled integer := 0;
begin
  if not crm_private.is_service_backend() then
    raise exception 'calendar connection metadata is backend-only'
      using errcode = '42501';
  end if;

  if p_artist_id is null or p_is_enabled is null then
    raise exception 'calendar connection metadata is incomplete'
      using errcode = '22023';
  end if;

  perform crm_private.require_active_artist(p_artist_id);

  select a.slug
  into v_artist_slug
  from public.artists a
  where a.id = p_artist_id
    and a.is_active;

  if v_artist_slug is null then
    raise exception 'calendar artist is not active'
      using errcode = '55000';
  end if;

  if p_integration_key is distinct from ('google_calendar_' || v_artist_slug) then
    raise exception 'calendar integration key does not match artist route'
      using errcode = '22023';
  end if;

  v_external_account_label := lower(btrim(coalesce(p_external_account_label, '')));
  if v_external_account_label = ''
     or length(v_external_account_label) > 160
     or v_external_account_label !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
    raise exception 'calendar account label is invalid'
      using errcode = '22023';
  end if;

  select i.external_account_label, i.configuration
    into v_existing_label, v_existing_configuration
  from public.artist_integrations i
  where i.artist_id = p_artist_id
    and i.integration_type = 'calendar'::public.artist_integration_type
    and i.integration_key = 'google_calendar_' || v_artist_slug;

  v_calendar_id := nullif(btrim(coalesce(v_existing_configuration ->> 'calendar_id', '')), '');
  if (
    v_calendar_id is null
    or char_length(v_calendar_id) > 1024
    or v_calendar_id ~ '[[:space:][:cntrl:]]'
  ) then
    v_calendar_id := 'primary';
  end if;

  v_destination_event_label_id := lower(nullif(
    btrim(coalesce(v_existing_configuration ->> 'destination_event_label_id', '')),
    ''
  ));
  if v_destination_event_label_id is not null
     and v_destination_event_label_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    v_destination_event_label_id := null;
  end if;

  if v_existing_label is not null
     and lower(btrim(v_existing_label)) is distinct from v_external_account_label then
    raise exception 'calendar account is already bound to a different Google account'
      using errcode = '23505',
            detail = 'Disconnect and clear the recorded account before binding a different one.';
  end if;

  if exists (
    select 1
    from public.artist_integrations i
    where i.integration_type = 'calendar'::public.artist_integration_type
      and i.artist_id <> p_artist_id
      and lower(btrim(i.external_account_label)) = v_external_account_label
  ) then
    raise exception 'calendar account is already bound to another artist'
      using errcode = '23505';
  end if;

  v_presentation := crm_private.normalized_calendar_presentation(
    p_artist_id,
    v_existing_configuration -> 'presentation'
  );

  insert into public.artist_integrations (
    artist_id,
    integration_type,
    provider,
    integration_key,
    external_account_label,
    configuration,
    is_enabled
  ) values (
    p_artist_id,
    'calendar',
    'google',
    'google_calendar_' || v_artist_slug,
    v_external_account_label,
    jsonb_build_object(
      'calendar_id', v_calendar_id,
      'oauth_scope', 'calendar.events',
      'connection_mode', 'worker_oauth',
      'artist_slug', v_artist_slug,
      'presentation', v_presentation
    ) || case
      when v_destination_event_label_id is not null then
        jsonb_build_object('destination_event_label_id', v_destination_event_label_id)
      else '{}'::jsonb
    end,
    p_is_enabled
  )
  on conflict (artist_id, integration_type, integration_key) do update
    set provider = 'google',
        external_account_label = excluded.external_account_label,
        configuration = excluded.configuration,
        is_enabled = excluded.is_enabled,
        updated_at = now()
  returning id into v_integration_id;

  perform crm_private.log_artist_activity(
    p_artist_id,
    case
      when p_is_enabled then 'integration.calendar_connected'
      else 'integration.calendar_disconnected'
    end,
    'worker',
    null,
    null,
    null,
    null,
    null,
    null,
    jsonb_build_object(
      'integration_type', 'calendar',
      'provider', 'google',
      'integration_key', 'google_calendar_' || v_artist_slug,
      'is_enabled', p_is_enabled
    )
  );

  -- Reconnecting re-queues Time Off blocks that never reached Google, exactly
  -- as migration 0041 established. Losing this would silently drop the
  -- recovery path for every artist.
  if p_is_enabled then
    v_reconciled := crm_private.reconcile_artist_availability_calendar(p_artist_id);
  end if;

  -- Only records that a verified connect or a disconnect happened. Appointment
  -- jobs are requeued later, in bounded batches, by the recovery sweep.
  perform crm_private.request_calendar_oauth_recovery(p_artist_id, v_integration_id, p_is_enabled);

  return jsonb_build_object(
    'integration_id', v_integration_id,
    'artist_id', p_artist_id,
    'artist_slug', v_artist_slug,
    'provider', 'google',
    'integration_key', 'google_calendar_' || v_artist_slug,
    'is_enabled', p_is_enabled,
    'reconciled_availability_jobs', v_reconciled
  );
end;
$$;

revoke all on function public.set_calendar_connection_metadata(uuid,text,text,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.set_calendar_connection_metadata(uuid,text,text,boolean)
  to service_role;
