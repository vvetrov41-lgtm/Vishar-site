-- A WhatsApp reaction carries the id of the message it was put on; removing it
-- sends the same event without an emoji. Both were dropped at ingestion, so
-- studio_reaction_acknowledged_at matched reactions by time alone.
--
-- A studio reaction now closes a client message only on positive evidence: a
-- stored add for that exact provider message id, on the same artist, account,
-- channel and conversation, not removed since. The message itself must be
-- clearly closing, or carry a no_reply_needed mark that can belong to it only.
-- Reactions without metadata (every earlier row) stay as stored and close
-- nothing. A client reaction is stored only for a known studio message on the
-- current route and never touches the conversation. Instagram reaction events
-- are still not stored.
--
-- conversation.integration_key is rewritten when a thread moves to another
-- account, so it cannot say which account a message used. Ingestion now records
-- that once per new message. A target without the record (earlier rows, CRM
-- sends) is refused; nothing is backfilled.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

create table crm_private.communication_reaction_targets (
  message_id uuid primary key references public.communication_messages(id) on delete cascade,
  integration_key text not null,
  -- Null when the provider event named no readable target.
  target_provider_message_id text,
  -- Null when the reaction was removed, or the event carried no emoji.
  emoji text
);
alter table crm_private.communication_reaction_targets enable row level security;
revoke all on crm_private.communication_reaction_targets from public, anon, authenticated, service_role;

-- The account a message arrived through, written once by ingestion.
create table crm_private.communication_message_accounts (
  message_id uuid primary key references public.communication_messages(id) on delete cascade,
  integration_key text not null
);
alter table crm_private.communication_message_accounts enable row level security;
revoke all on crm_private.communication_message_accounts from public, anon, authenticated, service_role;

-- Only a newly inserted row is recorded: a replay leaves v_message_id null.
do $migration$
declare
  v_name text;
  v_definition text;
  v_old constant text := 'returning id into v_message_id;';
begin
  foreach v_name in array array[
    'public.record_communication_inbound_message(uuid,text,text,text,text,timestamptz,text,text,jsonb,jsonb)',
    'public.record_communication_outbound_echo(uuid,text,text,text,text,timestamptz,text,text,jsonb)'
  ] loop
    v_definition := pg_get_functiondef(v_name::regprocedure);
    if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
      raise exception 'Expected exactly one fragment in %', v_name;
    end if;
    execute replace(v_definition, v_old, v_old || '
  if v_message_id is not null then
    insert into crm_private.communication_message_accounts (message_id, integration_key)
    values (v_message_id, p_integration_key);
  end if;');
  end loop;
end;
$migration$;

create function public.service_record_whatsapp_reaction(
  p_artist_id uuid,
  p_integration_key text,
  p_contact_wa_id text,
  p_provider_message_id text,
  p_provider_timestamp timestamptz,
  p_direction text,
  p_target_provider_message_id text default null,
  p_emoji text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_message_id uuid;
  v_receipt jsonb;
  v_target text;
  v_emoji text;
begin
  if not crm_private.is_service_backend() then
    raise exception 'WhatsApp webhook ingestion is backend-only' using errcode = '42501';
  end if;
  if coalesce(p_contact_wa_id, '') !~ '^[0-9]{6,20}$' then
    raise exception 'a valid WhatsApp contact id is required' using errcode = '22023';
  end if;
  if p_direction is null or p_direction not in ('inbound', 'outbound') then
    raise exception 'a supported direction is required' using errcode = '22023';
  end if;
  if coalesce(p_provider_message_id, '') !~ '^[A-Za-z0-9_=./-]{8,255}$' then
    raise exception 'a valid provider message id is required' using errcode = '22023';
  end if;
  if p_provider_timestamp is null or p_provider_timestamp > now() + interval '5 minutes' then
    raise exception 'a valid provider timestamp is required' using errcode = '22023';
  end if;
  perform crm_private.require_active_artist(p_artist_id);
  if not exists (
    select 1 from public.artist_integrations i
    where i.artist_id = p_artist_id
      and i.integration_type = crm_private.communication_integration_type('whatsapp')
      and i.integration_key = p_integration_key and i.is_enabled
  ) then
    raise exception 'artist webhook route is unavailable' using errcode = '23503';
  end if;
  v_target := case when p_target_provider_message_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
    then p_target_provider_message_id end;
  v_emoji := left(nullif(btrim(p_emoji), ''), 32);

  -- A reaction answers an existing thread. It never opens a conversation or
  -- moves one to another account.
  select c.* into v_conversation from public.communication_conversations c
  where c.artist_id = p_artist_id and c.channel = 'whatsapp' and c.external_contact_id = p_contact_wa_id
    and c.integration_key = p_integration_key
  for share;
  -- A studio removal on a proven route passes without a bound target: it can only
  -- take suppression away. With no readable target it voids the earlier reaction
  -- closures of this thread.
  if not found or not (p_direction = 'outbound' and v_emoji is null) and not exists (
    select 1 from public.communication_messages m
    join crm_private.communication_message_accounts a on a.message_id = m.id
    where m.conversation_id = v_conversation.id and m.artist_id = p_artist_id and m.channel = 'whatsapp'
      and m.direction::text = case p_direction when 'inbound' then 'outbound' else 'inbound' end
      and m.provider_message_id = v_target and a.integration_key = p_integration_key
  ) then
    return jsonb_build_object('changed', false, 'message_id', null, 'conversation_id', null,
      'reason', 'reaction_unbound');
  end if;

  if p_direction = 'inbound' then
    -- Inserted directly: the general ingest also advances the conversation.
    insert into public.communication_messages (
      conversation_id, artist_id, channel, direction, origin, status,
      message_type, provider_message_id, provider_timestamp
    ) values (
      v_conversation.id, p_artist_id, 'whatsapp', 'inbound', 'contact', 'received',
      'reaction', p_provider_message_id, p_provider_timestamp
    )
    on conflict (artist_id, channel, provider_message_id) do nothing
    returning id into v_message_id;
    v_receipt := jsonb_build_object('changed', v_message_id is not null,
      'message_id', v_message_id, 'conversation_id', v_conversation.id);
    if v_message_id is null then
      select m.id into v_message_id from public.communication_messages m
      where m.artist_id = p_artist_id and m.channel = 'whatsapp'
        and m.provider_message_id = p_provider_message_id
        and m.conversation_id = v_conversation.id and m.direction = 'inbound';
      if not found then
        raise exception 'provider message id conflicts with an existing message' using errcode = '23514';
      end if;
      v_receipt := jsonb_set(v_receipt, '{message_id}', to_jsonb(v_message_id));
    end if;
  else
    v_receipt := public.record_communication_outbound_echo(
      p_artist_id, 'whatsapp', p_integration_key, p_contact_wa_id,
      p_provider_message_id, p_provider_timestamp, 'reaction', null, '[]'::jsonb);
  end if;

  if (v_receipt->>'changed')::boolean then
    insert into crm_private.communication_reaction_targets (message_id, integration_key, target_provider_message_id, emoji)
    values ((v_receipt->>'message_id')::uuid, p_integration_key, v_target, v_emoji);
  elsif v_emoji is null then
    -- A removal delivered under the add's own id. It only ever takes away.
    update crm_private.communication_reaction_targets t set emoji = null
    from public.communication_messages m
    where t.message_id = m.id and m.conversation_id = v_conversation.id and m.artist_id = p_artist_id
      and m.provider_message_id = p_provider_message_id and m.direction::text = p_direction
      and t.integration_key = p_integration_key
      -- The add's own event id identifies it. A client removal still names its target.
      and (p_direction = 'outbound' or t.target_provider_message_id = v_target)
      and p_provider_timestamp >= m.provider_timestamp;
  end if;

  return v_receipt;
end;
$$;
revoke all on function public.service_record_whatsapp_reaction(uuid, text, text, text, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_record_whatsapp_reaction(uuid, text, text, text, timestamptz, text, text, text)
  to service_role;

create or replace function crm_private.studio_reaction_acknowledged_at(p_inbound_id uuid)
returns timestamptz
language sql stable security definer
set search_path = pg_catalog, public, crm_private
as $fn$
  select min(coalesce(r.sent_at, r.provider_timestamp, r.created_at))
  from public.communication_messages i
  join public.communication_conversations c
    on c.id = i.conversation_id and c.artist_id = i.artist_id and c.channel = i.channel
  join public.communication_messages r
    on r.conversation_id = i.conversation_id and r.artist_id = i.artist_id and r.channel = i.channel
  join crm_private.communication_reaction_targets t
    on t.message_id = r.id and t.integration_key = c.integration_key
    and t.target_provider_message_id = i.provider_message_id
    and t.emoji ~ '[^\u0001-\u007F]'
  join crm_private.communication_message_accounts a
    on a.message_id = i.id and a.integration_key = t.integration_key
  where i.id = p_inbound_id
    and i.direction = 'inbound' and i.origin = 'contact'
    and r.direction = 'outbound'
    and r.message_type = 'reaction'
    and r.origin in ('crm', 'provider_app')
    and r.status in ('sent', 'delivered', 'read')
    and coalesce(r.sent_at, r.provider_timestamp, r.created_at) >
        coalesce(i.provider_timestamp, i.created_at)
    -- A later removal wins. One that names no readable target may be for this one.
    and not exists (
      select 1 from crm_private.communication_reaction_targets gone
      join public.communication_messages x on x.id = gone.message_id
      where x.conversation_id = i.conversation_id and x.artist_id = i.artist_id and x.direction = 'outbound'
        and gone.emoji is null and gone.integration_key = c.integration_key
        and (gone.target_provider_message_id = i.provider_message_id or gone.target_provider_message_id is null)
        and coalesce(x.provider_timestamp, x.created_at) >= coalesce(r.provider_timestamp, r.created_at))
    and (
      crm_private.is_closing_message(i.body)
      -- A mark is keyed by client and time, so it counts only when nothing
      -- else of this client carries that time.
      or (exists (
          select 1 from crm_private.client_reply_marks m
          where m.artist_id = c.artist_id and m.client_id = c.client_id
            and m.message_at = coalesce(i.provider_timestamp, i.created_at)
            and m.reply_state = 'no_reply_needed')
        and (
          select count(*) from crm_private.client_timeline_items(c.artist_id, c.client_id) x
          where x.occurred_at = coalesce(i.provider_timestamp, i.created_at)
            and x.source in ('communication', 'email', 'gmail', 'gmail_thread', 'enquiry')) = 1)
    )
    and not exists (
      select 1 from crm_private.client_reply_marks m
      where m.artist_id = c.artist_id and m.client_id = c.client_id
        and m.message_at = coalesce(i.provider_timestamp, i.created_at)
        and m.reply_state = 'reply_required'
    );
$fn$;
revoke all on function crm_private.studio_reaction_acknowledged_at(uuid)
  from public, anon, authenticated, service_role;

-- A client reaction is not AI context. Replace exactly one fragment; fail closed
-- if the definition moved.
do $migration$
declare
  v_definition text := pg_get_functiondef('crm_private.client_ai_watermark(uuid,uuid)'::regprocedure);
  v_old constant text := 'where v.client_id = p_client_id';
begin
  if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
    raise exception 'Expected exactly one fragment in client_ai_watermark';
  end if;
  execute replace(v_definition, v_old, v_old || '
              and not (m.direction = ''inbound'' and exists (
                select 1 from crm_private.communication_reaction_targets t where t.message_id = m.id))');
end;
$migration$;
