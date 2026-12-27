-- 413_inbound_attention_resolver.sql
--
-- #1639 T05/T06: three-way attention state per thread, off by default.
-- Synthetic, rolled back.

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



create function pg_temp.call(p_artist uuid default 'a1111111-1111-4111-8111-111111111111') returns jsonb language plpgsql as $$
declare r jsonb;
begin
  perform set_config('request.jwt.claims',
    '{"role":"authenticated","sub":"f4091111-1111-4111-8111-111111111111"}', true);
  r := public.get_inbound_attention(p_artist);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  return r;
end;
$$;
-- "state/reason" of this thread in the list, null when it needs no attention.
create function pg_temp.item(p_conversation uuid default 'f4061111-1111-4111-8111-111111111111') returns text language sql as $$
  select (x->>'state') || '/' || (x->>'reason') from jsonb_array_elements(pg_temp.call()->'items') x
  where x->>'conversation_id' = p_conversation::text;
$$;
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
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';

select is(pg_temp.call()->>'enabled', 'false', 'off by default');
select is(pg_temp.call()->'items', '[]'::jsonb, 'off: nothing is listed');
update crm_private.conversation_reply_evidence_admission set attention_enabled = true;

select is(pg_temp.item(), 'reply_required/first_contact', 'a first message is a request');
select pg_temp.message('f4071111-1111-4111-8111-111111111112', 'outbound', 'See you Friday.', interval '90 minutes');
select is(pg_temp.item(), null, 'a studio reply clears the thread');
select pg_temp.message('f4071111-1111-4111-8111-111111111113', 'inbound', 'I am doing well, the skin has healed', interval '60 minutes');
select is(pg_temp.item(), 'needs_review/no_current_evidence', 'no evidence is review, not overdue');
select pg_temp.classify('no_reply_needed');
select is(pg_temp.item(), null, 'an exact current closing verdict leaves the list');
update public.communication_conversations set integration_key = 'other-account-413'
  where id = 'f4061111-1111-4111-8111-111111111111';
select is(pg_temp.item(), 'needs_review/no_current_evidence', 'another account: the verdict does not apply');
update public.communication_conversations set integration_key = 'vladimir-production'
  where id = 'f4061111-1111-4111-8111-111111111111';
select pg_temp.message('f4071111-1111-4111-8111-111111111114', 'inbound', 'Thanks!! one more thing though', interval '30 minutes');
select is(pg_temp.item(), 'needs_review/earlier_unanswered', 'a newer message makes the old verdict stale');
select pg_temp.classify('no_reply_needed');
select is(pg_temp.item(), 'needs_review/earlier_unanswered', 'a closing verdict cannot close an earlier message');
select pg_temp.classify('reply_required');
select is(pg_temp.item(), 'needs_review/earlier_unanswered', 'the first verdict in one context stands');
select pg_temp.message('f4071111-1111-4111-8111-111111111115', 'inbound', 'Can we move it to Saturday?', interval '20 minutes');
select pg_temp.classify('reply_required');
select is(pg_temp.item(), 'reply_required/classifier', 'a current request verdict is a request');

insert into public.communication_conversations (id, artist_id, channel, link_state, integration_key, external_contact_id)
values ('f4061111-1111-4111-8111-111111111119', 'a1111111-1111-4111-8111-111111111111', 'instagram', 'unmatched', 'vladimir-production', '17841400000000413');
select pg_temp.message('f4071111-1111-4111-8111-111111111119', 'inbound', 'Do you do cover ups?', interval '10 minutes', 'f4061111-1111-4111-8111-111111111119');
select is(pg_temp.item('f4061111-1111-4111-8111-111111111119'), 'reply_required/first_contact', 'an unlinked Instagram first contact stays visible');

insert into public.gmail_client_metadata_snapshots (artist_id, client_id, subject, last_message_at, direction)
values ('a1111111-1111-4111-8111-111111111111', 'f4011111-1111-4111-8111-111111111111', 'Re: thanks', now() - interval '1 hour', 'inbound');
select is((select x->>'state' || '/' || (x->>'reason') from jsonb_array_elements(pg_temp.call()->'items') x where x->>'channel' = 'gmail'),
  'needs_review/gmail_identity_unavailable', 'Gmail is review only, whatever the subject says');

insert into public.attention_acknowledgements (artist_id, item_kind, entity_id, observed_at)
values ('a1111111-1111-4111-8111-111111111111', 'gmail_reply', 'f4011111-1111-4111-8111-111111111111', now());
select is((select count(*) from jsonb_array_elements(pg_temp.call()->'items') x where x->>'channel' = 'gmail'),
  1::bigint, 'a client-wide Gmail acknowledgement does not prove this thread was handled');

-- A short thanks after an unanswered question does not settle the question.
select pg_temp.message('f4071111-1111-4111-8111-111111111116', 'outbound', 'Saturday works.', interval '15 minutes');
select pg_temp.message('f4071111-1111-4111-8111-111111111117', 'inbound', 'What should I bring?', interval '10 minutes');
select pg_temp.message('f4071111-1111-4111-8111-111111111118', 'inbound', 'Thanks!', interval '5 minutes');
select is(pg_temp.item(), 'needs_review/earlier_unanswered', 'the earlier question stays visible');
select pg_temp.message('f4071111-1111-4111-8111-11111111111a', 'outbound', 'Just some water.', interval '1 minute');
select is(pg_temp.item(), null, 'a later studio reply clears it');

select throws_ok($$select pg_temp.call(gen_random_uuid())$$, '23503', 'artist was not found', 'an unknown artist is refused');
select ok(not has_function_privilege('anon', 'public.get_inbound_attention(uuid,integer)', 'execute'), 'anon cannot read the list');
select ok(not has_function_privilege('authenticated', 'crm_private.resolve_conversation_attention(uuid)', 'execute'), 'the resolver is private');

select * from finish();
rollback;
