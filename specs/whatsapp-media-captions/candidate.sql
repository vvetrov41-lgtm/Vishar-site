-- Isolated candidate, NOT in the protected canonical migration chain.
-- Promote only with a reviewed migration, function manifest and ordered DB gate.
-- Stores genuine signed WhatsApp video/document captions on existing messages.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';

create or replace function public.service_record_whatsapp_media_caption(
  p_artist_id uuid,
  p_integration_key text,
  p_provider_message_id text,
  p_external_contact_id text,
  p_message_type text,
  p_direction text,
  p_caption text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, crm_private
as $function$
declare
  v_message_id uuid;
  v_existing_body text;
  v_caption text := btrim(coalesce(p_caption, ''));
begin
  if not crm_private.is_service_backend() then
    raise exception 'media caption ingestion is backend-only' using errcode = '42501';
  end if;
  if p_artist_id is null
     or coalesce(p_integration_key, '') !~ '^[a-z][a-z0-9_-]{2,79}$'
     or coalesce(p_provider_message_id, '') !~ '^[A-Za-z0-9_=./-]{8,255}$'
     or coalesce(p_external_contact_id, '') !~ '^[0-9]{6,20}$'
     or coalesce(p_message_type, '') not in ('video', 'document')
     or coalesce(p_direction, '') not in ('inbound', 'outbound')
     or v_caption = '' or char_length(v_caption) > 4096 then
    raise exception 'invalid WhatsApp media caption route or body' using errcode = '22023';
  end if;
  perform crm_private.require_active_artist(p_artist_id);
  if not exists (
    select 1 from public.artist_integrations i
    where i.artist_id = p_artist_id
      and i.integration_type =
        crm_private.communication_integration_type('whatsapp'::public.communication_channel)
      and i.integration_key = p_integration_key and i.is_enabled
  ) then
    raise exception 'artist webhook route is unavailable' using errcode = '23503';
  end if;

  -- Identity is the already-recorded, artist-scoped conversation/message.
  -- Never create a conversation or infer an owner from untrusted message data.
  select m.id, m.body into v_message_id, v_existing_body
  from public.communication_messages m
  join public.communication_conversations c on c.id = m.conversation_id
  where m.artist_id = p_artist_id and c.artist_id = p_artist_id
    and m.channel = 'whatsapp'::public.communication_channel
    and c.channel = 'whatsapp'::public.communication_channel
    and c.external_contact_id = p_external_contact_id
    -- Existing outbound echo ingestion preserves an older conversation key.
    -- The independently validated active route and signed contact ID govern
    -- the echo, without relying on that stale conversation value.
    and (p_direction = 'outbound' or c.integration_key = p_integration_key)
    and m.provider_message_id = p_provider_message_id
    and m.message_type = p_message_type
    and m.direction::text = p_direction
    and m.origin::text = case
      when p_direction = 'inbound' then 'contact' else 'provider_app' end
  for update of m;

  if not found then
    -- The existing echo RPC reports (changed=false,message_id=null) for both
    -- unknown contacts and duplicate provider IDs. Explicitly distinguish
    -- an absent unknown contact from a stored message whose shape changed.
    if p_direction = 'outbound'
       and not exists (
         select 1 from public.communication_conversations c
         where c.artist_id = p_artist_id
           and c.channel = 'whatsapp'::public.communication_channel
           and c.external_contact_id = p_external_contact_id
       )
       and not exists (
         select 1 from public.communication_messages m
         where m.artist_id = p_artist_id
           and m.channel = 'whatsapp'::public.communication_channel
           and m.provider_message_id = p_provider_message_id
       ) then
      return jsonb_build_object('recorded', false, 'changed', false,
                                'reason', 'unknown_contact');
    end if;
    return jsonb_build_object('recorded', false, 'changed', false,
                              'reason', 'message_not_found');
  end if;
  if v_existing_body is not null and v_existing_body <> v_caption then
    raise exception 'provider media caption conflicts with saved body' using errcode = '23514';
  end if;
  if v_existing_body is null then
    update public.communication_messages
    set body = v_caption, updated_at = now()
    where id = v_message_id;
  end if;
  return jsonb_build_object('recorded', true, 'changed', v_existing_body is null);
end;
$function$;

revoke all on function public.service_record_whatsapp_media_caption(
  uuid, text, text, text, text, text, text
) from public, anon, authenticated, service_role;
grant execute on function public.service_record_whatsapp_media_caption(
  uuid, text, text, text, text, text, text
) to service_role;
comment on function public.service_record_whatsapp_media_caption(
  uuid, text, text, text, text, text, text
) is 'Service-only retention of video/document captions on artist/route/id-matched WhatsApp messages, without downloading media.';
commit;
