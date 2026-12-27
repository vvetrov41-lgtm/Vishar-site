-- A WhatsApp reaction carries the id of the message it was put on; removing it
-- sends the same event without an emoji. Both were dropped at ingestion, so
-- studio_reaction_acknowledged_at matched reactions by time alone.
--
-- From here a WhatsApp reaction keeps its target, emoji and account:
--  * a studio reaction can close only that exact client message, on the same
--    account and conversation, and not after it was removed. The existing
--    wording rules still apply, so a question stays open;
--  * no readable target or emoji closes nothing;
--  * a client reaction moves neither the conversation's activity times (so it
--    is not unread, and the reply window is not extended) nor the AI context.
-- Reactions stored earlier have no metadata and keep the previous rule; no
-- target is guessed for them. Instagram reaction events are still not stored.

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
  v_before public.communication_conversations%rowtype;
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
  v_target := case when p_target_provider_message_id ~ '^[A-Za-z0-9_=./-]{8,255}$'
    then p_target_provider_message_id end;
  v_emoji := left(nullif(btrim(p_emoji), ''), 32);

  -- Locked so that restoring the activity times cannot undo a concurrent message.
  select c.* into v_before from public.communication_conversations c
  where c.artist_id = p_artist_id and c.channel = 'whatsapp' and c.external_contact_id = p_contact_wa_id
  for update;

  if p_direction = 'inbound' then
    v_receipt := public.record_communication_inbound_message(
      p_artist_id, 'whatsapp', p_integration_key, p_contact_wa_id,
      p_provider_message_id, p_provider_timestamp, 'reaction', null);
    update public.communication_conversations c
    set last_inbound_at = v_before.last_inbound_at,
        last_message_at = coalesce(v_before.last_message_at, c.last_message_at)
    where c.id = (v_receipt->>'conversation_id')::uuid;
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
    join public.communication_conversations c on c.id = m.conversation_id
    where t.message_id = m.id and m.artist_id = p_artist_id and m.channel = 'whatsapp'
      and m.provider_message_id = p_provider_message_id and m.direction::text = p_direction
      and c.external_contact_id = p_contact_wa_id and t.integration_key = p_integration_key
      and t.target_provider_message_id = v_target
      and p_provider_timestamp >= m.provider_timestamp;
  end if;

  return v_receipt;
end;
$$;
revoke all on function public.service_record_whatsapp_reaction(uuid, text, text, text, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.service_record_whatsapp_reaction(uuid, text, text, text, timestamptz, text, text, text)
  to service_role;

-- Replace exactly one fragment each; fail closed if a definition moved.
do $migration$
declare
  v_edit record;
  v_definition text;
begin
  for v_edit in select * from (values
    ('crm_private.studio_reaction_acknowledged_at(uuid)',
     'and r.message_type = ''reaction''',
     'and r.message_type = ''reaction''
    and not exists (
      select 1 from crm_private.communication_reaction_targets t
      where t.message_id = r.id and (t.emoji is null
        or t.integration_key is distinct from c.integration_key
        or t.target_provider_message_id is distinct from i.provider_message_id))
    and not exists (
      select 1 from crm_private.communication_reaction_targets t
      join public.communication_messages x on x.id = t.message_id
      where x.conversation_id = i.conversation_id and x.artist_id = i.artist_id and x.direction = ''outbound''
        and t.emoji is null and t.integration_key = c.integration_key
        and t.target_provider_message_id = i.provider_message_id
        and coalesce(x.provider_timestamp, x.created_at) >= coalesce(r.provider_timestamp, r.created_at))'),
    ('crm_private.client_ai_watermark(uuid,uuid)',
     'where v.client_id = p_client_id',
     'where v.client_id = p_client_id
              and not (m.direction = ''inbound'' and exists (
                select 1 from crm_private.communication_reaction_targets t where t.message_id = m.id))')
  ) as e(function_name, old_fragment, new_fragment) loop
    select pg_get_functiondef(v_edit.function_name::regprocedure) into v_definition;
    if (length(v_definition) - length(replace(v_definition, v_edit.old_fragment, ''))) <> length(v_edit.old_fragment) then
      raise exception 'Expected exactly one fragment in %', v_edit.function_name;
    end if;
    execute replace(v_definition, v_edit.old_fragment, v_edit.new_fragment);
  end loop;
end;
$migration$;
