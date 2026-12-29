-- DRAFT, not a migration. No slot is allocated: it is outside
-- supabase/migrations and the function manifest, and nothing applies it.
-- When a slot is allocated: move it into migrations, add it to the manifest and
-- to the allow-list in supabase/tests/050_rls_roles.sql (authenticated only).
--
-- #1639: a greeting or a studio/work-location question from a contact nobody
-- knows shows in the unmatched queue as a potential enquiry. Read-only and
-- deterministic: no model, no link, card, status or reminder. It answers only
-- "which of these ids", with a reason code. Everything it cannot prove is left
-- out and stays the ordinary unmatched row. Needs the account evidence of
-- 20261228240000.
--
-- Instagram only: a WhatsApp integration names no current account in the
-- database, so a late message of a previous account could not be told apart.

create function public.list_unmatched_potential_enquiries(p_artist_id uuid, p_conversation_ids uuid[])
returns table (conversation_id uuid, reason text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
#variable_conflict use_column
declare
  -- Whole messages only. Anything longer or worded otherwise is left alone.
  v_greeting constant text :=
    '(?:hi|hello|hey|hiya|good (?:morning|afternoon|evening)|привет|здравствуйте|добрый (?:день|вечер)|доброе утро)(?: there)?';
  v_location constant text :=
    '(?:where are you(?: based| located)?|where(?:''s| is) (?:your|the) studio(?: located| based)?|where do you work'
    || '|what(?:''s| is) (?:your|the studio) address|где вы(?: находитесь| работаете)?'
    || '|где (?:находится )?(?:ваша )?студия(?: находится)?|какой у вас адрес)';
  v_end constant text := '[ .!?)]*$';
begin
  perform crm_private.require_role('owner', 'booking_manager', 'read_only');
  if p_artist_id is null or p_conversation_ids is null or cardinality(p_conversation_ids) > 100 then
    raise exception 'an artist and at most 100 conversations are required' using errcode = '22023';
  end if;
  if not public.can_access_artist(p_artist_id) then
    raise exception 'that artist is not available to this account' using errcode = '42501';
  end if;

  return query
  with scope as (
    select c.id, c.artist_id, c.channel, c.integration_key, c.external_contact_id, c.external_username,
      a.workspace_id,
      encode(sha256(convert_to('vishar-provider-account:v1:instagram:'
        || (i.configuration ->> 'instagram_user_id'), 'UTF8')), 'hex') as account_fingerprint
    from public.communication_conversations c
    join public.artists a on a.id = c.artist_id
    join public.artist_integrations i on i.artist_id = c.artist_id and i.integration_key = c.integration_key
      and i.integration_type::text = 'instagram' and i.is_enabled
    where c.id = any (p_conversation_ids) and c.artist_id = p_artist_id and c.channel::text = 'instagram'
      and c.state = 'open' and c.link_state = 'unmatched' and c.client_id is null and c.enquiry_id is null
      and c.not_crm_at is null
  )
  select s.id,
    case when n.body ~ v_location then 'first_contact_location' else 'first_contact_greeting' end
  from scope s
  -- The newest message that is not a reaction, from either side: a reaction is
  -- not new text and neither replaces nor closes what came before it.
  cross join lateral (
    select m.id, m.direction, m.origin, m.message_type, m.attachments, m.provider_message_id,
      coalesce(m.provider_timestamp, m.created_at) as at,
      btrim(regexp_replace(translate(lower(m.body), 'ё’‘', 'е'''''), '\s+', ' ', 'g')) as body
    from public.communication_messages m
    where m.conversation_id = s.id and m.message_type <> 'reaction'
    order by coalesce(m.provider_timestamp, m.created_at) desc, m.created_at desc, m.id desc
    limit 1
  ) n
  join crm_private.communication_account_evidence e
    on e.message_id = n.id and e.artist_id = s.artist_id and e.conversation_id = s.id
    and e.channel = s.channel::text and e.integration_key = s.integration_key
    and e.provider_message_id = n.provider_message_id and e.client_id is null
    and e.account_fingerprint = s.account_fingerprint
  where n.direction = 'inbound' and n.origin = 'contact' and n.message_type = 'text'
    and coalesce(n.attachments, '[]'::jsonb) = '[]'::jsonb
    and n.body ~ ('^(?:' || v_greeting || '|(?:' || v_greeting || '[ ,.!]+)?' || v_location || ')' || v_end)
    -- One newest message, not two of the same moment.
    and (select count(*) from public.communication_messages t
      where t.conversation_id = s.id and t.message_type <> 'reaction'
        and coalesce(t.provider_timestamp, t.created_at) = n.at) = 1
    -- Nothing was ever said back, so this is a first contact.
    and not exists (select 1 from public.communication_messages o
      where o.conversation_id = s.id and o.direction = 'outbound')
    -- No other account is behind the integration, before or after this message.
    and (select x.account_fingerprint from crm_private.communication_account_evidence x
      where x.artist_id = s.artist_id and x.integration_key = s.integration_key and x.channel = s.channel::text
      order by x.recorded_at desc limit 1) = s.account_fingerprint
    and not exists (select 1 from crm_private.communication_account_evidence x
      where x.artist_id = s.artist_id and x.integration_key = s.integration_key and x.channel = s.channel::text
        and x.account_fingerprint <> s.account_fingerprint and x.recorded_at >= e.recorded_at)
    -- Not somebody the CRM already knows under this contact id or handle.
    and not exists (select 1 from public.communication_conversations k
      where k.artist_id = s.artist_id and k.channel = s.channel
        and k.external_contact_id = s.external_contact_id and k.client_id is not null)
    and not exists (select 1 from public.clients cl
      where cl.workspace_id = s.workspace_id and nullif(btrim(s.external_username), '') is not null
        and lower(ltrim(btrim(cl.instagram), '@')) = lower(ltrim(btrim(s.external_username), '@')));
end;
$$;

revoke all on function public.list_unmatched_potential_enquiries(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.list_unmatched_potential_enquiries(uuid, uuid[]) to authenticated;
