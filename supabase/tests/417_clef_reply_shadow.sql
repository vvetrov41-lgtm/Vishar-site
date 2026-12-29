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
  'delete from crm_private.clef_reply_shadow_evidence; delete from crm_private.clef_reply_shadow_budget_ledger;';
create function pg_temp.admit(p_day_calls int default 5, p_day_neurons int default 5000, p_month_calls int default 100,
  p_month_neurons int default 38000, p_expires interval default '1 day') returns void language sql as $$
  update crm_private.clef_reply_shadow_admission set budget_identity = 'synthetic-pilot',
    daily_call_limit = p_day_calls, daily_neuron_limit = p_day_neurons, monthly_call_limit = p_month_calls,
    monthly_neuron_limit = p_month_neurons, expires_at = now() + p_expires;
$$;
-- Lets reset() clear the ledger between cases; re-enabled before it is tested.
alter table crm_private.clef_reply_shadow_budget_ledger disable trigger keep_clef_reply_shadow_budget;

-- The provider account a proven message was seen on.
create function pg_temp.seen(p_message uuid) returns void language sql as $$
  update public.communication_messages set provider_message_id = 'wamid.417-' || p_message
    where id = p_message and provider_message_id is null;
  select crm_private.record_account_evidence(p_message, repeat('a', 64));
$$;

update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'off', 'off as installed');
update crm_private.clef_reply_shadow_admission set daily_call_limit = 5;
select is(pg_temp.reserve() ->> 'status', 'off', 'a call cap alone admits nothing');
select pg_temp.admit(p_expires => '-1 minute');
select is(pg_temp.reserve() ->> 'status', 'off', 'an expired pilot admits nothing');
select pg_temp.admit(p_expires => '15 days');
select is(pg_temp.reserve() ->> 'status', 'off', 'an expiry past 14 days admits nothing');
select pg_temp.admit();
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'a job older than the shadow admission is not asked about');
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'no recorded account for the message, no call');
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4071111-1111-4111-8111-111111111111', 'vladimir-production');
select pg_temp.seen('f4071111-1111-4111-8111-111111111111');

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

-- A to B: history recorded for another account or client, or not recorded at
-- all, never becomes context.
select pg_temp.reset();
insert into public.clients (id, full_name, email) values
  ('f4012222-1111-4111-8111-111111111111', 'Other Client', 'other-417@example.test');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values
  ('f4073333-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'old account text', now() - interval '90 minutes'),
  ('f4074444-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'unrecorded text', now() - interval '80 minutes'),
  ('f4075555-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'other client text', now() - interval '70 minutes');
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4073333-1111-4111-8111-111111111111', 'vladimir-staging');
update public.communication_conversations set client_id = 'f4012222-1111-4111-8111-111111111111'
  where id = 'f4061111-1111-4111-8111-111111111111';
-- The caller's client is ignored: the database records the conversation's.
insert into crm_private.communication_message_accounts (message_id, integration_key, client_id)
values ('f4075555-1111-4111-8111-111111111111', 'vladimir-production', 'f4011111-1111-4111-8111-111111111111');
update public.communication_conversations set client_id = 'f4011111-1111-4111-8111-111111111111'
  where id = 'f4061111-1111-4111-8111-111111111111';
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4072222-1111-4111-8111-111111111111', 'vladimir-production');
select pg_temp.seen('f4072222-1111-4111-8111-111111111111');
select pg_temp.claim();
create temp table h as select pg_temp.reserve() as v;
select is((select v -> 'turns' from h), '[{"speaker":"client","text":"Thanks, see you then!"},
  {"speaker":"client","text":"One more question"}]'::jsonb, 'only turns proven for this account and client are context');
select is((select v ->> 'context_complete' from h), 'false', 'omitted turns are stated');
select is(public.service_record_clef_reply_shadow(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111',
    'f4072222-1111-4111-8111-111111111111', '@cf/cloudflare/clef-2', 'clef-reply-enquiry.2026-12-28-v2',
    'no_reply_needed', 'classified', 'no_new_enquiry', 'classified') ->> 'status', 'recorded', 'the answer is recorded');
select is(pg_temp.states(), 'recorded:unclear:review', 'incomplete context closes nothing');

-- One worst case per event, spent for good.
create function pg_temp.ledger() returns text language sql security definer as
  $$ select count(*) || ':' || coalesce(sum(neurons), 0) from crm_private.clef_reply_shadow_budget_ledger $$;
select is(pg_temp.ledger(), '1:1430', 'the worst case is reserved');
select is((select count(*)::int from pg_constraint
  where conrelid = 'crm_private.clef_reply_shadow_budget_ledger'::regclass and contype = 'f'), 0,
  'no client, artist or workspace erase can reach the ledger');
delete from crm_private.clef_reply_shadow_evidence;
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'replayed', 'an erased decision does not allow a second call');
delete from public.communication_messages where id = 'f4072222-1111-4111-8111-111111111111';
select is(pg_temp.ledger(), '1:1430', 'erasing the message keeps the spend');
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'a current message recorded for another client is not asked about');
delete from public.communication_messages where id in ('f4073333-1111-4111-8111-111111111111',
  'f4074444-1111-4111-8111-111111111111', 'f4075555-1111-4111-8111-111111111111');

-- A message that arrived before its conversation was linked has no client on
-- record, and linking it later does not give it one.
update public.communication_conversations set client_id = null, link_state = 'unmatched'
  where id = 'f4061111-1111-4111-8111-111111111111';
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('f4076666-1111-4111-8111-111111111111', 'f4061111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'unlinked arrival', now() - interval '30 minutes');
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4076666-1111-4111-8111-111111111111', 'vladimir-production');
update public.communication_conversations set client_id = 'f4011111-1111-4111-8111-111111111111', link_state = 'linked'
  where id = 'f4061111-1111-4111-8111-111111111111';
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'ineligible', 'no recorded client, no candidate');
select throws_ok($$ update crm_private.communication_message_accounts
  set client_id = 'f4011111-1111-4111-8111-111111111111' $$, '55000', null, 'recorded provenance cannot be filled in');
delete from public.communication_messages where id = 'f4076666-1111-4111-8111-111111111111';

-- Each of the four limits holds on its own.
select pg_temp.reset();
insert into crm_private.clef_reply_shadow_budget_ledger (event_hash, budget_identity, neurons)
values (repeat('a', 64), 'earlier-budget', 380);
select pg_temp.admit(p_day_calls => 1);
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'budget', 'the daily call cap holds across budget names');
select pg_temp.admit(p_day_neurons => 1809);
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'budget', 'the daily Neuron cap holds');
update crm_private.clef_reply_shadow_budget_ledger
  set reserved_at = date_trunc('month', now() at time zone 'utc') at time zone 'utc';
select pg_temp.admit(p_month_calls => 1);
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'budget', 'the monthly call cap holds');
select pg_temp.admit(p_month_neurons => 1809);
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'budget', 'the monthly Neuron cap holds');
update crm_private.clef_reply_shadow_budget_ledger set reserved_at = reserved_at - interval '1 second';
select pg_temp.admit(p_month_calls => 1);
select pg_temp.claim();
select is(pg_temp.reserve() ->> 'status', 'reserved', 'last month does not count against this one');

-- A pilot that expires between the call and the answer keeps no decision.
update crm_private.clef_reply_shadow_admission set expires_at = clock_timestamp();
select is(public.service_record_clef_reply_shadow(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111',
    'f4071111-1111-4111-8111-111111111111', '@cf/cloudflare/clef-2', 'clef-reply-enquiry.2026-12-28-v2',
    'reply_required', 'classified', 'new_enquiry', 'classified') ->> 'status', 'stale', 'an expired pilot is stale');

alter table crm_private.clef_reply_shadow_budget_ledger enable trigger keep_clef_reply_shadow_budget;
select throws_ok($$ delete from crm_private.clef_reply_shadow_budget_ledger $$, '55000', null, 'no refund by delete');
select throws_ok($$ update crm_private.clef_reply_shadow_budget_ledger set neurons = 1 $$, '55000', null, 'no refund by update');
select throws_ok($$ truncate crm_private.clef_reply_shadow_budget_ledger $$, '55000', null, 'no refund by truncate');

set local role authenticated;
select throws_ok($$ select pg_temp.reserve() $$, '42501', null, 'no browser role can reserve');
reset role;

select * from finish();
rollback;
