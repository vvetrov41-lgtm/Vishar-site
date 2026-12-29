-- #1639: the context the Clef shadow needs, found blocking by the bounded pilot
-- (6 of 6 relationships unknown, 4 of 6 contexts incomplete).
--
-- 1. A CRM send records its integration_key at lease and intent, and the
--    acknowledgement keeps it as the message's provenance.
-- 2. integration_key names a binding, not a provider account. The Worker sends a
--    domain-separated SHA256 of the account it actually saw: the phone_number_id
--    or professional account of a verified webhook entry, or the one in the send
--    endpoint. It is private, append-only and never leaves the database.
-- 3. The reservation recognises a client with only an open enquiry, supplies
--    proven turns of one account out of the newest five, and states open
--    booking, deposit and follow-up facts without amounts.
--
-- Nothing is backfilled and the old RPCs keep their signatures. Changes no
-- admission: everything stays disabled and the pilot's six calls stay spent.
-- Apply before the matching Worker.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.communication_send_accounts (
  outbox_id uuid primary key references public.integration_outbox(id) on delete cascade,
  -- The lease and the message as they were claimed.
  worker_id text not null,
  leased_at timestamptz not null,
  message_id uuid not null,
  artist_id uuid not null,
  client_id uuid,
  conversation_id uuid not null,
  channel text not null,
  integration_key text not null,
  -- Set when the send intent is recorded for that same lease and message.
  intent_at timestamptz
);
alter table crm_private.communication_send_accounts enable row level security;
revoke all on crm_private.communication_send_accounts from public, anon, authenticated, service_role;

-- Whether the claimed message still is what was claimed: same artist, client,
-- conversation, channel and key.
create function crm_private.communication_send_tuple_holds(p_send crm_private.communication_send_accounts)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select exists (
    select 1 from public.communication_messages m
    join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
    where m.id = p_send.message_id and m.artist_id = p_send.artist_id
      and m.channel::text = p_send.channel and c.id = p_send.conversation_id
      and c.client_id is not distinct from p_send.client_id and c.integration_key = p_send.integration_key);
$$;
revoke all on function crm_private.communication_send_tuple_holds(crm_private.communication_send_accounts) from public, anon, authenticated, service_role;

-- The Worker checks its signed route against the account the claim returned, so
-- that is the one snapshotted. If anything moved before the intent, nothing is proven.
create function crm_private.record_communication_send_account()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if new.provider_send_started_at is null then
    if new.status = 'leased' and (old.status is distinct from 'leased' or new.leased_at is distinct from old.leased_at
        or new.leased_by is distinct from old.leased_by) then
      delete from crm_private.communication_send_accounts where outbox_id = new.id;
      insert into crm_private.communication_send_accounts
        (outbox_id, worker_id, leased_at, message_id, artist_id, client_id, conversation_id, channel, integration_key)
      select new.id, new.leased_by, new.leased_at, m.id, m.artist_id, c.client_id, c.id, m.channel::text, c.integration_key
      from public.communication_messages m
      join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
      where m.id = new.communication_message_id and m.artist_id = new.artist_id;
    end if;
  elsif old.provider_send_started_at is null then
    update crm_private.communication_send_accounts s set intent_at = clock_timestamp()
      where s.outbox_id = new.id and s.worker_id = new.leased_by and s.leased_at = new.leased_at
        and s.message_id = new.communication_message_id and new.lease_expires_at > clock_timestamp()
        and crm_private.communication_send_tuple_holds(s);
    if not found then
      delete from crm_private.communication_send_accounts where outbox_id = new.id;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function crm_private.record_communication_send_account() from public, anon, authenticated, service_role;
create trigger record_communication_send_account
  after update on public.integration_outbox
  for each row when (new.kind in ('whatsapp_message', 'instagram_message'))
  execute function crm_private.record_communication_send_account();

-- Written before the acknowledgement folds an early echo away, so the echo's own
-- account is still there to disagree.
do $migration$
declare
  v_definition text := pg_get_functiondef(
    'public.record_communication_outbox_result(uuid,text,boolean,text,text)'::regprocedure);
  v_old constant text := 'delete from public.communication_messages e';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'Expected exactly one fragment in the acknowledgement';
  end if;
  execute replace(v_definition, v_old, $new$insert into crm_private.communication_message_accounts (message_id, integration_key)
    select v_job.communication_message_id, s.integration_key
    from crm_private.communication_send_accounts s
    where s.outbox_id = p_outbox_id and s.intent_at is not null
      and s.message_id = v_job.communication_message_id
      and crm_private.communication_send_tuple_holds(s)
      and not exists (
        select 1 from public.communication_messages other
        join crm_private.communication_message_accounts a on a.message_id = other.id
        where other.artist_id = v_job.artist_id and other.provider_message_id = v_provider_message_id
          and other.id <> v_job.communication_message_id and a.integration_key <> s.integration_key)
    on conflict (message_id) do nothing;

    $new$ || v_old);
end;
$migration$;

-- Append-only evidence bound to one message's provenance and provider receipt.
create table crm_private.communication_account_evidence (
  message_id uuid primary key references public.communication_messages(id) on delete cascade,
  artist_id uuid not null,
  client_id uuid,
  conversation_id uuid not null,
  channel text not null,
  integration_key text not null,
  provider_message_id text not null,
  account_fingerprint text not null check (account_fingerprint ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table crm_private.communication_account_evidence enable row level security;
revoke all on crm_private.communication_account_evidence from public, anon, authenticated, service_role;

create function crm_private.keep_communication_account_evidence()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'account evidence is append-only';
end;
$$;
revoke all on function crm_private.keep_communication_account_evidence() from public, anon, authenticated, service_role;
create trigger keep_communication_account_evidence
  before update on crm_private.communication_account_evidence
  for each row execute function crm_private.keep_communication_account_evidence();

create function crm_private.record_account_evidence(p_message_id uuid, p_fingerprint text)
returns void
language sql
security definer
set search_path = pg_catalog, public, crm_private
as $$
  insert into crm_private.communication_account_evidence
    (message_id, artist_id, client_id, conversation_id, channel, integration_key, provider_message_id, account_fingerprint)
  select a.message_id, a.artist_id, a.client_id, a.conversation_id, a.channel, a.integration_key,
    m.provider_message_id, p_fingerprint
  from crm_private.communication_message_accounts a
  join public.communication_messages m on m.id = a.message_id
  where a.message_id = p_message_id and m.provider_message_id is not null
    and p_fingerprint ~ '^[0-9a-f]{64}$'
  on conflict (message_id) do nothing;
$$;
revoke all on function crm_private.record_account_evidence(uuid, text) from public, anon, authenticated, service_role;

-- New ingestion only: a duplicate (changed=false) is never stamped.
create function public.service_record_communication_inbound_with_account(
  p_artist_id uuid, p_channel text, p_integration_key text, p_external_contact_id text,
  p_provider_message_id text, p_provider_timestamp timestamptz, p_message_type text,
  p_body text default null, p_attachments jsonb default '[]'::jsonb,
  p_provider_referral jsonb default null, p_account_fingerprint text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_receipt jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'account-bound ingestion is backend-only' using errcode = '42501';
  end if;
  if p_channel = 'whatsapp' then
    v_receipt := public.record_whatsapp_inbound_message(p_artist_id, p_integration_key, p_external_contact_id,
      p_provider_message_id, p_provider_timestamp, p_message_type, p_body);
  else
    v_receipt := public.record_communication_inbound_message(p_artist_id, p_channel, p_integration_key,
      p_external_contact_id, p_provider_message_id, p_provider_timestamp, p_message_type, p_body,
      p_attachments, p_provider_referral);
  end if;
  if (v_receipt ->> 'changed')::boolean then
    perform crm_private.record_account_evidence((v_receipt ->> 'message_id')::uuid, p_account_fingerprint);
  end if;
  return v_receipt;
end;
$$;

create function public.service_record_communication_echo_with_account(
  p_artist_id uuid, p_channel text, p_integration_key text, p_external_contact_id text,
  p_provider_message_id text, p_provider_timestamp timestamptz, p_message_type text,
  p_body text default null, p_attachments jsonb default '[]'::jsonb,
  p_account_fingerprint text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_receipt jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'account-bound ingestion is backend-only' using errcode = '42501';
  end if;
  v_receipt := public.record_communication_outbound_echo(p_artist_id, p_channel, p_integration_key,
    p_external_contact_id, p_provider_message_id, p_provider_timestamp, p_message_type, p_body, p_attachments);
  if (v_receipt ->> 'changed')::boolean then
    perform crm_private.record_account_evidence((v_receipt ->> 'message_id')::uuid, p_account_fingerprint);
  end if;
  return v_receipt;
end;
$$;

-- The legacy acknowledgement does everything it did and returns what it returned.
-- The fingerprint is kept only while the claimed lease is live and the claimed
-- message unchanged, if an echo that got there first proves the same tuple and
-- account, and the message ends up holding this very receipt. The echo takes the
-- same lock.
create function public.service_record_outbox_result_with_account(
  p_outbox_id uuid, p_worker_id text, p_succeeded boolean,
  p_provider_message_id text default null, p_error_code text default null,
  p_account_fingerprint text default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_job public.integration_outbox%rowtype;
  v_artist_id uuid;
  v_kind public.outbox_kind;
  v_send crm_private.communication_send_accounts%rowtype;
  v_receipt text := nullif(btrim(coalesce(p_provider_message_id, '')), '');
  v_proven boolean := false;
  v_result jsonb;
begin
  if not crm_private.is_service_backend() then
    raise exception 'account-bound acknowledgement is backend-only' using errcode = '42501';
  end if;
  select o.artist_id, o.kind into v_artist_id, v_kind from public.integration_outbox o where o.id = p_outbox_id;
  if v_kind is null or v_kind not in ('whatsapp_message', 'instagram_message') then
    raise exception 'a message outbox job is required' using errcode = '22023';
  end if;
  if p_succeeded and v_receipt is not null then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(v_artist_id::text || ':' || v_receipt, 0));
    select * into v_job from public.integration_outbox o where o.id = p_outbox_id for update;
    -- No rebind between this check and the acknowledgement.
    perform 1 from public.communication_messages m
    join public.communication_conversations c on c.id = m.conversation_id
    where m.id = v_job.communication_message_id
    for no key update of m, c;
    select * into v_send from crm_private.communication_send_accounts s where s.outbox_id = p_outbox_id;
    v_proven := coalesce(v_job.status = 'leased' and v_job.leased_by = p_worker_id
        and v_send.worker_id = p_worker_id and v_send.leased_at = v_job.leased_at
        and v_job.lease_expires_at > clock_timestamp()
        and v_job.provider_send_started_at is not null and v_send.intent_at is not null
        and v_send.message_id = v_job.communication_message_id, false)
      and crm_private.communication_send_tuple_holds(v_send)
      and not exists (
        select 1 from public.communication_messages echo
        where echo.artist_id = v_send.artist_id and echo.channel::text = v_send.channel
          and echo.provider_message_id = v_receipt and echo.id <> v_send.message_id
          and not exists (
            select 1 from crm_private.communication_account_evidence e
            where e.message_id = echo.id and e.account_fingerprint = p_account_fingerprint
              and e.artist_id = v_send.artist_id and e.client_id is not distinct from v_send.client_id
              and e.conversation_id = v_send.conversation_id and echo.conversation_id = v_send.conversation_id
              and e.channel = v_send.channel and e.integration_key = v_send.integration_key
              and e.provider_message_id = v_receipt));
  end if;

  if v_kind = 'whatsapp_message' then
    v_result := public.record_whatsapp_outbox_result(p_outbox_id, p_worker_id, p_succeeded,
      p_provider_message_id, p_error_code);
  else
    v_result := public.record_communication_outbox_result(p_outbox_id, p_worker_id, p_succeeded,
      p_provider_message_id, p_error_code);
  end if;
  -- The acknowledgement keeps a provider id the message already had.
  if v_proven and v_result ->> 'status' = 'succeeded' and exists (
    select 1 from public.communication_messages m
    where m.id = v_send.message_id and m.provider_message_id = v_receipt) then
    perform crm_private.record_account_evidence(v_job.communication_message_id, p_account_fingerprint);
  end if;
  return v_result;
end;
$$;

revoke all on function public.service_record_communication_inbound_with_account(uuid, text, text, text, text, timestamptz, text, text, jsonb, jsonb, text) from public, anon, authenticated;
revoke all on function public.service_record_communication_echo_with_account(uuid, text, text, text, text, timestamptz, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.service_record_outbox_result_with_account(uuid, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.service_record_communication_inbound_with_account(uuid, text, text, text, text, timestamptz, text, text, jsonb, jsonb, text) to service_role;
grant execute on function public.service_record_communication_echo_with_account(uuid, text, text, text, text, timestamptz, text, text, jsonb, text) to service_role;
grant execute on function public.service_record_outbox_result_with_account(uuid, text, boolean, text, text, text) to service_role;

do $migration$
declare
  v_definition text := pg_get_functiondef(
    'public.record_communication_outbound_echo(uuid,text,text,text,text,timestamptz,text,text,jsonb)'::regprocedure);
  v_old constant text := 'perform crm_private.require_active_artist(p_artist_id);';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'Expected exactly one fragment in the echo';
  end if;
  execute replace(v_definition, v_old, v_old || $new$
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_artist_id::text || ':' || p_provider_message_id, 0));$new$);
end;
$migration$;

-- The newest five non-reaction messages up to the event. Only text proven to
-- come from the current message's account is supplied; anything else in the
-- window keeps the context incomplete. Older history outside it does not.
create function crm_private.clef_reply_turns(
  p_message_id uuid, p_occurred_at timestamptz, p_client_id uuid, p_artist_id uuid,
  p_conversation_id uuid, p_channel text, p_integration_key text,
  out turns jsonb, out complete boolean, out current_proven boolean
)
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  with recent as (
    select p.id, coalesce(p.provider_timestamp, p.created_at) as at,
      case p.direction when 'inbound' then 'client' else 'studio' end as speaker,
      case when p.id = p_message_id then p.body else left(p.body, 600) end as text,
      p.id <> p_message_id and char_length(p.body) > 600 as cut,
      p.message_type = 'text' and btrim(coalesce(p.body, '')) <> '' as readable,
      e.account_fingerprint
    from public.communication_messages p
    left join crm_private.communication_account_evidence e on e.message_id = p.id
      and e.provider_message_id = p.provider_message_id and e.integration_key = p_integration_key
      and e.client_id = p_client_id and e.artist_id = p_artist_id
      and e.conversation_id = p_conversation_id and e.channel = p_channel and p.channel::text = p_channel
    where p.conversation_id = p_conversation_id and p.artist_id = p_artist_id
      and p.message_type <> 'reaction'
      and (p.direction = 'inbound' or p.status in ('sent', 'delivered', 'read'))
      and coalesce(p.provider_timestamp, p.created_at) <= p_occurred_at
    order by (p.id = p_message_id) desc, coalesce(p.provider_timestamp, p.created_at) desc, p.id desc
    limit 5
  ), judged as (
    select r.*, coalesce(r.readable and r.account_fingerprint = c.account_fingerprint, false) as proven
    from recent r left join recent c on c.id = p_message_id
  )
  select jsonb_agg(jsonb_build_object('speaker', j.speaker, 'text', j.text) order by j.at, j.id)
      filter (where j.id = p_message_id or j.proven),
    coalesce(bool_and(j.proven and not coalesce(j.cut, false)), false),
    coalesce(bool_or(j.proven) filter (where j.id = p_message_id), false)
  from judged j;
$$;
revoke all on function crm_private.clef_reply_turns(uuid, timestamptz, uuid, uuid, uuid, text, text) from public, anon, authenticated, service_role;

alter table crm_private.clef_reply_shadow_evidence
  drop constraint clef_reply_shadow_evidence_relationship_check,
  add constraint clef_reply_shadow_evidence_relationship_check
    check (relationship in ('new_contact', 'known_client', 'existing_enquiry', 'unknown'));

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
  v_deposit_outstanding boolean;
  v_pending_booking boolean;
  v_open_follow_up boolean;
  v_proven boolean;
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

  select t.turns, t.complete, t.current_proven into v_turns, v_complete, v_proven
  from crm_private.clef_reply_turns(v_event.message_id, v_event.occurred_at, v_event.job_client_id,
    v_event.job_artist_id, v_event.conversation_id, v_event.channel, v_event.integration_key) t;

  -- Open obligations on record. Facts only: no amounts, dates or identifiers.
  v_deposit_outstanding := exists (select 1 from public.projects p
      where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id
        and p.deposit_status = 'requested' and p.status not in ('completed', 'cancelled'))
    or exists (select 1 from public.payment_requests r
      where r.client_id = v_event.job_client_id and r.artist_id = v_event.job_artist_id
        and r.status in ('pending', 'partially_paid')
        and (r.expires_at is null or r.expires_at > clock_timestamp()))
    or exists (select 1 from public.enquiries q
      where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id
        and q.status = 'deposit_requested' and q.archived_at is null);
  v_pending_booking := exists (select 1 from public.sessions s
    where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
      and s.status in ('draft', 'proposed') and s.cancelled_at is null
      and s.start_at > clock_timestamp());
  v_open_follow_up := exists (select 1 from public.follow_ups f
    where f.artist_id = v_event.job_artist_id and f.status = 'open'
      and (f.client_id = v_event.job_client_id
        or f.enquiry_id in (select q.id from public.enquiries q
          where q.client_id = v_event.job_client_id and q.artist_id = v_event.job_artist_id)
        or f.project_id in (select p.id from public.projects p
          where p.client_id = v_event.job_client_id and p.artist_id = v_event.job_artist_id)));

  -- Stated only when the records show it, and only for a message proven to an
  -- account and tuple; anything between is unknown.
  v_relationship := case
    when not v_proven then 'unknown'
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
    'deposit_outstanding', v_deposit_outstanding,
    'has_pending_booking', v_pending_booking,
    'has_open_follow_up', v_open_follow_up,
    'turns', v_turns
  );
end;
$$;
