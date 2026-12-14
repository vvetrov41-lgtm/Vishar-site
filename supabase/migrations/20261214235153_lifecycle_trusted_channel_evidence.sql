-- #1644: preserve inbound Gmail independently of latest raw transport.
-- No queued jobs, client preferences or historical delivery rows are changed.
alter table crm_private.gmail_client_email_activity
  add column last_inbound_at timestamptz,
  add constraint gmail_client_activity_inbound_chronology
    check (last_inbound_at is null or (last_message_at is not null and last_inbound_at <= last_message_at));

alter table public.gmail_client_metadata_snapshots
  add column last_inbound_at timestamptz;

-- Only seed chronology already supported by persisted inbound direction.
-- Updating only this column does not fire the waiting booking card trigger.
update crm_private.gmail_client_email_activity
set last_inbound_at = last_message_at
where last_direction = 'inbound';

update crm_private.gmail_client_email_activity a
set last_inbound_at = greatest(a.last_inbound_at, s.last_message_at)
from public.gmail_client_metadata_snapshots s
where s.artist_id = a.artist_id and s.client_id = a.client_id
  and s.direction = 'inbound' and s.last_message_at is not null
  and s.last_message_at <= a.last_message_at;

CREATE OR REPLACE FUNCTION crm_private.note_gmail_client_email_activity(p_artist_id uuid, p_client_id uuid, p_last_message_at timestamp with time zone, p_direction text, p_history_checked boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
  if p_artist_id is null or p_client_id is null then
    return;
  end if;
  if p_last_message_at is not null
     and (p_direction is null or p_direction not in ('inbound', 'outbound')
          or p_last_message_at > now() + interval '5 minutes') then
    raise exception 'Gmail activity is invalid' using errcode = '22023';
  end if;

  insert into crm_private.gmail_client_email_activity as a (
    artist_id, client_id, last_message_at, last_direction, last_inbound_at, history_checked_at, updated_at
  ) values (
    p_artist_id, p_client_id, p_last_message_at,
    case when p_last_message_at is null then null else p_direction end,
    case when p_direction = 'inbound' then p_last_message_at end,
    case when p_history_checked then now() end,
    now()
  )
  on conflict (artist_id, client_id) do update
  set last_message_at = case
        when excluded.last_message_at is not null
         and (a.last_message_at is null or excluded.last_message_at > a.last_message_at)
          then excluded.last_message_at
        else a.last_message_at
      end,
      last_direction = case
        when excluded.last_message_at is not null
         and (a.last_message_at is null or excluded.last_message_at > a.last_message_at)
          then excluded.last_direction
        else a.last_direction
      end,
      last_inbound_at = greatest(a.last_inbound_at, excluded.last_inbound_at),
      history_checked_at = coalesce(excluded.history_checked_at, a.history_checked_at),
      updated_at = now();
end;
$function$;

CREATE OR REPLACE FUNCTION crm_private.note_gmail_snapshot_activity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
begin
  -- Record independent incoming evidence before the raw newest message.
  if new.last_inbound_at is not null
     and not (new.direction = 'inbound' and new.last_message_at is not distinct from new.last_inbound_at) then
    perform crm_private.note_gmail_client_email_activity(
      new.artist_id, new.client_id, least(new.last_inbound_at, now()), 'inbound', false
    );
  end if;
  if new.last_message_at is not null and new.direction in ('inbound', 'outbound') then
    perform crm_private.note_gmail_client_email_activity(
      new.artist_id, new.client_id, least(new.last_message_at, now()), new.direction, false
    );
  end if;
  return null;
end;
$function$;

drop trigger gmail_client_metadata_snapshots_note_activity on public.gmail_client_metadata_snapshots;
create trigger gmail_client_metadata_snapshots_note_activity
after insert or update of last_message_at, last_inbound_at, direction on public.gmail_client_metadata_snapshots
for each row execute function crm_private.note_gmail_snapshot_activity();

CREATE OR REPLACE FUNCTION crm_private.booking_card_conversation_evidence(p_client_id uuid, p_artist_id uuid)
 RETURNS TABLE(channel text, evidence_source text, evidence_conversation_id uuid, evidence_message_id uuid, evidence_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'crm_private'
AS $function$
  select ev.channel, ev.evidence_source, ev.evidence_conversation_id,
         ev.evidence_message_id, ev.evidence_at
  from (
    select c.channel::text as channel,
           c.channel::text || '_message' as evidence_source,
           c.id as evidence_conversation_id,
           m.id as evidence_message_id,
           coalesce(m.provider_timestamp, m.sent_at, m.created_at) as evidence_at,
           true as verified
    from public.communication_messages m
    join public.communication_conversations c on c.id = m.conversation_id
    where c.client_id = p_client_id
      and c.artist_id = p_artist_id
      and c.link_state = 'linked'::public.communication_link_state
      and m.channel = c.channel
      and (
        m.direction = 'inbound'::public.communication_direction
        or (
          m.direction = 'outbound'::public.communication_direction
          and m.origin in (
            'crm'::public.communication_origin,
            'provider_app'::public.communication_origin
          )
          and m.status <> 'failed'::public.communication_status
        )
      )

    union all

    select 'email', 'email_sent', e.gmail_thread_context_id, e.id, e.sent_at, true
    from public.email_messages e
    where e.client_id = p_client_id
      and e.artist_id = p_artist_id
      and e.status = 'sent'::public.email_message_status
      and e.booking_card_id is null
      and coalesce(e.created_by_kind, '') <> 'system'

    union all

    select 'email', 'gmail_message', null::uuid, x.id, x.occurred_at, x.direction = 'inbound'
    from crm_private.gmail_client_ai_excerpts x
    where x.client_id = p_client_id
      and x.artist_id = p_artist_id

    union all

    select 'email', 'gmail_thread', g.id, null::uuid, g.created_at, false
    from crm_private.gmail_thread_contexts g
    where g.client_id = p_client_id
      and g.artist_id = p_artist_id

    union all

    -- Incoming Gmail survives later unrelated or automated outgoing mail.
    select 'email', 'gmail_metadata', null::uuid, null::uuid,
           greatest(a.last_inbound_at, case when a.last_direction = 'inbound' then a.last_message_at end),
           true
    from crm_private.gmail_client_email_activity a
    where a.client_id = p_client_id
      and a.artist_id = p_artist_id

    union all

    -- Preserve legacy email-only booking compatibility, but unverified
    -- outbound transport must never outrank a verified conversation.
    select 'email', 'gmail_metadata', null::uuid, null::uuid, a.last_message_at, false
    from crm_private.gmail_client_email_activity a
    where a.client_id = p_client_id
      and a.artist_id = p_artist_id
      and a.last_direction = 'outbound'
  ) ev
  where ev.evidence_at is not null
  order by ev.verified desc, ev.evidence_at desc,
           ev.evidence_source,
           ev.evidence_message_id nulls last,
           ev.evidence_conversation_id nulls last
  limit 1;
$function$;

-- Existing private function grants and artist scoping remain unchanged.
