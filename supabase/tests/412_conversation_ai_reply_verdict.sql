-- 412_conversation_ai_reply_verdict.sql
--
-- #1639: the AI reply verdict belongs to one message of one conversation and
-- disappears as soon as anything the model read changes. Synthetic, rolled back.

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


create function pg_temp.verdict() returns text language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claims',
    '{"role":"authenticated","sub":"f4091111-1111-4111-8111-111111111111"}', true);
  r := public.get_conversation_attention('f4061111-1111-4111-8111-111111111111') ->> 'ai_reply_state';
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  return r;
end;
$$;

create function pg_temp.evidence() returns bigint language sql security definer as
  'select count(*) from crm_private.conversation_reply_evidence';
create function pg_temp.evidence_for(p_message uuid) returns bigint language sql security definer as
  'select count(*) from crm_private.conversation_reply_evidence where message_id = p_message';
create function pg_temp.answer() returns text language sql as $$
  select public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111111', 'no_reply_needed') ->> 'status';
$$;

-- Dormant: the mark is recorded as before, no evidence is left or shown.
select is(pg_temp.answer(), 'recorded', 'off: the client mark is recorded as before');
select is(pg_temp.answer(), 'already_recorded', 'off: a replay records nothing new');
select is(pg_temp.evidence(), 0::bigint, 'off: no evidence is written');
-- Admission after the job: replaying that older job still leaves nothing.
update crm_private.conversation_reply_evidence_admission set writer_since = clock_timestamp() + interval '1 second';
select is(pg_temp.answer(), 'already_recorded', 'a replayed older job answers as before');
select is(pg_temp.evidence(), 0::bigint, 'a job older than the admission writes no evidence');
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
-- The job is claimed again, this time with the writer admitted.
create function pg_temp.claim(p_job uuid) returns void language sql as $$
  update public.crm_agent_jobs
    set status = 'processing', lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes'
    where id = p_job;
  update public.crm_agent_jobs set status = 'succeeded', lease_token = null, lease_until = null where id = p_job;
$$;
-- A job counts only if created since the admission last changed.
update public.crm_agent_jobs set created_at = clock_timestamp() where id = 'f4081111-1111-4111-8111-111111111111';
select pg_temp.claim('f4081111-1111-4111-8111-111111111111');
delete from crm_private.client_reply_marks where client_id = 'f4011111-1111-4111-8111-111111111111';

select is(pg_temp.verdict(), null, 'no verdict before the classifier answers');
select is(public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111111', 'no_reply_needed') ->> 'status',
  'recorded', 'the classifier result is recorded');
select is(pg_temp.verdict(), null, 'the writer admission alone shows nothing');
update crm_private.conversation_reply_evidence_admission set consumer_enabled = true;
select is(pg_temp.verdict(), 'no_reply_needed', 'the conversation reads the verdict for its message');
update public.communication_conversations set integration_key = 'other-account-412'
  where id = 'f4061111-1111-4111-8111-111111111111';
select is(pg_temp.verdict(), null, 'evidence from another studio account is not shown');
update public.communication_conversations set integration_key = 'vladimir-production'
  where id = 'f4061111-1111-4111-8111-111111111111';
select is(public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111111', 'reply_required') ->> 'status',
  'already_recorded', 'a contradicting replay records nothing');
select is(pg_temp.verdict(), 'no_reply_needed', 'the first answer for that context stands');

insert into public.attention_acknowledgements (artist_id, item_kind, entity_id, observed_at, acknowledged_by)
values ('a1111111-1111-4111-8111-111111111111', 'conversation_reply', 'f4061111-1111-4111-8111-111111111111',
  now(), 'f4091111-1111-4111-8111-111111111111');
select is(pg_temp.verdict(), null, '"handled outside CRM" hides the verdict');
delete from public.attention_acknowledgements where entity_id = 'f4061111-1111-4111-8111-111111111111';

update public.communication_messages set body = 'Thanks! Can we move it?'
  where id = 'f4071111-1111-4111-8111-111111111111';
select is(pg_temp.verdict(), null, 'an edited message drops the verdict');
update public.communication_messages set body = 'Thanks, see you then!'
  where id = 'f4071111-1111-4111-8111-111111111111';
select is(pg_temp.verdict(), 'no_reply_needed', 'the verdict is about that exact text');

insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4061111-1111-4111-8111-111111111112', 'a1111111-1111-4111-8111-111111111111',
  'instagram', 'f4011111-1111-4111-8111-111111111111', 'linked', 'vladimir-production', '170000000412');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('f4071111-1111-4111-8111-111111111112', 'f4061111-1111-4111-8111-111111111112',
  'a1111111-1111-4111-8111-111111111111', 'instagram', 'inbound', 'contact', 'received',
  'What time was it again?', now() - interval '1 minute');
select is(pg_temp.verdict(), null, 'a newer message in another channel drops the verdict');

-- One more message at a time, each classified by its own job.
create function pg_temp.classify(p_job uuid) returns text language sql as $$
  insert into public.crm_agent_jobs (
    id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts)
  select p_job, a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111', 'refresh_client_ai_state',
    'verdict-412:' || p_job, crm_private.client_ai_watermark(a.id, 'f4011111-1111-4111-8111-111111111111'), 'succeeded', 1
  from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
  select pg_temp.claim(p_job);
  select public.service_record_client_reply_state(p_job, 'no_reply_needed') ->> 'status';
$$;
create function pg_temp.say(p_id uuid, p_body text, p_at timestamptz) returns void language sql as $$
  insert into public.communication_messages (
    id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp)
  values (p_id, 'f4061111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
    'whatsapp', 'inbound', 'contact', 'received', p_body, p_at);
$$;

select pg_temp.say('f4071111-1111-4111-8111-111111111113', 'Great, thank you', now() - interval '30 seconds');
select pg_temp.classify('f4081111-1111-4111-8111-111111111113');
select is(pg_temp.verdict(), 'no_reply_needed', 'a changed context gets its own verdict');

select pg_temp.say('f4071111-1111-4111-8111-111111111114', repeat('a', 301), now() - interval '20 seconds');
select pg_temp.classify('f4081111-1111-4111-8111-111111111114');
select is(pg_temp.verdict(), null, 'a message longer than the model is sure to read gets none');

select pg_temp.say('f4071111-1111-4111-8111-111111111115', 'See you', now() - interval '10 seconds');
update public.enquiries set created_at = now() - interval '10 seconds', status = 'new'
  where id = 'f4021111-1111-4111-8111-111111111111';
select pg_temp.classify('f4081111-1111-4111-8111-111111111115');
select is(pg_temp.verdict(), null, 'a form at the same instant is ambiguous');

select pg_temp.say('f4071111-1111-4111-8111-111111111116', 'Bye', now() - interval '9 seconds');
insert into public.internal_notes (client_id, enquiry_id, author_profile_id, body, created_at)
select 'f4011111-1111-4111-8111-111111111111', 'f4021111-1111-4111-8111-111111111111', 'f4091111-1111-4111-8111-111111111111', 'synthetic ' || n,
       now() - make_interval(secs => n)
from generate_series(1, 3) n;
select pg_temp.classify('f4081111-1111-4111-8111-111111111116');
select is(pg_temp.verdict(), null, 'a message outside the three newest items gets none');

-- The account changes after the claim and before the delayed answer.
select pg_temp.say('f4071111-1111-4111-8111-111111111117', 'Perfect', now() - interval '1 second');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts)
select 'f4081111-1111-4111-8111-111111111117', a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111',
  'refresh_client_ai_state', 'verdict-412:delayed',
  crm_private.client_ai_watermark(a.id, 'f4011111-1111-4111-8111-111111111111'), 'succeeded', 1
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
select pg_temp.claim('f4081111-1111-4111-8111-111111111117');
update public.communication_conversations set integration_key = 'other-account-412'
  where id = 'f4061111-1111-4111-8111-111111111111';
select public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111117', 'no_reply_needed');
select is((select count(*) from pg_temp.evidence_for('f4071111-1111-4111-8111-111111111117') n where n > 0), 0::bigint,
  'a delayed answer leaves no evidence after the account changed');
update public.communication_conversations set integration_key = 'vladimir-production'
  where id = 'f4061111-1111-4111-8111-111111111111';
select public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111117', 'no_reply_needed');
select is(pg_temp.evidence_for('f4071111-1111-4111-8111-111111111117'), 1::bigint,
  'control: the same answer under the claimed account is kept');

-- Same message and context, another account or channel.
select is(pg_temp.verdict(), 'no_reply_needed', 'the kept answer is shown');
update public.communication_conversations set channel = 'instagram', integration_key = 'vladimir-production'
  where id = 'f4061111-1111-4111-8111-111111111111';
select is(pg_temp.verdict(), null, 'the same account key on another channel is not shown');
update public.communication_conversations set channel = 'whatsapp', integration_key = 'other-account-412'
  where id = 'f4061111-1111-4111-8111-111111111111';
select pg_temp.claim('f4081111-1111-4111-8111-111111111117');
select public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111117', 'reply_required');
select is(pg_temp.verdict(), 'reply_required', 'a fresh claim under the new account replaces the old row');
select public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111117', 'no_reply_needed');
select is(pg_temp.verdict(), 'reply_required', 'within that binding the first answer stands');

select ok(not has_table_privilege('service_role', 'crm_private.conversation_reply_evidence_admission',
  'select,insert,update,delete'), 'no API role can turn either admission on');
select ok(not has_table_privilege('authenticated', 'crm_private.conversation_reply_evidence', 'select')
  and not has_table_privilege('service_role', 'crm_private.conversation_reply_evidence', 'insert'),
  'the evidence is reachable only through the two functions');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"f4991111-1111-4111-8111-111111111111"}', true);
select throws_ok($$ select public.get_conversation_attention('f4061111-1111-4111-8111-111111111111') $$,
  '42501', null, 'an unknown account reads nothing');

select * from finish(true);
rollback;
