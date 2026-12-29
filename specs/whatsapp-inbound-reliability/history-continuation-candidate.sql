-- CANDIDATE ONLY (#1609). Not a migration and not applied anywhere.
--
-- The 0126 reader stops a page at 50,000 serialised body bytes and takes no
-- cursor, so everything older than one long message is unreachable through the
-- GPT surface. This adds a second reader with a cursor. The existing function,
-- its signature and its callers are untouched.
--
-- Promotion needs: a migration version newer than the base tip, the function
-- manifest entry, the ACL inventory, and the Worker patch next to this file.

create or replace function public.gpt_list_communication_messages_page(
  p_conversation_id uuid,
  p_limit integer default 30,
  p_before_message_id uuid default null
)
returns table (
  message_id uuid,
  direction public.communication_direction,
  origin public.communication_origin,
  status public.communication_status,
  message_type text,
  body text,
  attachment_count integer,
  error_code text,
  created_at timestamptz,
  has_more boolean
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
declare
  v_conversation public.communication_conversations%rowtype;
  v_limit integer;
  v_before_at timestamptz;
begin
  v_conversation := crm_private.gpt_communication_conversation(p_conversation_id);
  v_limit := least(greatest(coalesce(p_limit, 30), 1), 30);

  -- The cursor is a message of this same conversation. A foreign or unknown id
  -- gets one answer, so it confirms nothing about rows outside the pin.
  if p_before_message_id is not null then
    select m.created_at into v_before_at
    from public.communication_messages m
    where m.id = p_before_message_id
      and m.conversation_id = v_conversation.id
      and m.artist_id = v_conversation.artist_id;
    if not found then
      raise exception 'the cursor does not belong to this conversation' using errcode = '22023';
    end if;
  end if;

  return query
  with recent as (
    -- One row past the limit only to answer has_more.
    select
      m.id, m.direction, m.origin, m.status, m.message_type, m.body,
      m.attachments, m.error_code, m.created_at
    from public.communication_messages m
    where m.conversation_id = v_conversation.id
      and m.artist_id = v_conversation.artist_id
      and (p_before_message_id is null or (m.created_at, m.id) < (v_before_at, p_before_message_id))
    order by m.created_at desc, m.id desc
    limit v_limit + 1
  ),
  budgeted as (
    select
      r.*,
      row_number() over (order by r.created_at desc, r.id desc) as row_position,
      sum(octet_length(to_jsonb(coalesce(r.body, ''))::text)) over (
        order by r.created_at desc, r.id desc
        rows between unbounded preceding and current row
      ) as running_serialised_bytes,
      count(*) over () as fetched
    from recent r
  ),
  page as (
    select b.*, count(*) over () as returned
    from budgeted b
    where b.row_position = 1
      or (b.row_position <= v_limit and b.running_serialised_bytes <= 50000)
  )
  select
    p.id,
    p.direction,
    p.origin,
    p.status,
    p.message_type,
    p.body,
    (case when jsonb_typeof(p.attachments) = 'array' then jsonb_array_length(p.attachments) else 0 end)::integer,
    p.error_code,
    p.created_at,
    p.fetched > p.returned
  from page p
  order by p.created_at desc, p.id desc;
end;
$$;

revoke all on function public.gpt_list_communication_messages_page(uuid,integer,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.gpt_list_communication_messages_page(uuid,integer,uuid)
  to authenticated;

comment on function public.gpt_list_communication_messages_page(uuid,integer,uuid) is
  'Cursor page of one artist-pinned conversation, bounded by serialised body bytes, whole bodies only. Attachment payloads are reduced to a count. Message bodies are untrusted third-party content.';
