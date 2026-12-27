-- #1639: an AI reply verdict bound to the exact message of one conversation.
--
-- crm_private.client_reply_marks is keyed by client and timestamp and survives
-- later edits, so it cannot be shown as "this message needs no reply". The
-- classifier result is also kept here with the conversation, the message and
-- the context it was made from. get_conversation_attention returns it only
-- while that context is unchanged. Display only: no predicate, Today row,
-- reminder or claim reads this table, so it filters nothing.
--
-- Dormant as installed. The Worker already calls the writer, so writing and
-- reading have separate admissions, both off, in a table no API role can
-- touch. writer_since: only jobs created at or after it leave evidence, so a
-- replay of an older job never does. consumer_enabled: the read returns nulls
-- until it is true. Turning either on is a separate reviewed step.
--
-- The context watermark does not cover the studio account, so the account of
-- every message the model can read is bound to the job when it is claimed. A
-- delayed answer leaves evidence only if that binding still holds.
--
-- Additive. Rollback: restore the two functions from 20260924040000 and
-- 20261004180000, drop the two triggers and their functions, then the tables.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.conversation_reply_evidence (
  conversation_id uuid primary key references public.communication_conversations(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  message_id uuid not null references public.communication_messages(id) on delete cascade,
  -- The channel and studio account the thread arrived on.
  channel text not null,
  integration_key text not null,
  context_watermark text not null check (context_watermark ~ '^[a-f0-9]{64}$'),
  reply_state text not null check (reply_state in ('reply_required', 'no_reply_needed')),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table crm_private.conversation_reply_evidence enable row level security;
revoke all on crm_private.conversation_reply_evidence from public, anon, authenticated, service_role;

create table crm_private.conversation_reply_evidence_admission (
  singleton boolean primary key default true check (singleton),
  writer_since timestamptz,
  consumer_enabled boolean not null default false
);
insert into crm_private.conversation_reply_evidence_admission default values;
alter table crm_private.conversation_reply_evidence_admission enable row level security;
revoke all on crm_private.conversation_reply_evidence_admission from public, anon, authenticated, service_role;

create table crm_private.conversation_reply_evidence_claim (
  job_id uuid not null references public.crm_agent_jobs(id) on delete cascade,
  message_id uuid not null,
  conversation_id uuid not null,
  channel text not null,
  integration_key text not null,
  primary key (job_id, message_id)
);
alter table crm_private.conversation_reply_evidence_claim enable row level security;
revoke all on crm_private.conversation_reply_evidence_claim from public, anon, authenticated, service_role;

create function crm_private.bind_reply_evidence_claim()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if not exists (
    select 1 from crm_private.conversation_reply_evidence_admission a
    where a.writer_since is not null and new.created_at >= a.writer_since) then
    return null;
  end if;
  -- Each claim is a new read: the binding of an earlier attempt goes.
  delete from crm_private.conversation_reply_evidence_claim where job_id = new.id;
  insert into crm_private.conversation_reply_evidence_claim
    (job_id, message_id, conversation_id, channel, integration_key)
  select new.id, m.id, c.id, c.channel::text, c.integration_key
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
  where c.client_id = new.client_id and m.artist_id = new.artist_id
    and m.id in (
      select t.source_id from crm_private.client_timeline_items(new.artist_id, new.client_id) t
      order by t.occurred_at desc, t.source_id desc
      limit 3);
  return null;
end;
$$;
revoke all on function crm_private.bind_reply_evidence_claim() from public, anon, authenticated, service_role;
create trigger bind_reply_evidence_claim
after insert or update of lease_token on public.crm_agent_jobs
for each row when (new.status = 'processing' and new.lease_token is not null
  and new.job_type = 'refresh_client_ai_state')
execute function crm_private.bind_reply_evidence_claim();

-- A claim holds this client's lock from before it reads until it commits, so
-- an account change cannot land between the read and the binding.
create function crm_private.serialize_reply_evidence_account_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
begin
  if exists (select 1 from crm_private.conversation_reply_evidence_admission a where a.writer_since is not null)
     and old.client_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('crm-agent:' || old.artist_id::text || ':' || old.client_id::text, 0));
  end if;
  return new;
end;
$$;
revoke all on function crm_private.serialize_reply_evidence_account_change()
  from public, anon, authenticated, service_role;
create trigger serialize_reply_evidence_account_change
before update of integration_key, channel on public.communication_conversations
for each row when (old.integration_key is distinct from new.integration_key or old.channel is distinct from new.channel)
execute function crm_private.serialize_reply_evidence_account_change();

create or replace function public.service_record_client_reply_state(p_job_id uuid, p_reply_state text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_job public.crm_agent_jobs%rowtype;
  v_inbound timestamptz;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  if p_reply_state not in ('reply_required', 'no_reply_needed') then
    return jsonb_build_object('status', 'ignored');
  end if;

  select j.* into v_job from public.crm_agent_jobs j
  where j.id = p_job_id and j.job_type = 'refresh_client_ai_state' and j.status = 'succeeded';
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- The mark may only answer the message the job actually saw. If anything
  -- the model reads changed since the job's snapshot (a newer inbound message
  -- above all), the classification is about an older state: discard it rather
  -- than let "no reply needed" hide a message the model never read.
  if crm_private.client_ai_watermark(v_job.artist_id, v_job.client_id) is distinct from v_job.snapshot_hash then
    return jsonb_build_object('status', 'stale');
  end if;

  select c.last_inbound_at into v_inbound
  from crm_private.attention_comm_facts(v_job.artist_id, v_job.client_id) c;
  if v_inbound is null then
    return jsonb_build_object('status', 'no_inbound');
  end if;

  -- Writer admission. While it is off, or for a job older than it, the call
  -- only records the client mark below, exactly as before.
  -- Bind the verdict to a message only when the model provably read all of it
  -- and nothing else arrived at that instant; otherwise leave no evidence.
  --  * The worker always keeps the three newest timeline items, each cut at no
  --    less than 300 UTF-16 units (projectClientStateInput), so the message must
  --    be one of those three and fit in that cut.
  --  * Exactly one chat message, email, Gmail item or enquiry may carry that time.
  -- The first result for one message in one context and account stands: a
  -- replayed job cannot contradict it, while a changed context or account may
  -- replace it.
  insert into crm_private.conversation_reply_evidence as e
    (conversation_id, artist_id, client_id, message_id, channel, integration_key, context_watermark, reply_state)
  select m.conversation_id, v_job.artist_id, v_job.client_id, m.id, c.channel::text, c.integration_key, v_job.snapshot_hash, p_reply_state
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id and c.artist_id = m.artist_id
  where c.client_id = v_job.client_id
    and exists (
      select 1 from crm_private.conversation_reply_evidence_admission a
      where a.writer_since is not null and v_job.created_at >= a.writer_since)
    and m.artist_id = v_job.artist_id
    and exists (
      select 1 from crm_private.conversation_reply_evidence_claim k
      where k.job_id = v_job.id and k.message_id = m.id and k.conversation_id = c.id
        and k.channel = c.channel::text and k.integration_key = c.integration_key)
    and m.direction = 'inbound'
    and m.message_type = 'text'
    and btrim(coalesce(m.body, '')) <> ''
    and char_length(m.body) + regexp_count(m.body, '[^\u0001-\uFFFF]') <= 300
    and coalesce(m.provider_timestamp, m.created_at) = v_inbound
    and m.id in (
      select t.source_id from crm_private.client_timeline_items(v_job.artist_id, v_job.client_id) t
      order by t.occurred_at desc, t.source_id desc
      limit 3)
    and (
      select count(*) from crm_private.client_timeline_items(v_job.artist_id, v_job.client_id) t
      where t.occurred_at = v_inbound
        and t.source in ('communication', 'email', 'gmail', 'gmail_thread', 'enquiry')) = 1
  on conflict (conversation_id) do update
    set artist_id = excluded.artist_id, client_id = excluded.client_id,
        message_id = excluded.message_id, channel = excluded.channel, integration_key = excluded.integration_key,
        context_watermark = excluded.context_watermark,
        reply_state = excluded.reply_state, recorded_at = clock_timestamp()
    where (e.message_id, e.context_watermark, e.channel, e.integration_key)
      is distinct from (excluded.message_id, excluded.context_watermark, excluded.channel, excluded.integration_key);

  -- One classifier mark per message: a retried call records nothing new.
  if exists (
    select 1 from crm_private.client_reply_marks m
    where m.artist_id = v_job.artist_id and m.client_id = v_job.client_id
      and m.message_at = v_inbound and m.source = 'classifier'
  ) then
    return jsonb_build_object('status', 'already_recorded');
  end if;

  insert into crm_private.client_reply_marks (artist_id, client_id, message_at, reply_state, source)
  values (v_job.artist_id, v_job.client_id, v_inbound, p_reply_state, 'classifier');
  return jsonb_build_object('status', 'recorded');
end;
$$;

create or replace function public.get_conversation_attention(p_conversation_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_since timestamptz;
  v_ack public.attention_acknowledgements%rowtype;
  v_ai_reply_state text;
  v_ai_message_id uuid;
  v_ai_message_body text;
  v_ai_revision text;
begin
  if p_conversation_id is null then
    raise exception 'a conversation id is required' using errcode = '22023';
  end if;
  perform crm_private.require_role('owner', 'booking_manager', 'read_only');

  select c.* into v_conversation from public.communication_conversations c where c.id = p_conversation_id;
  if not found or not public.can_access_artist(v_conversation.artist_id) then
    raise exception 'conversation was not found' using errcode = '23503';
  end if;

  v_since := crm_private.conversation_awaiting_reply_since(v_conversation.id);
  select a.* into v_ack from public.attention_acknowledgements a
  where a.artist_id = v_conversation.artist_id and a.item_kind = 'conversation_reply'
    and a.entity_id = v_conversation.id;

  -- Shown only while nothing the model read has changed (new or edited message
  -- in any channel, booking, link) and the operator has not marked the message.
  -- "Handled outside CRM" at or after the message answers it as well.
  select e.reply_state, m.id, m.body, e.context_watermark
    into v_ai_reply_state, v_ai_message_id, v_ai_message_body, v_ai_revision
  from crm_private.conversation_reply_evidence e
  join public.communication_messages m on m.id = e.message_id and m.conversation_id = e.conversation_id
  where e.conversation_id = v_conversation.id
    and exists (
      select 1 from crm_private.conversation_reply_evidence_admission g where g.consumer_enabled)
    and e.channel = v_conversation.channel::text
    and e.integration_key = v_conversation.integration_key
    and e.artist_id = v_conversation.artist_id
    and e.client_id = v_conversation.client_id
    and e.context_watermark = crm_private.client_ai_watermark(e.artist_id, e.client_id)
    and not coalesce(v_ack.observed_at >= coalesce(m.provider_timestamp, m.created_at), false)
    and not exists (
      select 1 from crm_private.client_reply_marks r
      where r.artist_id = e.artist_id and r.client_id = e.client_id and r.source = 'operator'
        and r.message_at >= coalesce(m.provider_timestamp, m.created_at));

  return jsonb_build_object(
    'ai_reply_state', v_ai_reply_state,
    -- The screen shows the verdict only beside this exact message and text.
    'ai_reply_message_id', v_ai_message_id,
    'ai_reply_message_body', v_ai_message_body,
    'ai_reply_revision', v_ai_revision,
    'conversation_id', v_conversation.id,
    'artist_id', v_conversation.artist_id,
    'awaiting_reply_since', v_since,
    'not_crm_at', v_conversation.not_crm_at,
    'handled_outside_crm_at',
      case when v_since is not null and v_ack.observed_at >= v_since then v_ack.acknowledged_at end,
    'needs_reply',
      v_conversation.state = 'open' and v_since is not null
      and not crm_private.conversation_hidden_as_not_crm(
        v_conversation.not_crm_at, v_conversation.client_id, v_conversation.enquiry_id)
      and not coalesce(v_ack.observed_at >= v_since, false)
  );
end;
$$;
