-- #1639: a second, separate Clef 2 shadow trial: at most 3 attempts in its whole
-- life, within 48 hours of its one enable, for one artist, integration and
-- channel. Each attempt reserves 1,430 Neurons before the call, 4,290 at most
-- (about US$0.047 at list price). That bounds this trial, not the account's bill.
--
-- Installed disabled, with its own admission, ledger and RPCs. The consumed
-- pilot, its admissions, ledger and evidence are not read for budget, changed or
-- reset; its ledger is read only so that no message is ever asked about twice.
--
-- Instagram only: the database names no current account for a WhatsApp
-- integration, so a late message of a previous account could not be told apart.
--
-- The enable pins one provider account by the fingerprint the Worker recorded for
-- it. A message qualifies only if it arrived after the enable, the current writer
-- job holds its live claim, and it is a readable turn proven to be on that account.
-- Observation only: nothing reads the result. No card, reply, send or reminder.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.clef_reply_trial_admission (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  artist_id uuid,
  integration_key text,
  channel text check (channel = 'instagram'),
  -- Copied by the operator from recorded account evidence, never typed from an id.
  account_fingerprint text check (account_fingerprint ~ '^[0-9a-f]{64}$'),
  -- The integration row as it was at the enable.
  integration_id uuid,
  -- Both set by the database at the first enable.
  first_enabled_at timestamptz,
  expires_at timestamptz,
  -- Disabling is final.
  stopped_at timestamptz,
  check (not enabled or (artist_id is not null and integration_key is not null and channel is not null
    and account_fingerprint is not null and integration_id is not null
    and first_enabled_at is not null and expires_at is not null and stopped_at is null))
);
alter table crm_private.clef_reply_trial_admission enable row level security;
revoke all on crm_private.clef_reply_trial_admission from public, anon, authenticated, service_role;
insert into crm_private.clef_reply_trial_admission default values;

-- Whether the pinned account still is the one behind that enabled integration:
-- the account the integration is configured with now, with nothing newer or
-- later recorded for another. WhatsApp has no configured account id, so it
-- never holds.
create function crm_private.clef_reply_trial_account_holds(
  p_integration_id uuid, p_artist_id uuid, p_integration_key text, p_channel text,
  p_fingerprint text, p_since timestamptz
) returns boolean
language sql
volatile
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select exists (select 1 from public.artist_integrations i
      where i.id = p_integration_id and i.artist_id = p_artist_id and i.integration_key = p_integration_key
        and i.integration_type::text = p_channel and i.is_enabled
        and p_channel = 'instagram' and coalesce(p_fingerprint = encode(sha256(convert_to(
          'vishar-provider-account:v1:instagram:' || (i.configuration ->> 'instagram_user_id'), 'UTF8')), 'hex'), false))
    and coalesce((select e.account_fingerprint = p_fingerprint from crm_private.communication_account_evidence e
      where e.artist_id = p_artist_id and e.integration_key = p_integration_key and e.channel = p_channel
      order by e.recorded_at desc limit 1), false)
    and not exists (select 1 from crm_private.communication_account_evidence e
      where e.artist_id = p_artist_id and e.integration_key = p_integration_key and e.channel = p_channel
        and e.account_fingerprint <> p_fingerprint and e.recorded_at >= p_since);
$$;
revoke all on function crm_private.clef_reply_trial_account_holds(uuid, uuid, text, text, text, timestamptz)
  from public, anon, authenticated, service_role;

create function crm_private.stamp_clef_reply_trial_admission()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if old.first_enabled_at is null then
    new.stopped_at := null;
    if not new.enabled then
      new.first_enabled_at := null;
      new.expires_at := null;
      new.integration_id := null;
      return new;
    end if;
    select i.id into new.integration_id from public.artist_integrations i
    where i.artist_id = new.artist_id and i.integration_key = new.integration_key
      and i.integration_type::text = new.channel and i.is_enabled;
    if not crm_private.clef_reply_trial_account_holds(new.integration_id, new.artist_id, new.integration_key,
        new.channel, new.account_fingerprint, clock_timestamp()) then
      raise exception 'the trial needs one enabled integration and the recorded current account behind it'
        using errcode = '23514';
    end if;
    new.first_enabled_at := clock_timestamp();
    new.expires_at := new.first_enabled_at + interval '48 hours';
    return new;
  end if;
  if (new.artist_id, new.integration_key, new.channel, new.account_fingerprint, new.integration_id,
        new.first_enabled_at, new.expires_at)
      is distinct from (old.artist_id, old.integration_key, old.channel, old.account_fingerprint, old.integration_id,
        old.first_enabled_at, old.expires_at) then
    raise exception 'the trial scope and window do not change' using errcode = '23514';
  end if;
  if new.enabled and not old.enabled then
    raise exception 'a stopped trial does not start again' using errcode = '23514';
  end if;
  new.stopped_at := coalesce(old.stopped_at, case when not new.enabled then clock_timestamp() end);
  return new;
end;
$$;
revoke all on function crm_private.stamp_clef_reply_trial_admission() from public, anon, authenticated, service_role;
create trigger stamp_clef_reply_trial_admission
  before update on crm_private.clef_reply_trial_admission
  for each row execute function crm_private.stamp_clef_reply_trial_admission();
-- Removing the row would forget that the trial ran.
create trigger keep_clef_reply_trial_admission
  before delete or truncate on crm_private.clef_reply_trial_admission
  for each statement execute function crm_private.keep_clef_reply_shadow_budget();

-- The ledger and the result in one row. No artist, client, conversation or
-- message identifier and no foreign key: an erase gives no attempt back.
create table crm_private.clef_reply_trial_attempts (
  slot smallint primary key check (slot between 1 and 3),
  event_hash text not null unique check (event_hash ~ '^[a-f0-9]{64}$'),
  neurons integer not null default 1430 check (neurons = 1430),
  reserved_at timestamptz not null default clock_timestamp(),
  job_id uuid not null,
  lease_token uuid not null,
  context_watermark text not null check (context_watermark ~ '^[a-f0-9]{64}$'),
  relationship text not null check (relationship in ('new_contact', 'known_client', 'existing_enquiry', 'unknown')),
  context_complete boolean not null,
  recorded_at timestamptz,
  status text not null default 'reserved' check (status in ('reserved', 'recorded', 'stale')),
  model text check (model = '@cf/cloudflare/clef-2'),
  contract text check (contract ~ '^[a-z0-9][a-z0-9_.-]{0,47}$'),
  reply_state text check (reply_state in ('reply_required', 'no_reply_needed', 'unclear')),
  reply_status text check (reply_status in ('classified', 'abstained', 'invalid', 'server_rule')),
  enquiry_state text check (enquiry_state in
    ('new_enquiry', 'existing_request', 'potential_enquiry', 'no_new_enquiry', 'review')),
  enquiry_status text check (enquiry_status in ('classified', 'abstained', 'invalid', 'upstream_unknown', 'server_rule')),
  check (status = 'recorded' or (reply_state is null and enquiry_state is null))
);
alter table crm_private.clef_reply_trial_attempts enable row level security;
revoke all on crm_private.clef_reply_trial_attempts from public, anon, authenticated, service_role;

create function crm_private.keep_clef_reply_trial_attempt()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  -- One completion of a reserved row; what was reserved never changes.
  if tg_op = 'UPDATE' then
    if old.status = 'reserved' and new.status <> 'reserved'
        and (new.slot, new.event_hash, new.neurons, new.reserved_at, new.job_id, new.lease_token,
          new.context_watermark, new.relationship, new.context_complete)
        = (old.slot, old.event_hash, old.neurons, old.reserved_at, old.job_id, old.lease_token,
          old.context_watermark, old.relationship, old.context_complete) then
      return new;
    end if;
  end if;
  raise exception 'trial attempts are append-only' using errcode = '55000';
end;
$$;
revoke all on function crm_private.keep_clef_reply_trial_attempt() from public, anon, authenticated, service_role;
create trigger keep_clef_reply_trial_attempt
  before update or delete on crm_private.clef_reply_trial_attempts
  for each row execute function crm_private.keep_clef_reply_trial_attempt();
create trigger keep_clef_reply_trial_attempts
  before truncate on crm_private.clef_reply_trial_attempts
  for each statement execute function crm_private.keep_clef_reply_trial_attempt();

-- How often the running trial was asked and what it answered. Counts only.
create table crm_private.clef_reply_trial_outcomes (
  outcome text primary key check (outcome in
    ('reserved', 'ineligible', 'out_of_scope', 'account_changed', 'no_account_evidence', 'unproven_turn',
     'replayed', 'budget')),
  calls bigint not null default 0
);
alter table crm_private.clef_reply_trial_outcomes enable row level security;
revoke all on crm_private.clef_reply_trial_outcomes from public, anon, authenticated, service_role;

create function crm_private.clef_reply_trial_answer(p_outcome text)
returns jsonb
language sql
volatile
security definer
set search_path = pg_catalog, crm_private
as $$
  insert into crm_private.clef_reply_trial_outcomes as o (outcome, calls) values (p_outcome, 1)
  on conflict (outcome) do update set calls = o.calls + 1;
  select jsonb_build_object('status', p_outcome);
$$;
revoke all on function crm_private.clef_reply_trial_answer(text) from public, anon, authenticated, service_role;

-- The exact live claim of this job: the same identity rules as the first shadow,
-- without its admissions.
create function crm_private.clef_reply_trial_event(p_job_id uuid, p_lease_token uuid)
returns table (
  message_id uuid, job_artist_id uuid, job_client_id uuid, conversation_id uuid, channel text,
  integration_key text, context_watermark text, occurred_at timestamptz, received_at timestamptz,
  job_created_at timestamptz, lease_until timestamptz, provider_message_id text, body text
)
language sql
volatile
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select m.id, j.artist_id, j.client_id, c.id, c.channel::text, c.integration_key, j.snapshot_hash,
    coalesce(m.provider_timestamp, m.created_at), m.created_at, j.created_at, j.lease_until, m.provider_message_id,
    m.body
  from public.crm_agent_jobs j
  join crm_private.conversation_reply_evidence_admission w
    on w.writer_since is not null and j.created_at >= greatest(w.writer_since, w.writer_admitted_at)
  join crm_private.conversation_reply_evidence_claim k on k.job_id = j.id
  join public.communication_messages m on m.id = k.message_id and m.artist_id = j.artist_id
  join public.communication_conversations c
    on c.id = m.conversation_id and c.id = k.conversation_id and c.artist_id = j.artist_id
    and c.client_id = j.client_id and c.channel = m.channel
    and c.channel::text = k.channel and c.integration_key = k.integration_key
  join crm_private.communication_message_accounts a
    on a.message_id = m.id and a.integration_key = c.integration_key and a.client_id = j.client_id
    and a.artist_id = j.artist_id and a.conversation_id = c.id and a.channel = c.channel::text
  where j.id = p_job_id and j.job_type = 'refresh_client_ai_state'
    and j.status = 'processing' and j.lease_token = p_lease_token and j.lease_until > clock_timestamp()
    and j.snapshot_hash is not distinct from crm_private.client_ai_watermark(j.artist_id, j.client_id)
    and m.direction = 'inbound' and m.origin = 'contact' and m.message_type = 'text'
    and btrim(coalesce(m.body, '')) <> '' and char_length(m.body) <= 2000
    and coalesce(m.provider_timestamp, m.created_at) =
      (select f.last_inbound_at from crm_private.attention_comm_facts(j.artist_id, j.client_id) f)
    and (select count(*) from crm_private.client_timeline_items(j.artist_id, j.client_id) t
      where t.occurred_at = coalesce(m.provider_timestamp, m.created_at)
        and t.source in ('communication', 'email', 'gmail', 'gmail_thread', 'enquiry')) = 1;
$$;
revoke all on function crm_private.clef_reply_trial_event(uuid, uuid) from public, anon, authenticated, service_role;

create function public.service_reserve_clef_reply_shadow_trial(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_trial crm_private.clef_reply_trial_admission;
  v_event record;
  v_hash text;
  v_used integer;
  v_turns jsonb;
  v_complete boolean;
  v_proven boolean;
  v_relationship text;
  v_window integer;
  v_upcoming boolean;
  v_confirmed boolean;
  v_pending boolean;
  v_deposit boolean;
  v_follow_up boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    return jsonb_build_object('status', 'off');
  end if;

  -- One reservation at a time. A STOP waits on the shared row lock, so it either
  -- is visible here or takes effect after this reservation.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-trial', 0));
  perform 1 from crm_private.conversation_reply_evidence_admission for share;
  select * into v_trial from crm_private.clef_reply_trial_admission for share;
  if not found or not v_trial.enabled or v_trial.expires_at <= clock_timestamp() then
    return jsonb_build_object('status', 'off');
  end if;
  perform 1 from public.crm_agent_jobs j where j.id = p_job_id for share;

  select * into v_event from crm_private.clef_reply_trial_event(p_job_id, p_lease_token);
  if not found then
    return crm_private.clef_reply_trial_answer('ineligible');
  end if;
  -- New and in scope: received and dated after the enable, never a replay.
  if (v_event.job_artist_id, v_event.integration_key, v_event.channel)
      is distinct from (v_trial.artist_id, v_trial.integration_key, v_trial.channel)
    or v_event.received_at < v_trial.first_enabled_at or v_event.occurred_at < v_trial.first_enabled_at
    or v_event.job_created_at < v_trial.first_enabled_at then
    return crm_private.clef_reply_trial_answer('out_of_scope');
  end if;
  perform 1 from public.artist_integrations i where i.id = v_trial.integration_id for share;
  if not crm_private.clef_reply_trial_account_holds(v_trial.integration_id, v_trial.artist_id,
      v_trial.integration_key, v_trial.channel, v_trial.account_fingerprint, v_trial.first_enabled_at) then
    return crm_private.clef_reply_trial_answer('account_changed');
  end if;
  if not exists (select 1 from crm_private.communication_account_evidence e
      where e.message_id = v_event.message_id and e.provider_message_id = v_event.provider_message_id
        and e.artist_id = v_event.job_artist_id and e.client_id = v_event.job_client_id
        and e.conversation_id = v_event.conversation_id and e.channel = v_event.channel
        and e.integration_key = v_event.integration_key and e.recorded_at >= v_trial.first_enabled_at
        and e.account_fingerprint = v_trial.account_fingerprint) then
    return crm_private.clef_reply_trial_answer('no_account_evidence');
  end if;
  v_hash := encode(sha256(convert_to(v_event.message_id::text, 'UTF8')), 'hex');
  if exists (select 1 from crm_private.clef_reply_trial_attempts t where t.event_hash = v_hash)
    or exists (select 1 from crm_private.clef_reply_shadow_budget_ledger l where l.event_hash = v_hash) then
    return crm_private.clef_reply_trial_answer('replayed');
  end if;
  select count(*) into v_used from crm_private.clef_reply_trial_attempts;
  if v_used >= 3 then
    return crm_private.clef_reply_trial_answer('budget');
  end if;

  select t.turns, t.complete, t.current_proven into v_turns, v_complete, v_proven
  from crm_private.clef_reply_turns(v_event.message_id, v_event.occurred_at, v_event.job_client_id,
    v_event.job_artist_id, v_event.conversation_id, v_event.channel, v_event.integration_key) t;
  -- The newest supplied turn must be this very message, whole and proven.
  if v_proven is not true or v_turns -> -1 ->> 'speaker' is distinct from 'client'
    or v_turns -> -1 ->> 'text' is distinct from v_event.body then
    return crm_private.clef_reply_trial_answer('unproven_turn');
  end if;

  v_upcoming := exists (select 1 from public.sessions s
    where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
      and s.cancelled_at is null and s.start_at > clock_timestamp());
  v_confirmed := exists (select 1 from public.sessions s
    where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
      and s.status = 'confirmed' and s.cancelled_at is null and s.start_at > clock_timestamp());
  v_pending := exists (select 1 from public.sessions s
    where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
      and s.status in ('draft', 'proposed') and s.cancelled_at is null and s.start_at > clock_timestamp());
  v_deposit := exists (select 1 from public.projects p
      where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id
        and p.deposit_status = 'requested' and p.status not in ('completed', 'cancelled'))
    or exists (select 1 from public.payment_requests r
      where r.client_id = v_event.job_client_id and r.artist_id = v_event.job_artist_id
        and r.status in ('pending', 'partially_paid')
        and (r.expires_at is null or r.expires_at > clock_timestamp()))
    or exists (select 1 from public.enquiries q
      where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id
        and q.status = 'deposit_requested' and q.archived_at is null);
  v_follow_up := exists (select 1 from public.follow_ups f
    where f.artist_id = v_event.job_artist_id and f.status = 'open'
      and (f.client_id = v_event.job_client_id
        or f.enquiry_id in (select q.id from public.enquiries q
          where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id)
        or f.project_id in (select p.id from public.projects p
          where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)));

  -- Stated only when the records show it; anything between is unknown.
  v_relationship := case
    when exists (select 1 from public.projects p
        where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)
      or exists (select 1 from public.sessions s
        where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id)
      then 'known_client'
    when exists (select 1 from public.enquiries q
        where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id
          and q.status not in ('declined', 'converted', 'closed') and q.archived_at is null)
      then 'existing_enquiry'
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

  v_window := least(2000, floor(extract(epoch from
    (least(v_trial.expires_at, v_event.lease_until) - clock_timestamp())) * 1000))::integer;
  if v_window <= 0 then
    return jsonb_build_object('status', 'off');
  end if;

  -- Spent before the provider is called and never returned.
  insert into crm_private.clef_reply_trial_attempts
    (slot, event_hash, job_id, lease_token, context_watermark, relationship, context_complete)
  values (v_used + 1, v_hash, p_job_id, p_lease_token, v_event.context_watermark, v_relationship, v_complete);
  perform crm_private.clef_reply_trial_answer('reserved');

  -- Text of this conversation only, no names or identifiers beyond the message id.
  return jsonb_build_object(
    'status', 'reserved',
    'message_id', v_event.message_id,
    'relationship', v_relationship,
    'context_complete', v_complete,
    'dispatch_within_ms', v_window,
    'has_upcoming_booking', v_upcoming,
    'has_confirmed_booking', v_confirmed,
    'deposit_outstanding', v_deposit,
    'has_pending_booking', v_pending,
    'has_open_follow_up', v_follow_up,
    'turns', v_turns
  );
end;
$$;

create function public.service_record_clef_reply_shadow_trial(
  p_job_id uuid, p_lease_token uuid, p_message_id uuid, p_model text, p_contract text,
  p_reply_state text, p_reply_status text, p_enquiry_state text, p_enquiry_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_row crm_private.clef_reply_trial_attempts;
  v_status text;
  v_open boolean;
  v_trial crm_private.clef_reply_trial_admission;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  -- A STOP or a rebind is either visible here or waits for this record.
  select * into v_trial from crm_private.clef_reply_trial_admission for share;
  perform 1 from public.artist_integrations i where i.id = v_trial.integration_id for share;
  select * into v_row from crm_private.clef_reply_trial_attempts t
  where t.event_hash = encode(sha256(convert_to(p_message_id::text, 'UTF8')), 'hex')
    and t.job_id = p_job_id and t.lease_token = p_lease_token and t.status = 'reserved'
  for update;
  if not found then
    return jsonb_build_object('status', 'not_reserved');
  end if;
  -- The attempt stays spent. Its answer counts only while everything it was
  -- admitted under still holds: the running trial, the account, lease and context.
  v_status := case when v_trial.enabled and v_trial.expires_at > clock_timestamp()
    and crm_private.clef_reply_trial_account_holds(v_trial.integration_id, v_trial.artist_id,
      v_trial.integration_key, v_trial.channel, v_trial.account_fingerprint, v_trial.first_enabled_at)
    and exists (
      select 1 from crm_private.clef_reply_trial_event(p_job_id, p_lease_token) v
      where v.message_id = p_message_id and v.context_watermark = v_row.context_watermark
    ) then 'recorded' else 'stale' end;
  -- Fail open: without a proven relationship and whole context nothing may say
  -- that no reply is needed or that there is no enquiry.
  v_open := v_row.relationship = 'unknown' or not v_row.context_complete;

  update crm_private.clef_reply_trial_attempts
  set status = v_status,
      recorded_at = clock_timestamp(),
      model = p_model,
      contract = p_contract,
      reply_state = case when v_status <> 'recorded' then null
        when v_open and p_reply_state = 'no_reply_needed' then 'unclear' else p_reply_state end,
      reply_status = case when v_status <> 'recorded' then null
        when v_open and p_reply_state = 'no_reply_needed' then 'abstained' else p_reply_status end,
      enquiry_state = case when v_status <> 'recorded' then null
        when v_open and p_enquiry_state = 'no_new_enquiry' then 'review' else p_enquiry_state end,
      enquiry_status = case when v_status <> 'recorded' then null
        when v_open and p_enquiry_state = 'no_new_enquiry' then 'abstained' else p_enquiry_status end
  where slot = v_row.slot;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.service_reserve_clef_reply_shadow_trial(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.service_record_clef_reply_shadow_trial(uuid, uuid, uuid, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_reserve_clef_reply_shadow_trial(uuid, uuid) to service_role;
grant execute on function public.service_record_clef_reply_shadow_trial(uuid, uuid, uuid, text, text, text, text, text, text)
  to service_role;

-- For an operator reading as the database owner: counts only, no identifiers,
-- text or times of single messages.
create function crm_private.clef_reply_trial_report()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select jsonb_build_object(
    'enabled', a.enabled and a.expires_at > clock_timestamp(),
    'first_enabled_at', a.first_enabled_at, 'expires_at', a.expires_at, 'stopped_at', a.stopped_at,
    -- Source: inbound messages in scope that carried an account since the enable.
    'source_messages_with_account', (select count(*) from crm_private.communication_account_evidence e
      join public.communication_messages m on m.id = e.message_id
      where e.artist_id = a.artist_id and e.integration_key = a.integration_key and e.channel = a.channel
        and e.account_fingerprint = a.account_fingerprint
        and m.direction = 'inbound' and e.recorded_at >= a.first_enabled_at),
    'eligibility', coalesce((select jsonb_object_agg(o.outcome, o.calls) from crm_private.clef_reply_trial_outcomes o), '{}'::jsonb),
    'attempts', (select count(*) from crm_private.clef_reply_trial_attempts),
    'neurons', (select coalesce(sum(t.neurons), 0) from crm_private.clef_reply_trial_attempts t),
    'decisions', coalesce((select jsonb_agg(to_jsonb(d)) from (
      select t.status, t.relationship, t.context_complete, t.reply_state, t.reply_status,
        t.enquiry_state, t.enquiry_status, count(*) as attempts
      from crm_private.clef_reply_trial_attempts t
      group by 1, 2, 3, 4, 5, 6, 7 order by 1, 2, 3, 4, 5, 6, 7) d), '[]'::jsonb)
  )
  from crm_private.clef_reply_trial_admission a;
$$;
revoke all on function crm_private.clef_reply_trial_report() from public, anon, authenticated, service_role;
