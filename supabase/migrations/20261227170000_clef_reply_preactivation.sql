-- #1639: two preactivation gates for the dormant Clef 2 shadow.
--
-- 1. A message is asked about, or sent as context, only with positive recorded
--    provenance. Ingestion already records the account of a new message; this
--    also records the client, artist, conversation and channel it had then. The
--    current message needs all of them or there is no candidate; an earlier turn
--    missing one is omitted and the context is marked incomplete. No backfill,
--    so CRM sends, older history and messages that arrived before their
--    conversation was linked never qualify.
-- 2. A reservation spends a durable day and month budget of calls and worst-case
--    Neurons. The ledger has no foreign key, so no erase gives the budget back.
--
-- Off as installed. Needs 20261227160000. Rollback: set daily_call_limit to 0.
-- Never delete ledger rows.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table crm_private.communication_message_accounts
  add column client_id uuid,
  add column artist_id uuid,
  add column conversation_id uuid,
  add column channel text;

create function crm_private.stamp_communication_message_client()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  -- Whatever the caller sent, the values are the message's and its
  -- conversation's at this moment.
  select c.client_id, m.artist_id, m.conversation_id, m.channel::text
    into new.client_id, new.artist_id, new.conversation_id, new.channel
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
  where m.id = new.message_id;
  return new;
end;
$$;
revoke all on function crm_private.stamp_communication_message_client() from public, anon, authenticated, service_role;
create trigger stamp_communication_message_client
  before insert on crm_private.communication_message_accounts
  for each row execute function crm_private.stamp_communication_message_client();

create function crm_private.keep_communication_message_account()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'recorded message provenance does not change' using errcode = '55000';
end;
$$;
revoke all on function crm_private.keep_communication_message_account() from public, anon, authenticated, service_role;
create trigger keep_communication_message_account
  before update on crm_private.communication_message_accounts
  for each row execute function crm_private.keep_communication_message_account();

-- The pilot admission: every limit, a named budget and an expiry within 14 days
-- of the last change, or nothing runs.
alter table crm_private.clef_reply_shadow_admission
  add column budget_identity text check (budget_identity ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  add column daily_neuron_limit integer not null default 0 check (daily_neuron_limit between 0 and 5000),
  add column monthly_call_limit integer not null default 0 check (monthly_call_limit between 0 and 400),
  add column monthly_neuron_limit integer not null default 0 check (monthly_neuron_limit between 0 and 155000),
  add column expires_at timestamptz;

create or replace function crm_private.stamp_clef_reply_shadow_admission()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.admitted_at := case
    when new.daily_call_limit = 0 then null
    when (new.daily_call_limit, new.daily_neuron_limit, new.monthly_call_limit, new.monthly_neuron_limit,
          new.budget_identity, new.expires_at)
      is distinct from (old.daily_call_limit, old.daily_neuron_limit, old.monthly_call_limit,
          old.monthly_neuron_limit, old.budget_identity, old.expires_at)
      then clock_timestamp()
    else old.admitted_at end;
  return new;
end;
$$;

create function crm_private.clef_reply_shadow_pilot()
returns setof crm_private.clef_reply_shadow_admission
language sql
volatile
set search_path = pg_catalog, crm_private
as $$
  select * from crm_private.clef_reply_shadow_admission s
  where s.daily_call_limit > 0 and s.daily_neuron_limit > 0
    and s.monthly_call_limit > 0 and s.monthly_neuron_limit > 0
    and s.budget_identity is not null
    and s.expires_at > clock_timestamp() and s.expires_at <= s.admitted_at + interval '14 days';
$$;
revoke all on function crm_private.clef_reply_shadow_pilot() from public, anon, authenticated, service_role;

create table crm_private.clef_reply_shadow_budget_ledger (
  -- SHA-256 of the message id: one reservation per event, ever.
  event_hash text primary key check (event_hash ~ '^[a-f0-9]{64}$'),
  budget_identity text not null,
  reserved_at timestamptz not null default clock_timestamp(),
  neurons integer not null check (neurons > 0)
);
create index clef_reply_shadow_budget_ledger_reserved_at
  on crm_private.clef_reply_shadow_budget_ledger (reserved_at);
alter table crm_private.clef_reply_shadow_budget_ledger enable row level security;
revoke all on crm_private.clef_reply_shadow_budget_ledger from public, anon, authenticated, service_role;

create function crm_private.keep_clef_reply_shadow_budget()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'the budget ledger is append-only' using errcode = '55000';
end;
$$;
revoke all on function crm_private.keep_clef_reply_shadow_budget() from public, anon, authenticated, service_role;
create trigger keep_clef_reply_shadow_budget
  before update or delete or truncate on crm_private.clef_reply_shadow_budget_ledger
  for each statement execute function crm_private.keep_clef_reply_shadow_budget();

alter table crm_private.clef_reply_shadow_evidence add column context_complete boolean not null default false;

create or replace function crm_private.clef_reply_shadow_event(p_job_id uuid, p_lease_token uuid)
returns table (
  message_id uuid, job_artist_id uuid, job_client_id uuid, conversation_id uuid, channel text,
  integration_key text, writer_since timestamptz, writer_admitted_at timestamptz,
  shadow_admitted_at timestamptz, context_watermark text, occurred_at timestamptz, body text
)
language sql
volatile
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select m.id, j.artist_id, j.client_id, c.id, c.channel::text, c.integration_key,
    w.writer_since, w.writer_admitted_at, s.admitted_at, j.snapshot_hash,
    coalesce(m.provider_timestamp, m.created_at), m.body
  from public.crm_agent_jobs j
  join crm_private.conversation_reply_evidence_admission w
    on w.writer_since is not null and j.created_at >= greatest(w.writer_since, w.writer_admitted_at)
  join crm_private.clef_reply_shadow_pilot() s on j.created_at >= s.admitted_at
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

create or replace function public.service_reserve_clef_reply_shadow(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  -- ceil((16384 request bytes + 1024 margin) * 21818 per million).
  v_neurons constant integer := 380;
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

create or replace function public.service_record_clef_reply_shadow(
  p_job_id uuid, p_lease_token uuid, p_message_id uuid, p_model text, p_contract text,
  p_reply_state text, p_reply_status text, p_enquiry_state text, p_enquiry_status text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_status text;
  v_complete boolean;
  v_hold_reply boolean;
  v_hold_enquiry boolean;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  select case when exists (
    select 1 from crm_private.clef_reply_shadow_event(p_job_id, p_lease_token) v
    where (v.message_id, v.job_artist_id, v.job_client_id, v.conversation_id, v.channel, v.integration_key,
        v.writer_since, v.writer_admitted_at, v.shadow_admitted_at, v.context_watermark)
      = (e.message_id, e.artist_id, e.client_id, e.conversation_id, e.channel, e.integration_key,
        e.writer_since, e.writer_admitted_at, e.shadow_admitted_at, e.context_watermark)
  ) then 'recorded' else 'stale' end, e.context_complete
  into v_status, v_complete
  from crm_private.clef_reply_shadow_evidence e
  where e.message_id = p_message_id and e.job_id = p_job_id and e.lease_token = p_lease_token
    and e.status = 'reserved'
  for update;
  if not found then
    return jsonb_build_object('status', 'not_reserved');
  end if;

  -- With turns missing, nothing is read as closed or routine.
  v_hold_reply := not v_complete and p_reply_state is not distinct from 'no_reply_needed';
  v_hold_enquiry := not v_complete and (p_enquiry_state is not distinct from 'no_new_enquiry'
    or (p_enquiry_state is not distinct from 'existing_request' and p_enquiry_status is distinct from 'server_rule'));
  update crm_private.clef_reply_shadow_evidence
  set status = v_status,
      recorded_at = clock_timestamp(),
      model = p_model,
      contract = p_contract,
      reply_state = case when v_status = 'recorded' then case when v_hold_reply then 'unclear' else p_reply_state end end,
      reply_status = case when v_status = 'recorded' then case when v_hold_reply then 'server_rule' else p_reply_status end end,
      enquiry_state = case when v_status = 'recorded' then case when v_hold_enquiry then 'review' else p_enquiry_state end end,
      enquiry_status = case when v_status = 'recorded' then case when v_hold_enquiry then 'server_rule' else p_enquiry_status end end
  where message_id = p_message_id;
  return jsonb_build_object('status', v_status);
end;
$$;
