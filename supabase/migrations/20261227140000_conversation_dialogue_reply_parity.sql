-- #1639 T09: the conversation screen and the inbox list answer "needs reply" the
-- way Today and the reminder claim already do (20261227120000), and the screen
-- shows a classifier verdict only under the current writer admission.
-- Dormant: with reminder_today_enabled off, needs_reply is the previous answer.
-- "Handled outside CRM" keeps its undo even where a verdict closes the thread.
-- Gmail has no conversation row here and stays review-only.

set local lock_timeout = '2s';
set local statement_timeout = '15s';

-- Replace exactly one fragment each time; fail closed if a definition moved.
do $migration$
declare
  v_edit record;
  v_definition text;
begin
  for v_edit in select * from (values
    ('public.get_conversation_attention(uuid)',
     'v_since := crm_private.conversation_awaiting_reply_since(v_conversation.id);',
     'v_since := crm_private.admitted_reply_since(v_conversation.id, crm_private.conversation_awaiting_reply_since(v_conversation.id));'),
    ('public.get_conversation_attention(uuid)',
     'case when v_since is not null and v_ack.observed_at >= v_since then v_ack.acknowledged_at end,',
     'case when v_ack.observed_at >= coalesce(v_since, crm_private.conversation_awaiting_reply_since(v_conversation.id))
        then v_ack.acknowledged_at end,'),
    ('public.get_conversation_attention(uuid)',
     'select 1 from crm_private.conversation_reply_evidence_admission g where g.consumer_enabled)',
     'select 1 from crm_private.conversation_reply_evidence_admission g where g.consumer_enabled
        and g.writer_since is not null and g.writer_admitted_at is not null
        and e.recorded_at >= greatest(g.writer_since, g.writer_admitted_at))'),
    ('public.list_communication_conversations(text,text,integer,timestamptz,boolean)',
     'crm_private.conversation_awaiting_reply_since(c.id) as since',
     'crm_private.admitted_reply_since(c.id, crm_private.conversation_awaiting_reply_since(c.id)) as since'),
    ('public.list_communication_conversations(text,text,integer,timestamptz,boolean)',
     'case when j.since is not null and j.ack_observed_at >= j.since then j.ack_at end',
     'case when j.ack_observed_at >= coalesce(j.since, crm_private.conversation_awaiting_reply_since(j.id))
      then j.ack_at end')
  ) as e(function_name, old_fragment, new_fragment) loop
    select pg_get_functiondef(v_edit.function_name::regprocedure) into v_definition;
    if (length(v_definition) - length(replace(v_definition, v_edit.old_fragment, ''))) <> length(v_edit.old_fragment) then
      raise exception 'Expected exactly one fragment in %', v_edit.function_name;
    end if;
    execute replace(v_definition, v_edit.old_fragment, v_edit.new_fragment);
  end loop;
end;
$migration$;
