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

select is(pg_temp.verdict(), null, 'no verdict before the classifier answers');
select is(public.service_record_client_reply_state('f4081111-1111-4111-8111-111111111111', 'no_reply_needed') ->> 'status',
  'recorded', 'the classifier result is recorded');
select is(pg_temp.verdict(), 'no_reply_needed', 'the conversation reads the verdict for its message');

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

select ok(not has_table_privilege('authenticated', 'crm_private.conversation_reply_evidence', 'select')
  and not has_table_privilege('service_role', 'crm_private.conversation_reply_evidence', 'insert'),
  'the evidence is reachable only through the two functions');
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"f4991111-1111-4111-8111-111111111111"}', true);
select throws_ok($$ select public.get_conversation_attention('f4061111-1111-4111-8111-111111111111') $$,
  '42501', null, 'an unknown account reads nothing');

select * from finish(true);
rollback;
