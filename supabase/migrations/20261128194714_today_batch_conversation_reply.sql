-- Replace only the Today conversation projection. The scalar helper remains
-- the reference for reply semantics and is unchanged for other callers.
-- Preserve function identity, owner, search_path, volatility, ACL and callers.
-- Fail closed if the reviewed source or rules have changed.
do $migration$
declare
  v_oid regprocedure := 'crm_private.pulse_items(uuid,boolean,boolean,timestamptz)'::regprocedure;
  v_scalar regprocedure := 'crm_private.conversation_awaiting_reply_since(uuid)'::regprocedure;
  v_definition text;
  v_old constant text := $old$  conv as (
    select c.*, crm_private.conversation_awaiting_reply_since(c.id) as awaiting_since
    from public.communication_conversations c
    where c.artist_id = p_artist_id and c.state = 'open'
  ),$old$;
  v_new constant text := $new$  conv_scope as materialized (
    select c.* from public.communication_conversations c
    where c.artist_id = p_artist_id and c.state = 'open'
  ),
  conv_latest as materialized (
    select c.id as conversation_id, m.id as inbound_id, m.body as inbound_body,
           m.message_type as inbound_type, coalesce(m.provider_timestamp,m.created_at) as inbound_at
    from conv_scope c join lateral (
      select m.id,m.body,m.message_type,m.provider_timestamp,m.created_at
      from public.communication_messages m
      where m.conversation_id=c.id and m.direction='inbound'
        and crm_private.communication_event_is_actionable(m.message_type)
      order by coalesce(m.provider_timestamp,m.created_at) desc,m.id desc limit 1
    ) m on true
  ),
  conv_studio as materialized (
    select x.*,crm_private.conversation_last_studio_reply_at(x.conversation_id) as studio_at,
      coalesce(x.inbound_type='text' and
        btrim(regexp_replace(lower(x.inbound_body),'[[:space:].!,]+',' ','g')) ~ '^((ok(ay)? )?(mate )?(thanks|thank you|cheers)( mate)?|never mind i found (it|the (button|door|exit|entrance))( (ha ha|haha))?( (thanks|thank you|cheers))?)$',false) as is_explicit_close
    from conv_latest x
  ),
  conv_reply as materialized (
    select x.conversation_id, case
      when x.inbound_at is not null
        and x.inbound_at > coalesce(x.studio_at,'-infinity'::timestamptz)
        and crm_private.inbound_message_handled_by_booking(x.inbound_id) is null
        and crm_private.studio_reaction_acknowledged_at(x.inbound_id) is null
        and not (
          x.studio_at is not null and x.inbound_at <= x.studio_at + interval '24 hours'
          and (x.is_explicit_close or crm_private.is_short_reply_acknowledgement(x.inbound_body))
          and not exists (
            select 1 from conv_scope c
            join crm_private.client_reply_marks m on m.artist_id=c.artist_id and m.client_id=c.client_id
            where c.id=x.conversation_id and c.client_id is not null
              and m.message_at=x.inbound_at and m.reply_state='reply_required'
              and (m.source is distinct from 'classifier' or not x.is_explicit_close)
          )
        ) then x.inbound_at end as awaiting_since
    from conv_studio x
  ),
  conv as (
    select c.*,r.awaiting_since from conv_scope c
    left join conv_reply r on r.conversation_id=c.id
  ),$new$;
begin
  if (select md5(prosrc) from pg_proc where oid=v_oid) is distinct from 'e2b151e6ace4b53856ee4206d38e910a'
     or (select md5(prosrc) from pg_proc where oid=v_scalar) is distinct from 'ea18b8b41fba077a5aea2f711e221237' then
    raise exception 'Today pulse source changed; re-review batch optimization';
  end if;
  select pg_get_functiondef(v_oid) into v_definition;
  if (length(v_definition)-length(replace(v_definition,v_old,''))) <> length(v_old) then
    raise exception 'Expected exactly one Today conversation projection';
  end if;
  execute replace(v_definition,v_old,v_new);
end;
$migration$;
