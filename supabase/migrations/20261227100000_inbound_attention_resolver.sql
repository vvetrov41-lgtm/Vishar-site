-- #1639 T05/T06: what an inbound thread asks of the studio, and a read-only
-- attention list built on it.
--
-- Three answers, for one exact message of one thread: reply_required,
-- no_reply_needed, needs_review. needs_review means "look", never "overdue".
-- Nothing here changes Today, reminders, claims or sends anything, and the list
-- returns nothing until it is admitted.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table crm_private.conversation_reply_evidence_admission
  add column attention_enabled boolean not null default false;

-- Computed at read time from current rows, so an answer cannot outlive the
-- message, account, channel or context it was given for.
create function crm_private.resolve_conversation_attention(p_conversation_id uuid)
returns table (state text, reason text, message_id uuid, event_at timestamptz)
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  with c as (
    select v.* from public.communication_conversations v
    where v.id = p_conversation_id and v.state = 'open'
      and not crm_private.conversation_hidden_as_not_crm(v.not_crm_at, v.client_id, v.enquiry_id)
  ), studio as (
    select crm_private.conversation_last_studio_reply_at(p_conversation_id) as at
  ), inbound as (
    select m.id, m.body, m.attachments, coalesce(m.provider_timestamp, m.created_at) as at
    from c
    join public.communication_messages m on m.conversation_id = c.id and m.artist_id = c.artist_id
    where m.direction = 'inbound' and crm_private.communication_event_is_actionable(m.message_type)
  ), latest as (
    select * from inbound order by at desc, id desc limit 1
  ), facts as (
    select l.id, l.at,
      jsonb_array_length(l.attachments) > 0 or nullif(btrim(l.body), '') is null as unseen,
      (select count(*) from inbound i where i.at > coalesce(s.at, '-infinity'::timestamptz)) > 1 as earlier,
      s.at is null as first_contact,
      -- The shared helper judges the newest message only (a short "thanks",
      -- a reaction, a booking), so it cannot settle an earlier one.
      exists (
        select 1 from public.attention_acknowledgements k
        where k.artist_id = c.artist_id and k.item_kind = 'conversation_reply'
          and k.entity_id = c.id and k.observed_at >= l.at)
      or (crm_private.conversation_awaiting_reply_since(c.id) is null
        and (select count(*) from inbound i where i.at > coalesce(s.at, '-infinity'::timestamptz)) <= 1) as handled,
      (select e.reply_state from crm_private.conversation_reply_evidence e
        where e.conversation_id = c.id and e.message_id = l.id
          and e.artist_id = c.artist_id and e.client_id = c.client_id
          and e.channel = c.channel::text and e.integration_key = c.integration_key
          and e.context_watermark = crm_private.client_ai_watermark(e.artist_id, e.client_id)) as verdict
    from c cross join latest l cross join studio s
  )
  select d.state, d.reason, f.id, f.at
  from facts f
  cross join lateral (
    select case
      when f.handled then 'no_reply_needed'
      when f.first_contact or f.verdict = 'reply_required' then 'reply_required'
      -- A closing verdict covers only the message it read: not an unread
      -- attachment, and not an earlier message still unanswered.
      when f.verdict = 'no_reply_needed' and not f.unseen and not f.earlier then 'no_reply_needed'
      else 'needs_review'
    end as state,
    case
      when f.handled then 'handled'
      when f.first_contact then 'first_contact'
      when f.verdict = 'reply_required' then 'classifier'
      when f.unseen then 'unseen_content'
      when f.earlier then 'earlier_unanswered'
      when f.verdict = 'no_reply_needed' then 'classifier'
      else 'no_current_evidence'
    end as reason
  ) d;
$$;
revoke all on function crm_private.resolve_conversation_attention(uuid)
  from public, anon, authenticated, service_role;

create function public.get_inbound_attention(p_artist_id uuid, p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_result jsonb;
begin
  if p_artist_id is null or p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'an artist and a limit between 1 and 200 are required' using errcode = '22023';
  end if;
  perform crm_private.require_role('owner', 'booking_manager', 'read_only');
  if not public.can_access_artist(p_artist_id) then
    raise exception 'artist was not found' using errcode = '23503';
  end if;
  if not exists (select 1 from crm_private.conversation_reply_evidence_admission g where g.attention_enabled) then
    return jsonb_build_object('enabled', false, 'items', '[]'::jsonb, 'total', 0);
  end if;

  with items as (
    select c.channel::text as channel, c.id as conversation_id, c.client_id, r.message_id,
           r.event_at, r.state, r.reason
    from public.communication_conversations c
    cross join lateral crm_private.resolve_conversation_attention(c.id) r
    where c.artist_id = p_artist_id and c.state = 'open' and r.state <> 'no_reply_needed'
    union all
    -- Gmail keeps one row per client: no message or thread identity, so no
    -- verdict or client-wide acknowledgement can be bound to it. It is listed
    -- for review, never as overdue.
    select 'gmail', null, g.client_id, null, g.last_message_at, 'needs_review', 'gmail_identity_unavailable'
    from public.gmail_client_metadata_snapshots g
    where g.artist_id = p_artist_id and g.direction = 'inbound' and g.last_message_at is not null
  ), page as (
    select * from items
    order by (state = 'reply_required') desc, event_at, conversation_id, client_id
    limit p_limit
  )
  select jsonb_build_object(
    'enabled', true,
    'total', (select count(*) from items),
    'items', coalesce((select jsonb_agg(to_jsonb(p)
      order by (p.state = 'reply_required') desc, p.event_at, p.conversation_id, p.client_id) from page p), '[]'::jsonb))
    into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_inbound_attention(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.get_inbound_attention(uuid, integer) to authenticated;
