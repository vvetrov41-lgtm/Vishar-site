-- #1639: observe a Clef 2 reply/enquiry decision beside the current writer.
--
-- Off as installed. A decision needs all of: the Worker switch, the existing
-- reply-writer admission, and this shadow admission with a daily call cap above
-- zero. Nothing reads the evidence: no Today row, reminder, attention or reply
-- mark depends on it, and the incumbent brief and its model stay as they are.
--
-- A call is reserved once per inbound message, ever, before the provider is
-- called. The event is the one the writer claim of this job bound, with the
-- account recorded at ingestion. Record re-checks the whole identity under the
-- same lease; anything that moved makes the row stale with no decision.
--
-- Additive, needs 20261227150000. Rollback: set daily_call_limit to 0, or drop
-- the three functions and the two tables.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.clef_reply_shadow_admission (
  singleton boolean primary key default true check (singleton),
  daily_call_limit integer not null default 0 check (daily_call_limit between 0 and 200),
  -- Stamped by the database whenever the cap changes.
  admitted_at timestamptz
);
insert into crm_private.clef_reply_shadow_admission default values;
alter table crm_private.clef_reply_shadow_admission enable row level security;
revoke all on crm_private.clef_reply_shadow_admission from public, anon, authenticated, service_role;

create function crm_private.stamp_clef_reply_shadow_admission()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  new.admitted_at := case
    when new.daily_call_limit = 0 then null
    when new.daily_call_limit is distinct from old.daily_call_limit then clock_timestamp()
    else old.admitted_at end;
  return new;
end;
$$;
revoke all on function crm_private.stamp_clef_reply_shadow_admission() from public, anon, authenticated, service_role;
create trigger stamp_clef_reply_shadow_admission
  before update on crm_private.clef_reply_shadow_admission
  for each row execute function crm_private.stamp_clef_reply_shadow_admission();

create table crm_private.clef_reply_shadow_evidence (
  message_id uuid primary key references public.communication_messages(id) on delete cascade,
  job_id uuid not null references public.crm_agent_jobs(id) on delete cascade,
  artist_id uuid not null references public.artists(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  conversation_id uuid not null references public.communication_conversations(id) on delete cascade,
  channel text not null,
  integration_key text not null,
  writer_since timestamptz not null,
  writer_admitted_at timestamptz not null,
  shadow_admitted_at timestamptz not null,
  context_watermark text not null check (context_watermark ~ '^[a-f0-9]{64}$'),
  lease_token uuid not null,
  relationship text not null check (relationship in ('new_contact', 'known_client', 'unknown')),
  reserved_at timestamptz not null default clock_timestamp(),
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
create index clef_reply_shadow_evidence_reserved_at on crm_private.clef_reply_shadow_evidence (reserved_at);
alter table crm_private.clef_reply_shadow_evidence enable row level security;
revoke all on crm_private.clef_reply_shadow_evidence from public, anon, authenticated, service_role;

-- The one inbound text this job may be asked about, or no row.
create function crm_private.clef_reply_shadow_event(p_job_id uuid, p_lease_token uuid)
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
  join crm_private.clef_reply_shadow_admission s
    on s.daily_call_limit > 0 and j.created_at >= s.admitted_at
  join crm_private.conversation_reply_evidence_claim k on k.job_id = j.id
  join public.communication_messages m on m.id = k.message_id and m.artist_id = j.artist_id
  join public.communication_conversations c
    on c.id = m.conversation_id and c.id = k.conversation_id and c.artist_id = j.artist_id
    and c.client_id = j.client_id and c.channel = m.channel
    and c.channel::text = k.channel and c.integration_key = k.integration_key
  join crm_private.communication_message_accounts a
    on a.message_id = m.id and a.integration_key = c.integration_key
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
revoke all on function crm_private.clef_reply_shadow_event(uuid, uuid) from public, anon, authenticated, service_role;

create function public.service_reserve_clef_reply_shadow(p_job_id uuid, p_lease_token uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_event record;
  v_limit integer;
  v_relationship text;
  v_message_id uuid;
begin
  if not crm_private.is_service_backend() then
    raise exception 'backend only' using errcode = '42501';
  end if;
  select daily_call_limit into v_limit from crm_private.clef_reply_shadow_admission;
  if coalesce(v_limit, 0) = 0 then
    return jsonb_build_object('status', 'off');
  end if;
  select * into v_event from crm_private.clef_reply_shadow_event(p_job_id, p_lease_token);
  if not found then
    return jsonb_build_object('status', 'ineligible');
  end if;

  -- One reservation at a time, so the cap cannot be overrun.
  perform pg_advisory_xact_lock(hashtextextended('crm-clef-reply-shadow-budget', 0));
  if (select count(*) from crm_private.clef_reply_shadow_evidence
      where reserved_at >= date_trunc('day', clock_timestamp() at time zone 'utc') at time zone 'utc') >= v_limit then
    return jsonb_build_object('status', 'budget');
  end if;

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

  insert into crm_private.clef_reply_shadow_evidence (
    message_id, job_id, artist_id, client_id, conversation_id, channel, integration_key,
    writer_since, writer_admitted_at, shadow_admitted_at, context_watermark, lease_token, relationship
  ) values (
    v_event.message_id, p_job_id, v_event.job_artist_id, v_event.job_client_id, v_event.conversation_id,
    v_event.channel, v_event.integration_key, v_event.writer_since, v_event.writer_admitted_at,
    v_event.shadow_admitted_at, v_event.context_watermark, p_lease_token, v_relationship
  )
  on conflict (message_id) do nothing
  returning message_id into v_message_id;
  if v_message_id is null then
    return jsonb_build_object('status', 'replayed');
  end if;

  -- Text of this conversation only, no names or identifiers.
  return jsonb_build_object(
    'status', 'reserved',
    'message_id', v_message_id,
    'relationship', v_relationship,
    'has_upcoming_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'has_confirmed_booking', exists (select 1 from public.sessions s
      where s.client_id = v_event.job_client_id and s.artist_id = v_event.job_artist_id
        and s.status = 'confirmed' and s.cancelled_at is null and s.start_at > clock_timestamp()),
    'turns', (
      select jsonb_agg(jsonb_build_object('speaker', x.speaker, 'text', x.text) order by x.at, x.id)
      from (
        select p.id, coalesce(p.provider_timestamp, p.created_at) as at,
          case p.direction when 'inbound' then 'client' else 'studio' end as speaker,
          case when p.id = v_message_id then p.body else left(p.body, 600) end as text
        from public.communication_messages p
        where p.conversation_id = v_event.conversation_id and p.artist_id = v_event.job_artist_id
          and p.message_type = 'text' and btrim(coalesce(p.body, '')) <> ''
          and (p.direction = 'inbound' or p.status in ('sent', 'delivered', 'read'))
          and coalesce(p.provider_timestamp, p.created_at) <= v_event.occurred_at
        order by (p.id = v_message_id) desc, coalesce(p.provider_timestamp, p.created_at) desc, p.id desc
        limit 5
      ) x)
  );
end;
$$;
revoke all on function public.service_reserve_clef_reply_shadow(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.service_reserve_clef_reply_shadow(uuid, uuid) to service_role;

create function public.service_record_clef_reply_shadow(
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
  ) then 'recorded' else 'stale' end
  into v_status
  from crm_private.clef_reply_shadow_evidence e
  where e.message_id = p_message_id and e.job_id = p_job_id and e.lease_token = p_lease_token
    and e.status = 'reserved'
  for update;
  if not found then
    return jsonb_build_object('status', 'not_reserved');
  end if;

  update crm_private.clef_reply_shadow_evidence
  set status = v_status,
      recorded_at = clock_timestamp(),
      model = p_model,
      contract = p_contract,
      reply_state = case when v_status = 'recorded' then p_reply_state end,
      reply_status = case when v_status = 'recorded' then p_reply_status end,
      enquiry_state = case when v_status = 'recorded' then p_enquiry_state end,
      enquiry_status = case when v_status = 'recorded' then p_enquiry_status end
  where message_id = p_message_id;
  return jsonb_build_object('status', v_status);
end;
$$;
revoke all on function public.service_record_clef_reply_shadow(uuid, uuid, uuid, text, text, text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_record_clef_reply_shadow(uuid, uuid, uuid, text, text, text, text, text, text)
  to service_role;
