-- 414_today_reminder_reply_admission.sql
--
-- #1639 T07: Today, the reminder sweep predicate and the claim check follow one
-- admitted decision. Synthetic, rolled back.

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

select is(pg_temp.seen(), 'wtr', 'off: the current false alert is unchanged');
update crm_private.conversation_reply_evidence_admission set reminder_today_enabled = true;
select is(pg_temp.seen(), '---', 'on: an exact closing verdict clears waiting, Today and the queued reminder');
update crm_private.conversation_reply_evidence_admission set writer_since = null;
select is(pg_temp.seen(), 'wtr', 'writer switched off: its earlier verdict no longer suppresses');
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
select is(pg_temp.seen(), 'wtr', 're-admitted with an earlier date: the old verdict does not revive');
-- Deleting the old row stands in for a later context: the same context keeps
-- its old row and stays unsuppressed.
delete from crm_private.conversation_reply_evidence;
select pg_temp.classify('no_reply_needed');
select is(pg_temp.seen(), '---', 'a fresh result suppresses');
-- A job claimed under one admission answers after the writer was re-admitted.
delete from crm_private.conversation_reply_evidence;
insert into public.crm_agent_jobs (id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts, created_at)
select 'f4081111-1111-4111-8111-11111111114a', a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111', 'refresh_client_ai_state', 'late-414',
  crm_private.client_ai_watermark(a.id, 'f4011111-1111-4111-8111-111111111111'), 'succeeded', 1, clock_timestamp()
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
update public.crm_agent_jobs set status = 'processing', lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes'
  where id = 'f4081111-1111-4111-8111-11111111114a';
update crm_private.conversation_reply_evidence_admission set writer_since = null;
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '2 days';
update public.crm_agent_jobs set status = 'succeeded', lease_token = null, lease_until = null where id = 'f4081111-1111-4111-8111-11111111114a';
select public.service_record_client_reply_state('f4081111-1111-4111-8111-11111111114a', 'no_reply_needed');
select is(pg_temp.seen(), 'wtr', 'a late answer from an earlier admission leaves nothing to suppress with');
update public.communication_conversations set integration_key = 'other-account-414' where id = 'f4061111-1111-4111-8111-111111111111';
select is(pg_temp.seen(), 'wtr', 'another account: the verdict does not apply');
update public.communication_conversations set integration_key = 'vladimir-production' where id = 'f4061111-1111-4111-8111-111111111111';
select pg_temp.message('f4071111-1111-4111-8111-111111111114', 'inbound', 'Can we move Friday?', interval '7 hours');
select is(pg_temp.seen(), 'wtr', 'a newer message makes the verdict stale');
select pg_temp.message('f4071111-1111-4111-8111-111111111115', 'inbound', 'Thanks!', interval '390 minutes');
select is(pg_temp.seen(), 'wtr', 'an earlier question stays waiting behind a short thanks');
update crm_private.conversation_reply_evidence_admission set reminder_today_enabled = false;
select is(pg_temp.seen(), '---', 'rollback: exactly the previous behaviour');
update crm_private.conversation_reply_evidence_admission set reminder_today_enabled = true;
select pg_temp.message('f4071111-1111-4111-8111-111111111116', 'outbound', 'Saturday works.', interval '385 minutes');
select is(pg_temp.seen(), '---', 'a studio reply clears it');
select pg_temp.message('f4071111-1111-4111-8111-111111111117', 'inbound', 'Great, can I bring a friend?', interval '380 minutes');
select pg_temp.classify('no_reply_needed');
select is(pg_temp.seen(), 'wtr', 'a question is never closed by the classifier');

select * from finish();
rollback;
