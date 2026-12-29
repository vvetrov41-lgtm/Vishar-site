-- #1639: the context the Clef shadow needs, found blocking by the bounded pilot
-- (6 of 6 relationships unknown, 4 of 6 contexts incomplete).
--
-- 1. A CRM send now records its account when the send is leased and intended,
--    and the acknowledgement writes it as the message's provenance. An echo of
--    another account leaves the message unproven. Nothing is backfilled and no
--    account is read back from a later binding.
-- 2. The reservation recognises a client with only an open enquiry, supplies the
--    current message plus up to four earlier proven turns, and states open
--    booking, deposit and follow-up facts without amounts.
--
-- Changes no admission: everything stays disabled and the pilot's six calls stay
-- spent. Apply before the matching Worker. Rollback: drop the trigger.
set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.communication_send_accounts (
  outbox_id uuid primary key references public.integration_outbox(id) on delete cascade,
  integration_key text not null,
  -- Set when the send intent is recorded for that same account.
  intent_at timestamptz
);
alter table crm_private.communication_send_accounts enable row level security;
revoke all on crm_private.communication_send_accounts from public, anon, authenticated, service_role;

-- The Worker checks its signed route against the account the claim returned, so
-- that is the one snapshotted. If it moved before the intent, nothing is proven.
create function crm_private.record_communication_send_account()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_key text;
begin
  select c.integration_key into v_key
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
  where m.id = new.communication_message_id and m.artist_id = new.artist_id;

  if new.provider_send_started_at is null then
    if new.status = 'leased' and (old.status is distinct from 'leased' or new.leased_at is distinct from old.leased_at) then
      delete from crm_private.communication_send_accounts where outbox_id = new.id;
      if v_key is not null then
        insert into crm_private.communication_send_accounts (outbox_id, integration_key) values (new.id, v_key);
      end if;
    end if;
  elsif old.provider_send_started_at is null then
    update crm_private.communication_send_accounts set intent_at = clock_timestamp()
      where outbox_id = new.id and integration_key = v_key;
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
      and not exists (
        select 1 from public.communication_messages other
        join crm_private.communication_message_accounts a on a.message_id = other.id
        where other.artist_id = v_job.artist_id and other.provider_message_id = v_provider_message_id
          and other.id <> v_job.communication_message_id and a.integration_key <> s.integration_key)
    on conflict (message_id) do nothing;

    $new$ || v_old);
end;
$migration$;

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
  v_since timestamptz;
  v_deposit_outstanding boolean;
  v_pending_booking boolean;
  v_open_follow_up boolean;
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

  -- The current message and at most four earlier turns whose account is on
  -- record. Context is complete only when the five newest text turns are all
  -- proven, none of the earlier ones had to be cut, and no other kind of
  -- message sits between them.
  with recent as (
    select p.id, coalesce(p.provider_timestamp, p.created_at) as at,
      case p.direction when 'inbound' then 'client' else 'studio' end as speaker,
      case when p.id = v_event.message_id then p.body else left(p.body, 600) end as text,
      p.id <> v_event.message_id and char_length(p.body) > 600 as cut,
      p.id = v_event.message_id or (p.channel::text = v_event.channel and exists (
        select 1 from crm_private.communication_message_accounts a
        where a.message_id = p.id and a.integration_key = v_event.integration_key
          and a.client_id = v_event.job_client_id and a.artist_id = v_event.job_artist_id
          and a.conversation_id = v_event.conversation_id and a.channel = v_event.channel)) as proven
    from public.communication_messages p
    where p.conversation_id = v_event.conversation_id and p.artist_id = v_event.job_artist_id
      and p.message_type = 'text' and btrim(coalesce(p.body, '')) <> ''
      and (p.direction = 'inbound' or p.status in ('sent', 'delivered', 'read'))
      and coalesce(p.provider_timestamp, p.created_at) <= v_event.occurred_at
  ), ranked as (
    select r.*,
      row_number() over (order by (r.id = v_event.message_id) desc, r.at desc, r.id desc) as newest,
      row_number() over (partition by r.proven
        order by (r.id = v_event.message_id) desc, r.at desc, r.id desc) as newest_of_kind
    from recent r
  )
  select jsonb_agg(jsonb_build_object('speaker', k.speaker, 'text', k.text) order by k.at, k.id)
      filter (where k.proven and k.newest_of_kind <= 5),
    coalesce(bool_and(k.proven) filter (where k.newest <= 5), false)
      and not coalesce(bool_or(k.cut) filter (where k.proven and k.newest_of_kind <= 5), false),
    min(k.at) filter (where k.proven and k.newest_of_kind <= 5)
  into v_turns, v_complete, v_since
  from ranked k;

  v_complete := v_complete and not exists (
    select 1 from public.communication_messages p
    where p.conversation_id = v_event.conversation_id and p.artist_id = v_event.job_artist_id
      and p.message_type not in ('text', 'reaction')
      and coalesce(p.provider_timestamp, p.created_at) between v_since and v_event.occurred_at);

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
