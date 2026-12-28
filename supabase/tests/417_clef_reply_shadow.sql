-- 417_clef_reply_shadow.sql
--
-- #1639: the shadow decision is bound to one inbound event, its recorded
-- account, the admissions and the lease. Synthetic, rolled back.

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.clients (id, full_name, email) values
  ('f4011111-1111-4111-8111-111111111111', 'Verdict Client', 'verdict-417@example.test');
insert into auth.users (id, email) values
  ('f4091111-1111-4111-8111-111111111111', 'verdict-owner-417@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('f4091111-1111-4111-8111-111111111111', 'verdict-owner-417@example.test', 'Verdict Owner', 'owner', true);
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4061111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'f4011111-1111-4111-8111-111111111111', 'linked', 'vladimir-production', '447700900417');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('f4071111-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'Thanks, see you then!', now() - interval '2 hours');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts
)
select 'f4081111-1111-4111-8111-111111111111', a.id, a.workspace_id, 'f4011111-1111-4111-8111-111111111111',
       'refresh_client_ai_state', 'verdict-417:event',
       crm_private.client_ai_watermark('a1111111-1111-4111-8111-111111111111', 'f4011111-1111-4111-8111-111111111111'),
       'pending', 0
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';



create function pg_temp.claim(p_lease uuid default 'f40a1111-1111-4111-8111-111111111111') returns void language sql as $$
  update public.crm_agent_jobs
    set status = 'processing', lease_token = p_lease, lease_until = now() + interval '5 minutes',
      created_at = clock_timestamp(),
      snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
    where id = 'f4081111-1111-4111-8111-111111111111';
$$;
create function pg_temp.reserve() returns jsonb language sql as $$
  select public.service_reserve_clef_reply_shadow(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111');
$$;
create function pg_temp.record() returns text language sql as $$
  select public.service_record_clef_reply_shadow(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111',
    'f4071111-1111-4111-8111-111111111111', '@cf/cloudflare/clef-2', 'clef-reply-enquiry.2026-12-28-v1',
    'no_reply_needed', 'classified', 'no_new_enquiry', 'server_rule') ->> 'status';
$$;
create function pg_temp.states() returns text language sql security definer as
  $$ select coalesce(string_agg(status || ':' || coalesce(reply_state, '-') || ':' || coalesce(enquiry_state, '-'), ','), 'none')
     from crm_private.clef_reply_shadow_evidence $$;
create function pg_temp.reset() returns void language sql security definer as
  'delete from crm_private.clef_reply_shadow_evidence';

update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'off', 'off as installed');
update crm_private.clef_reply_shadow_admission set daily_call_limit = 5;
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'a job older than the shadow admission is not asked about');
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'no recorded account for the message, no call');
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4071111-1111-4111-8111-111111111111', 'vladimir-production');

create temp table r as select pg_temp.reserve() as v;
select is((select v ->> 'status' from r), 'reserved', 'an exact proven inbound text is reserved');
select is((select v ->> 'relationship' from r), 'new_contact', 'no prior relationship is stated as such');
select is((select v -> 'turns' from r), '[{"speaker":"client","text":"Thanks, see you then!"}]'::jsonb,
  'only speaker and text leave the database');
select is((select v ->> 'has_confirmed_booking' from r), 'false', 'no confirmed booking is stated as such');
select is(pg_temp.reserve() ->> 'status', 'replayed', 'the same event is never asked twice');
select is(pg_temp.record(), 'recorded', 'the answer is kept for the same identity and lease');
select is(pg_temp.states(), 'recorded:no_reply_needed:no_new_enquiry', 'both axes are stored');
select is(pg_temp.record(), 'not_reserved', 'a second answer records nothing');
select is((select count(*)::int from crm_private.client_reply_marks
  where client_id = 'f4011111-1111-4111-8111-111111111111'), 0, 'no reply mark comes from the shadow');

-- Anything that moved between the call and the answer leaves no decision.
select pg_temp.reset();
select pg_temp.reserve();
update public.communication_conversations set integration_key = 'vladimir-staging'
  where id = 'f4061111-1111-4111-8111-111111111111';
select is(pg_temp.record(), 'stale', 'a rebound account is stale');
select is(pg_temp.states(), 'stale:-:-', 'a stale answer closes nothing');
update public.communication_conversations set integration_key = 'vladimir-production'
  where id = 'f4061111-1111-4111-8111-111111111111';

select pg_temp.reset();
select pg_temp.reserve();
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '2 days';
select is(pg_temp.record(), 'stale', 'a writer re-admission is stale');

select pg_temp.reset();
select pg_temp.claim();
select pg_temp.reserve();
select pg_temp.claim('f40b1111-1111-4111-8111-111111111111');
select is(pg_temp.record(), 'stale', 'a lost lease is stale');

select pg_temp.claim();
select pg_temp.reset();
select pg_temp.reserve();
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('f4072222-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'One more question', now() - interval '1 hour');
select is(pg_temp.record(), 'stale', 'a newer message is stale');

-- The cap counts today's reservations, so no further call is admitted.
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4072222-1111-4111-8111-111111111111', 'vladimir-production');
update crm_private.clef_reply_shadow_admission set daily_call_limit = 1;
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'budget', 'the daily cap holds');

set local role authenticated;
select throws_ok($$ select pg_temp.reserve() $$, '42501', null, 'no browser role can reserve');
reset role;

select * from finish();
rollback;
