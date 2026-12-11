-- Disposable isolated-schema candidate, NOT a production migration.
-- Preserve ordinary legacy limits. Only authenticated inbound WhatsApp
-- text may use the extended budget; 96 KiB encoded text leaves headroom
-- below the current 128 KiB action gateway single-response limit.
-- This is not the provider maximum. Larger events require the durable
-- receipt route and a chunked reader, never truncation or success on loss.
begin;
-- Candidate operational limits; confirm against the actual release runner.
-- Fail closed on contention rather than waiting indefinitely for a write lock.
set local lock_timeout = '2s';
set local statement_timeout = '15s';
alter table public.communication_messages
  drop constraint communication_messages_body_length,
  add constraint communication_messages_body_length check (
    body is null or char_length(body) <= 4096
    or (channel='whatsapp' and direction='inbound' and origin='contact'
        and message_type='text' and char_length(body)<=65536
        and octet_length(to_jsonb(body)::text)<=98304)
  );

create or replace function public.record_communication_inbound_message(
  p_artist_id uuid,
  p_channel text,
  p_integration_key text,
  p_external_contact_id text,
  p_provider_message_id text,
  p_provider_timestamp timestamptz,
  p_message_type text,
  p_body text default null,
  p_attachments jsonb default '[]'::jsonb,
  p_provider_referral jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_channel public.communication_channel;
  v_conversation_id uuid;
  v_message_id uuid;
  v_existing public.communication_messages%rowtype;
  v_body text;
  v_attachments jsonb;
  v_referral jsonb;
  v_changed boolean := false;
begin
  if not crm_private.is_service_backend() then
    raise exception 'communication ingestion is backend-only'
      using errcode = '42501';
  end if;

  if p_artist_id is null then
    raise exception 'artist id is required' using errcode = '22023';
  end if;
  if p_channel is null or p_channel not in ('whatsapp', 'instagram') then
    raise exception 'a supported channel is required' using errcode = '22023';
  end if;
  v_channel := p_channel::public.communication_channel;

  if coalesce(p_integration_key, '') !~ '^[a-z][a-z0-9_-]{2,79}$' then
    raise exception 'a safe integration key is required' using errcode = '22023';
  end if;
  if coalesce(p_provider_message_id, '') !~ '^[A-Za-z0-9_=./-]{8,255}$' then
    raise exception 'a valid provider message id is required' using errcode = '22023';
  end if;
  if p_provider_timestamp is null or p_provider_timestamp > now() + interval '5 minutes' then
    raise exception 'a valid provider timestamp is required' using errcode = '22023';
  end if;
  if coalesce(p_message_type, '') !~ '^[a-z][a-z0-9_]{1,31}$' then
    raise exception 'a safe message type is required' using errcode = '22023';
  end if;

  -- Only a text message carries text. Every other provider message type is
  -- recorded by shape so the CRM timeline stays honest about what arrived
  -- without inventing a body for it.
  if p_message_type = 'text' then
    if p_channel = 'whatsapp' then
      -- Retain the actual provider text, including formatting and spaces.
      v_body := coalesce(p_body, '');
      if btrim(v_body) = '' or char_length(v_body) > 65536
         or octet_length(to_jsonb(v_body)::text) > 98304 then
        raise exception 'a valid text message body is required' using errcode = '22023';
      end if;
    else
      v_body := btrim(coalesce(p_body, ''));
      if v_body = '' or char_length(v_body) > 4096 then
        raise exception 'a valid text message body is required' using errcode = '22023';
      end if;
    end if;
  else
    if p_body is not null then
      raise exception 'non-text webhook messages must not carry body text'
        using errcode = '22023';
    end if;
    v_body := null;
  end if;

  v_attachments := coalesce(p_attachments, '[]'::jsonb);
  if jsonb_typeof(v_attachments) <> 'array' or jsonb_array_length(v_attachments) > 16 then
    raise exception 'attachment metadata is not in the expected form' using errcode = '22023';
  end if;

  v_referral := p_provider_referral;
  if v_referral is not null and jsonb_typeof(v_referral) <> 'object' then
    raise exception 'referral metadata is not in the expected form' using errcode = '22023';
  end if;

  perform crm_private.require_active_artist(p_artist_id);

  if not exists (
    select 1
    from public.artist_integrations i
    where i.artist_id = p_artist_id
      and i.integration_type = crm_private.communication_integration_type(v_channel)
      and i.integration_key = p_integration_key
      and i.is_enabled
  ) then
    raise exception 'artist webhook route is unavailable'
      using errcode = '23503';
  end if;

  insert into public.communication_conversations (
    artist_id, channel, integration_key, external_contact_id,
    last_message_at, last_inbound_at, provider_referral
  ) values (
    p_artist_id,
    v_channel,
    p_integration_key,
    p_external_contact_id,
    p_provider_timestamp,
    p_provider_timestamp,
    v_referral
  )
  on conflict (artist_id, channel, external_contact_id) do update
  set integration_key = excluded.integration_key,
      last_message_at = greatest(
        coalesce(public.communication_conversations.last_message_at, '-infinity'::timestamptz),
        excluded.last_message_at
      ),
      last_inbound_at = greatest(
        coalesce(public.communication_conversations.last_inbound_at, '-infinity'::timestamptz),
        excluded.last_inbound_at
      ),
      -- First-touch attribution wins. A later referral never overwrites the
      -- one that actually opened the conversation.
      provider_referral = coalesce(
        public.communication_conversations.provider_referral,
        excluded.provider_referral
      ),
      updated_at = now()
  returning id into v_conversation_id;

  insert into public.communication_messages (
    conversation_id, artist_id, channel, direction, origin, status,
    message_type, body, attachments, provider_message_id, provider_timestamp
  ) values (
    v_conversation_id,
    p_artist_id,
    v_channel,
    'inbound'::public.communication_direction,
    'contact'::public.communication_origin,
    'received'::public.communication_status,
    p_message_type,
    v_body,
    v_attachments,
    p_provider_message_id,
    p_provider_timestamp
  )
  on conflict (artist_id, channel, provider_message_id) do nothing
  returning id into v_message_id;

  if v_message_id is not null then
    v_changed := true;
  else
    select m.* into v_existing
    from public.communication_messages m
    where m.artist_id = p_artist_id
      and m.channel = v_channel
      and m.provider_message_id = p_provider_message_id;

    if not found
       or v_existing.conversation_id <> v_conversation_id
       or v_existing.direction <> 'inbound'::public.communication_direction
       or v_existing.origin <> 'contact'::public.communication_origin then
      raise exception 'provider message id conflicts with an existing message'
        using errcode = '23514';
    end if;

    -- A replay must not acknowledge a different extended body or timestamp.
    -- Limit the change to extended inbound WhatsApp messages so historical
    -- short-body normalization and the other channel keep their contract.
    if p_channel = 'whatsapp'
       and (char_length(coalesce(v_body, '')) > 4096
         or char_length(coalesce(v_existing.body, '')) > 4096)
       and (v_existing.message_type is distinct from p_message_type
         or v_existing.body is distinct from v_body
         or v_existing.provider_timestamp is distinct from p_provider_timestamp) then
      raise exception 'provider message id conflicts with an existing extended message'
        using errcode = '23514';
    end if;

    v_message_id := v_existing.id;
  end if;

  return jsonb_build_object(
    'message_id', v_message_id,
    'conversation_id', v_conversation_id,
    'changed', v_changed
  );
end;
$$;
commit;
