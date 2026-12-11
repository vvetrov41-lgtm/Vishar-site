-- Experimental private read helper. NOT an installed migration or public RPC.
-- The caller still owns actual byte checks, write authorization, generation
-- fencing, locking/transaction rechecks and trusted backend identity.
-- No caller-supplied path and no general source URL.
create or replace function crm_private.client_reference_message_source_candidate(
  p_artist_id uuid, p_client_id uuid, p_message_id uuid
) returns table(message_id uuid, storage_path text)
language sql stable security invoker
set search_path = pg_catalog, public, crm_private
as $$
  select m.id, m.media_path
  from public.communication_messages m
  join public.communication_conversations c
    on c.id = m.conversation_id and c.artist_id = m.artist_id
      and c.channel = m.channel
  where auth.uid() is not null
    and public.can_manage_artist(p_artist_id)
    and crm_private.client_in_artist_scope(p_client_id, p_artist_id)
    and m.id = p_message_id
    and m.artist_id = p_artist_id
    and c.client_id = p_client_id
    and c.link_state = 'linked'
    and m.channel::text in ('whatsapp', 'instagram')
    and m.media_state = 'stored'
    and m.media_path ~ ('^artists/' || m.artist_id::text || '/messages/' || m.id::text || '\.(jpg|png|webp)$')
    and exists (
      select 1 from storage.objects o
      where o.bucket_id = 'communication-media' and o.name = m.media_path
    );
$$;
revoke all on function crm_private.client_reference_message_source_candidate(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
