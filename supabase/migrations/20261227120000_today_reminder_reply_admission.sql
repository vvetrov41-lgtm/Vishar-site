-- #1639 T07: Today, the unanswered-reply sweep and the reminder claim read the
-- same exact-event attention decision. Off by default, and off means the
-- previous answer, unchanged.
--
-- Admitted, it only does two things:
--  * drops a waiting thread when a current classifier verdict closes its one
--    newest text message (exact account, channel and context);
--  * keeps a thread waiting when an earlier message is still unanswered and
--    only the newest one looked closed.
-- Everything else, including needs_review, stays as it was. Gmail is untouched.
-- A verdict counts only while the writer is admitted and only if it was
-- recorded since that admission last changed, here and in the attention list.
-- The claim and the recorder also require a job created since then, so a job
-- claimed under an earlier admission cannot finish into the current one.
-- Rollback: set reminder_today_enabled back to false. A queued reminder already
-- cancelled at claim is not recreated.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

alter table crm_private.conversation_reply_evidence_admission
  add column reminder_today_enabled boolean not null default false;

-- Stamped by the database, so re-admitting with an earlier date cannot bring
-- back a verdict recorded before the writer was switched off.
alter table crm_private.conversation_reply_evidence_admission
  add column writer_admitted_at timestamptz;
update crm_private.conversation_reply_evidence_admission
  set writer_admitted_at = clock_timestamp() where writer_since is not null;

create function crm_private.stamp_reply_writer_admission()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.writer_since is distinct from old.writer_since then
    new.writer_admitted_at := case when new.writer_since is not null then clock_timestamp() end;
  end if;
  return new;
end;
$$;
revoke all on function crm_private.stamp_reply_writer_admission() from public, anon, authenticated, service_role;
create trigger stamp_reply_writer_admission
  before update on crm_private.conversation_reply_evidence_admission
  for each row execute function crm_private.stamp_reply_writer_admission();

create function crm_private.admitted_reply_since(p_conversation_id uuid, p_current timestamptz)
returns timestamptz
language sql
stable
security definer
set search_path = pg_catalog, public, crm_private
as $$
  select case
    when not exists (select 1 from crm_private.conversation_reply_evidence_admission g
                     where g.reminder_today_enabled) then p_current
    when p_current is not null then case when exists (
      select 1
      from crm_private.resolve_conversation_attention(p_conversation_id) r
      join public.communication_messages m on m.id = r.message_id
      join public.communication_conversations c on c.id = m.conversation_id
      where r.state = 'no_reply_needed' and r.reason = 'classifier'
        -- A question or an operator's own mark outranks the classifier.
        and m.message_type = 'text' and m.body !~ '[?¿؟]'
        and not exists (
          select 1 from crm_private.client_reply_marks k
          where k.artist_id = c.artist_id and k.client_id = c.client_id and k.message_at = r.event_at
            and k.source = 'operator' and k.reply_state = 'reply_required')
    ) then null else p_current end
    else (
      select latest.at
      from public.communication_conversations c
      cross join lateral (
        select m.id, coalesce(m.provider_timestamp, m.created_at) as at
        from public.communication_messages m
        where m.conversation_id = c.id and m.direction = 'inbound'
          and crm_private.communication_event_is_actionable(m.message_type)
        order by coalesce(m.provider_timestamp, m.created_at) desc, m.id desc
        limit 1
      ) latest
      cross join lateral (select crm_private.conversation_last_studio_reply_at(c.id) as at) studio
      where c.id = p_conversation_id and c.state = 'open'
        and not crm_private.conversation_hidden_as_not_crm(c.not_crm_at, c.client_id, c.enquiry_id)
        and latest.at > coalesce(studio.at, '-infinity'::timestamptz)
        and exists (
          select 1 from public.communication_messages e
          where e.conversation_id = c.id and e.direction = 'inbound' and e.id <> latest.id
            and crm_private.communication_event_is_actionable(e.message_type)
            and coalesce(e.provider_timestamp, e.created_at) > coalesce(studio.at, '-infinity'::timestamptz)
            and not coalesce(crm_private.is_short_reply_acknowledgement(e.body), false)
            and crm_private.inbound_message_handled_by_booking(e.id) is null
            and crm_private.studio_reaction_acknowledged_at(e.id) is null
            and not exists (
              select 1 from public.attention_acknowledgements k
              where k.artist_id = c.artist_id and k.item_kind = 'conversation_reply'
                and k.entity_id = c.id and k.observed_at >= coalesce(e.provider_timestamp, e.created_at)))
    )
  end;
$$;
revoke all on function crm_private.admitted_reply_since(uuid, timestamptz)
  from public, anon, authenticated, service_role;

-- Wrap the two places that decide "waiting", narrow the resolver's verdict and
-- the evidence claim and recorder; fail closed if any of them moved.
do $migration$
declare
  v_oid regprocedure;
  v_definition text;
  v_old text;
  v_new text;
begin
  foreach v_oid in array array[
    'crm_private.unanswered_waiting_since(text,uuid,uuid)'::regprocedure,
    'crm_private.pulse_items(uuid,boolean,boolean,timestamptz)'::regprocedure,
    'crm_private.resolve_conversation_attention(uuid)'::regprocedure,
    'crm_private.bind_reply_evidence_claim()'::regprocedure,
    'public.service_record_client_reply_state(uuid,text)'::regprocedure
  ] loop
    if v_oid = 'crm_private.unanswered_waiting_since(text,uuid,uuid)'::regprocedure then
      v_old := 'select crm_private.conversation_awaiting_reply_since(c.id) as since';
      v_new := 'select crm_private.admitted_reply_since(c.id, crm_private.conversation_awaiting_reply_since(c.id)) as since';
    elsif v_oid = 'crm_private.resolve_conversation_attention(uuid)'::regprocedure then
      v_old := 'and e.context_watermark = crm_private.client_ai_watermark(e.artist_id, e.client_id)) as verdict';
      v_new := 'and e.context_watermark = crm_private.client_ai_watermark(e.artist_id, e.client_id)
          and exists (select 1 from crm_private.conversation_reply_evidence_admission g
            where g.writer_since is not null and g.writer_admitted_at is not null
              and e.recorded_at >= greatest(g.writer_since, g.writer_admitted_at))) as verdict';
    elsif v_oid = 'crm_private.bind_reply_evidence_claim()'::regprocedure then
      v_old := 'where a.writer_since is not null and new.created_at >= a.writer_since) then';
      v_new := 'where a.writer_since is not null and a.writer_admitted_at is not null
      and new.created_at >= greatest(a.writer_since, a.writer_admitted_at)) then';
    elsif v_oid = 'public.service_record_client_reply_state(uuid,text)'::regprocedure then
      v_old := 'where a.writer_since is not null and v_job.created_at >= a.writer_since)';
      v_new := 'where a.writer_since is not null and a.writer_admitted_at is not null
        and v_job.created_at >= greatest(a.writer_since, a.writer_admitted_at))';
    else
      v_old := 'select c.*,r.awaiting_since from conv_scope c';
      v_new := 'select c.*,crm_private.admitted_reply_since(c.id,r.awaiting_since) as awaiting_since from conv_scope c';
    end if;
    select pg_get_functiondef(v_oid) into v_definition;
    if (length(v_definition) - length(replace(v_definition, v_old, ''))) <> length(v_old) then
      raise exception 'Expected exactly one reply projection in %', v_oid;
    end if;
    execute replace(v_definition, v_old, v_new);
  end loop;
end;
$migration$;
