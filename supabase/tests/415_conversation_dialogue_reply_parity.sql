-- 415_conversation_dialogue_reply_parity.sql
--
-- #1639 T09: the conversation screen and the inbox list agree with Today and the
-- reminder claim, across a writer re-admission. Synthetic, rolled back.

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.clients (id, full_name, email) values
  ('f4011111-1111-4111-8111-111111111111', 'Verdict Client', 'verdict-412@example.test');
insert into auth.users (id, email) values
  ('f4091111-1111-4111-8111-111111111111', 'verdict-owner-412@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('f4091111-1111-4111-8111-111111111111', 'verdict-owner-412@example.test', 'Verdict Owner', 'owner', true);
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'f4021111-1111-4111-8111-111111111111', 'f4011111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'ENQ-2099-4120', 'f4031111-1111-4111-8111-111111111111',
  repeat('f', 64), 'converted', 'complete', 'Verdict Client', 'verdict-412@example.test', '2026-08-05', now()
);

-- Classifier reply state becomes an explicit mark on the message the job saw.
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4061111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'f4011111-1111-4111-8111-111111111111', 'linked', 'vladimir-production', '447700900412');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('f4071111-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'Thanks, see you then!', now() - interval '2 hours');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts
)
select 'f4081111-1111-4111-8111-111111111111', a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111',
       'refresh_client_ai_state', 'verdict-412:event',
       crm_private.client_ai_watermark('a1111111-1111-4111-8111-111111111111', 'f4011111-1111-4111-8111-111111111111'),
       'succeeded', 1
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';



create function pg_temp.message(p_id uuid, p_direction text, p_body text, p_ago interval, p_conversation uuid default 'f4061111-1111-4111-8111-111111111111') returns void language sql as $$
  insert into public.communication_messages (id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp)
  select p_id, c.id, c.artist_id, c.channel, p_direction::public.communication_direction,
    case p_direction when 'inbound' then 'contact' else 'crm' end::public.communication_origin,
    case p_direction when 'inbound' then 'received' else 'delivered' end::public.communication_status,
    p_body, now() - p_ago
  from public.communication_conversations c where c.id = p_conversation;
$$;
create function pg_temp.classify(p_state text) returns void language plpgsql as $$
declare v_job uuid := gen_random_uuid();
begin
  insert into public.crm_agent_jobs (id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts, created_at)
  select v_job, a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111', 'refresh_client_ai_state', 'attn-413:' || v_job,
    crm_private.client_ai_watermark(a.id, 'f4011111-1111-4111-8111-111111111111'), 'succeeded', 1, clock_timestamp()
  from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
  update public.crm_agent_jobs set status = 'processing', lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes' where id = v_job;
  update public.crm_agent_jobs set status = 'succeeded', lease_token = null, lease_until = null where id = v_job;
  perform public.service_record_client_reply_state(v_job, p_state);
end;
$$;
-- Noon tomorrow London time: outside quiet hours and inside the 72 h window.
create function pg_temp.noon() returns timestamptz language sql stable as $$
  select (date_trunc('day', now() at time zone 'Europe/London') + interval '36 hours') at time zone 'Europe/London';
$$;
-- waiting / today / reminder-at-claim for the one thread, as three letters.
create function pg_temp.seen() returns text language sql as $$
  with w as (select crm_private.unanswered_waiting_since('conversation', 'a1111111-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111') as since)
  select case when w.since is not null then 'w' else '-' end
    || case when exists (select 1 from jsonb_array_elements(crm_private.pulse_items('a1111111-1111-4111-8111-111111111111', false, false, pg_temp.noon())) x
                         where x->>'key' = 'reply-f4061111-1111-4111-8111-111111111111') then 't' else '-' end
    || case when crm_private.unanswered_reminder_is_current(jsonb_populate_record(null::public.notifications, jsonb_build_object(
         'notification_type', 'client.reply_overdue', 'entity_type', 'conversation',
         'artist_id', 'a1111111-1111-4111-8111-111111111111', 'entity_id', 'f4061111-1111-4111-8111-111111111111',
         'dedupe_key', 'unanswered:conversation:f4061111-1111-4111-8111-111111111111:'
           || coalesce(floor(extract(epoch from w.since))::bigint::text, '0') || ':6h:x')), pg_temp.noon()) then 'r' else '-' end
  from w;
$$;
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
-- The shared fixture's opening message goes well before this exchange.
update public.communication_messages set provider_timestamp = now() - interval '2 days' where id = 'f4071111-1111-4111-8111-111111111111';
select pg_temp.message('f4071111-1111-4111-8111-111111111112', 'outbound', 'How is it healing?', interval '9 hours');
select pg_temp.message('f4071111-1111-4111-8111-111111111113', 'inbound', 'All healed nicely, no issues at all', interval '8 hours');
select pg_temp.classify('no_reply_needed');

-- Screen / inbox list / verdict hint for the one thread, as the owner sees it.
create function pg_temp.screen() returns text language plpgsql as $$
declare v jsonb; v_list boolean;
begin
  perform set_config('request.jwt.claims', '{"role":"authenticated","sub":"f4091111-1111-4111-8111-111111111111"}', true);
  v := public.get_conversation_attention('f4061111-1111-4111-8111-111111111111');
  select l.needs_reply into v_list from public.list_communication_conversations(null, null, 100, null, null) l
    where l.id = 'f4061111-1111-4111-8111-111111111111';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  return case when (v->>'needs_reply')::boolean then 'w' else '-' end
    || case when v_list then 'w' else '-' end
    || case v->>'ai_reply_state' when 'no_reply_needed' then 'n' when 'reply_required' then 'r' else '-' end;
end;
$$;
update crm_private.conversation_reply_evidence_admission set consumer_enabled = true;
select is(pg_temp.screen(), 'wwn', 'reminders off: the screen and list keep the previous answer');
update crm_private.conversation_reply_evidence_admission set reminder_today_enabled = true;
select is(pg_temp.screen() || pg_temp.seen(), '--n---', 'on: screen, list, Today and reminder agree');
update crm_private.conversation_reply_evidence_admission set writer_since = null;
select is(pg_temp.screen() || pg_temp.seen(), 'ww-wtr', 'writer off: its verdict is neither shown nor used');
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '2 days';
select is(pg_temp.screen() || pg_temp.seen(), 'ww-wtr', 're-admitted: the old verdict is not adopted');
delete from crm_private.conversation_reply_evidence;
select pg_temp.classify('no_reply_needed');
select is(pg_temp.screen(), '--n', 'a fresh verdict counts again');
insert into public.attention_acknowledgements (artist_id, item_kind, entity_id, observed_at, acknowledged_by)
values ('a1111111-1111-4111-8111-111111111111', 'conversation_reply', 'f4061111-1111-4111-8111-111111111111',
  now(), 'f4091111-1111-4111-8111-111111111111');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"f4091111-1111-4111-8111-111111111111"}', true);
select ok(public.get_conversation_attention('f4061111-1111-4111-8111-111111111111')->>'handled_outside_crm_at' is not null,
  'an operator''s "handled" stays visible and undoable');
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
delete from public.attention_acknowledgements where entity_id = 'f4061111-1111-4111-8111-111111111111';
select pg_temp.message('f4071111-1111-4111-8111-111111111114', 'inbound', 'Can we move Friday?', interval '7 hours');
select pg_temp.message('f4071111-1111-4111-8111-111111111115', 'inbound', 'Thanks!', interval '390 minutes');
select is(pg_temp.screen() || pg_temp.seen(), 'ww-wtr', 'an earlier question waits on every surface');

select * from finish();
rollback;
