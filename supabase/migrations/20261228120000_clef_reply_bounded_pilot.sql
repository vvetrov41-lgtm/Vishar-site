-- #1639: a finite pilot the owner accepts without a proven account usage
-- reading, with at most US$0.10 of incremental spend at list price. Each attempt
-- now reserves the published context window, 65,536 input tokens (1,430
-- Neurons, about US$0.0157; Clef output is free), because a byte estimate is not
-- a vendor cap. Six attempts are about US$0.0944 and a seventh would pass the
-- ceiling, so six is the limit: no documented billing receipt exists to settle
-- any of it downward. At most 3 a UTC day, 7 days from the one first enable,
-- one source. That bounds this shadow, not the account's bill. Installed
-- disabled.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- The reservation of 20261227170000, unchanged except for that worst case.
create or replace function public.service_reserve_clef_reply_shadow(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  -- ceil(65536 published context tokens * 21818 per million).
  v_neurons constant integer := 1430;
  v_pilot crm_private.clef_reply_shadow_admission;
  v_lease_until timestamptz;
  v_window integer;
  v_event record;
  v_relationship text;
  v_hash text;
  v_day timestamptz;
  v_month timestamptz;
  v_turns jsonb;
  v_complete boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  -- A fixed snapshot would not see what committed while this one waited.
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status', 'off');
  end if;

  -- One reservation at a time, so no limit can be overrun. Nothing is read for
  -- the decision before the locks: the admissions and the job are then held
  -- until commit, so a change or a disable either is already visible here or
  -- waits for this reservation.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0));
  perform 1 from crm_private.conversation_reply_evidence_admission for share;
  perform 1 from crm_private.clef_reply_shadow_admission for share;
  select j.lease_until into v_lease_until from public.crm_agent_jobs j where j.id = p_job_id for share;
  select * into v_pilot from crm_private.clef_reply_shadow_pilot();
  if not found then
    return jsonb_build_object('status', 'off');
  end if;
  select * into v_event from crm_private.clef_reply_shadow_event(p_job_id, p_lease_token);
  if not found then
    return jsonb_build_object('status', 'ineligible');
  end if;
  v_hash := encode(sha256(convert_to(v_event.message_id::text, 'UTF8')), 'hex');
  if exists (select 1 from crm_private.clef_reply_shadow_budget_ledger l where l.event_hash = v_hash)
    or exists (select 1 from crm_private.clef_reply_shadow_evidence e where e.message_id = v_event.message_id) then
    return jsonb_build_object('status', 'replayed');
  end if;
  v_day := date_trunc('day', clock_timestamp() at time zone 'utc') at time zone 'utc';
  v_month := date_trunc('month', clock_timestamp() at time zone 'utc') at time zone 'utc';
  -- Counted across budget names: renaming a budget does not refill it.
  if exists (
    select 1 from (
      select count(*) filter (where l.reserved_at >= v_day) as day_calls,
        coalesce(sum(l.neurons) filter (where l.reserved_at >= v_day), 0) as day_neurons,
        count(*) as month_calls, coalesce(sum(l.neurons), 0) as month_neurons
      from crm_private.clef_reply_shadow_budget_ledger l where l.reserved_at >= v_month
    ) used
    where used.day_calls + 1 > v_pilot.daily_call_limit
      or used.day_neurons + v_neurons > v_pilot.daily_neuron_limit
      or used.month_calls + 1 > v_pilot.monthly_call_limit
      or used.month_neurons + v_neurons > v_pilot.monthly_neuron_limit
  ) then
    return jsonb_build_object('status', 'budget');
  end if;

  -- The last five text turns of this conversation. An unproven one is dropped,
  -- never replaced by an older one.
  select jsonb_agg(jsonb_build_object('speaker', x.speaker, 'text', x.text) order by x.at, x.id)
      filter (where x.proven),
    bool_and(x.proven)
  into v_turns, v_complete
  from (
    select n.id, n.at, n.speaker, n.text,
      n.id = v_event.message_id or (n.channel = v_event.channel and exists (
        select 1 from crm_private.communication_message_accounts a
        where a.message_id = n.id and a.integration_key = v_event.integration_key
          and a.client_id = v_event.job_client_id and a.artist_id = v_event.job_artist_id
          and a.conversation_id = v_event.conversation_id and a.channel = v_event.channel)) as proven
    from (
      select p.id, p.channel::text as channel, coalesce(p.provider_timestamp, p.created_at) as at,
        case p.direction when 'inbound' then 'client' else 'studio' end as speaker,
        case when p.id = v_event.message_id then p.body else left(p.body, 600) end as text
      from public.communication_messages p
      where p.conversation_id = v_event.conversation_id and p.artist_id = v_event.job_artist_id
        and p.message_type = 'text' and btrim(coalesce(p.body, '')) <> ''
        and (p.direction = 'inbound' or p.status in ('sent', 'delivered', 'read'))
        and coalesce(p.provider_timestamp, p.created_at) <= v_event.occurred_at
      order by (p.id = v_event.message_id) desc, coalesce(p.provider_timestamp, p.created_at) desc, p.id desc
      limit 5
    ) n
  ) x;

  -- Stated only when the records show it; anything between is unknown.
  v_relationship := case
    when exists (select 1 from public.projects p
        where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)
      or exists (select 1 from public.sessions s
        where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id)
      then 'known_client'
    when not exists (select 1 from public.communication_messages o
          join public.communication_conversations v on v.id = o.conversation_id
          where v.client_id = v_event.job_client_id and o.artist_id = v_event.job_artist_id
            and o.direction = 'outbound')
      and not exists (select 1 from public.email_messages e
          where e.client_id = v_event.job_client_id and e.artist_id = v_event.job_artist_id)
      and not exists (select 1 from crm_private.gmail_thread_contexts g
          where g.client_id = v_event.job_client_id and g.artist_id = v_event.job_artist_id)
      and not exists (select 1 from public.enquiries q
          where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id)
      then 'new_contact'
    else 'unknown' end;

  -- How long the caller may still wait before dispatching: never past the
  -- lease or the pilot's expiry. A disable after commit cannot recall a call.
  v_window := least(2000, floor(extract(epoch from
    (least(v_pilot.expires_at, v_lease_until) - clock_timestamp())) * 1000))::integer;
  if v_window <= 0 then
    return jsonb_build_object('status', 'off');
  end if;

  -- Spent before the provider is called and never returned.
  insert into crm_private.clef_reply_shadow_budget_ledger (event_hash, budget_identity, neurons)
  values (v_hash, v_pilot.budget_identity, v_neurons);
  insert into crm_private.clef_reply_shadow_evidence (
    message_id, job_id, artist_id, client_id, conversation_id, channel, integration_key,
    writer_since, writer_admitted_at, shadow_admitted_at, context_watermark, lease_token, relationship,
    context_complete
  ) values (
    v_event.message_id, p_job_id, v_event.job_artist_id, v_event.job_client_id, v_event.conversation_id,
    v_event.channel, v_event.integration_key, v_event.writer_since, v_event.writer_admitted_at,
    v_event.shadow_admitted_at, v_event.context_watermark, p_lease_token, v_relationship, v_complete
  );

  -- Text of this conversation only, no names or identifiers.
  return jsonb_build_object(
    'status', 'reserved',
    'message_id', v_event.message_id,
    'relationship', v_relationship,
    'context_complete', v_complete,
    'dispatch_within_ms', v_window,
    'has_upcoming_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'has_confirmed_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.status = 'confirmed' and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'turns', v_turns
  );
end;
$$;

create table crm_private.clef_reply_shadow_residual_admission (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  artist_id uuid,
  integration_key text,
  channel text,
  expires_at timestamptz,
  -- Set by the first enable. From then on only `enabled` can change.
  first_enabled_at timestamptz,
  check (not enabled or (artist_id is not null and integration_key is not null
    and channel is not null and expires_at is not null and first_enabled_at is not null))
);
alter table crm_private.clef_reply_shadow_residual_admission enable row level security;
revoke all on crm_private.clef_reply_shadow_residual_admission from public, anon, authenticated, service_role;
insert into crm_private.clef_reply_shadow_residual_admission default values;

create function crm_private.stamp_clef_reply_shadow_residual_admission()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.first_enabled_at := coalesce(old.first_enabled_at, case when new.enabled then clock_timestamp() end);
  if old.first_enabled_at is not null then
    if (new.artist_id, new.integration_key, new.channel, new.expires_at)
        is distinct from (old.artist_id, old.integration_key, old.channel, old.expires_at) then
      raise exception 'the admitted pilot scope and expiry do not change' using errcode = '23514';
    end if;
  elsif new.enabled and not coalesce(new.expires_at > new.first_enabled_at
      and new.expires_at <= new.first_enabled_at + interval '7 days', false) then
    raise exception 'the pilot ends at most 7 days after it was first enabled' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function crm_private.stamp_clef_reply_shadow_residual_admission() from public, anon, authenticated, service_role;
create trigger stamp_clef_reply_shadow_residual_admission
  before update on crm_private.clef_reply_shadow_residual_admission
  for each row execute function crm_private.stamp_clef_reply_shadow_residual_admission();
-- Removing the row would forget when the pilot began.
create trigger keep_clef_reply_shadow_residual_admission
  before delete or truncate on crm_private.clef_reply_shadow_residual_admission
  for each statement execute function crm_private.keep_clef_reply_shadow_budget();

create function public.service_reserve_clef_reply_shadow_residual(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_pilot crm_private.clef_reply_shadow_residual_admission;
  v_claim jsonb;
  v_left integer;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status', 'off');
  end if;
  -- The reservation's own serialization lock, taken first so the caps below are
  -- counted and spent as one step. A disable waits on the shared row lock.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0));
  select * into v_pilot from crm_private.clef_reply_shadow_residual_admission for share;
  if not found or not v_pilot.enabled or v_pilot.expires_at <= clock_timestamp() then
    return jsonb_build_object('status', 'off');
  end if;
  -- Every reservation ever counts, whichever path or budget name made it.
  if (select count(*) >= 6 or count(*) filter (where l.reserved_at >=
        date_trunc('day', clock_timestamp() at time zone 'utc') at time zone 'utc') >= 3
      from crm_private.clef_reply_shadow_budget_ledger l) then
    return jsonb_build_object('status', 'budget');
  end if;

  -- A block, so that refusing after the reservation also undoes its spend.
  begin
    v_claim := public.service_reserve_clef_reply_shadow(p_job_id, p_lease_token);
    if v_claim ->> 'status' <> 'reserved' then
      return v_claim;
    end if;
    v_left := floor(extract(epoch from (v_pilot.expires_at - clock_timestamp())) * 1000);
    if v_left <= 0 or not exists (
      select 1 from crm_private.clef_reply_shadow_evidence e
      where e.message_id = (v_claim ->> 'message_id')::uuid and e.artist_id = v_pilot.artist_id
        and e.integration_key = v_pilot.integration_key and e.channel = v_pilot.channel
    ) then
      raise exception using errcode = 'CL001';
    end if;
  exception when sqlstate 'CL001' then
    return jsonb_build_object('status', 'out_of_scope');
  end;
  return jsonb_set(v_claim, '{dispatch_within_ms}', to_jsonb(least((v_claim ->> 'dispatch_within_ms')::integer, v_left)));
end;
$$;
revoke all on function public.service_reserve_clef_reply_shadow_residual(uuid, uuid) from public, anon, authenticated;
grant execute on function public.service_reserve_clef_reply_shadow_residual(uuid, uuid) to service_role;
