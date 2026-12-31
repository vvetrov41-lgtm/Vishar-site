-- 418_clef_reply_bounded_pilot.sql
--
-- #1639: the finite pilot admission: scope, expiry, absolute caps, revocation.
-- Synthetic, rolled back.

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

update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
select pg_temp.admit();
create function pg_temp.pilot() returns jsonb language sql as $$
  select public.service_reserve_clef_reply_shadow_residual(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111');
$$;
create function pg_temp.spent() returns int language sql security definer as
  'select count(*)::int from crm_private.clef_reply_shadow_budget_ledger';
create function pg_temp.seed(p_count int, p_at timestamptz) returns void language sql security definer as $$
  insert into crm_private.clef_reply_shadow_budget_ledger (event_hash, budget_identity, reserved_at, neurons)
  select encode(sha256(convert_to(p_at::text || n, 'UTF8')), 'hex'), 'seed', p_at, 1430 from generate_series(1, p_count) n;
$$;
select pg_temp.claim();
insert into crm_private.communication_message_accounts (message_id, integration_key)
values ('f4071111-1111-4111-8111-111111111111', 'vladimir-production');

select is(pg_temp.pilot() ->> 'status', 'off', 'disabled as installed');
update crm_private.clef_reply_shadow_residual_admission set
  artist_id = 'a1111111-1111-4111-8111-111111111111', integration_key = 'vladimir-staging', channel = 'whatsapp';
select throws_ok($$ update crm_private.clef_reply_shadow_residual_admission
  set enabled = true, expires_at = now() + interval '8 days' $$, '23514', null, 'never past 7 days');
update crm_private.clef_reply_shadow_residual_admission set enabled = true, expires_at = now() + interval '6 days';
select is(pg_temp.pilot() ->> 'status', 'out_of_scope', 'another source is refused');
select is(pg_temp.spent(), 0, 'and spends nothing');
update crm_private.clef_reply_shadow_residual_admission set enabled = false;
select throws_ok($$ update crm_private.clef_reply_shadow_residual_admission
  set enabled = true, integration_key = 'vladimir-production' $$, '23514', null, 'a re-enable cannot change the scope');
select throws_ok($$ update crm_private.clef_reply_shadow_residual_admission
  set expires_at = now() + interval '7 days' $$, '23514', null, 'or move the expiry');
select throws_ok('delete from crm_private.clef_reply_shadow_residual_admission', '55000', null, 'the start cannot be forgotten');
-- Only to reach the next cases in one transaction.
alter table crm_private.clef_reply_shadow_residual_admission disable trigger stamp_clef_reply_shadow_residual_admission;
update crm_private.clef_reply_shadow_residual_admission set enabled = true,
  integration_key = 'vladimir-production', expires_at = now() - interval '1 second';
select is(pg_temp.pilot() ->> 'status', 'off', 'expired');
update crm_private.clef_reply_shadow_residual_admission set expires_at = now() + interval '6 days';

select pg_temp.seed(3, clock_timestamp());
select is(pg_temp.pilot() ->> 'status', 'budget', 'the fourth of a day is refused');
select pg_temp.reset();
select pg_temp.seed(6, now() - interval '40 days');
select is(pg_temp.pilot() ->> 'status', 'budget', 'the seventh ever is refused');
select pg_temp.reset();
select pg_temp.seed(5, now() - interval '40 days');
create temp table r as select pg_temp.pilot() as v;
select is((select v ->> 'status' from r), 'reserved', 'an exact proven event in scope is reserved');
select ok((select (v ->> 'dispatch_within_ms')::int between 1 and 2000 from r), 'with a bounded dispatch window');
select is(pg_temp.spent(), 6, 'and spends one');
select is((select sum(neurons)::int from crm_private.clef_reply_shadow_budget_ledger), 8580, 'under US$0.10 at the worst case');
update crm_private.clef_reply_shadow_residual_admission set enabled = false;
select is(pg_temp.pilot() ->> 'status', 'off', 'revoked');

-- The separate fixed paid identity preserves the original closed pilot.
create function pg_temp.paid_v41() returns jsonb language sql as $$
  select public.service_reserve_clef_reply_shadow_paid_v41(
    'f4081111-1111-4111-8111-111111111111', 'f40a1111-1111-4111-8111-111111111111');
$$;
select is(pg_temp.paid_v41() ->> 'status', 'off', 'a different budget cannot enter paid mode');
select pg_temp.reset();
update crm_private.clef_reply_shadow_admission set
  budget_identity = 'clef2-v41-owner-20261230', daily_call_limit = 3, daily_neuron_limit = 4290,
  monthly_call_limit = 12, monthly_neuron_limit = 17160, expires_at = now() + interval '47 hours'
where singleton;
select pg_temp.claim();
update crm_private.clef_reply_shadow_residual_admission set integration_key = 'vladimir-staging' where singleton;
select is(pg_temp.paid_v41() ->> 'status', 'out_of_scope', 'paid owner scope refuses wrong provider account');
select is(pg_temp.reserve() ->> 'status', 'out_of_scope', 'regular RPC cannot bypass paid scope');
select is(pg_temp.spent(), 0, 'refusal does not spend');
update crm_private.clef_reply_shadow_residual_admission set integration_key = 'vladimir-production' where singleton;
insert into crm_private.clef_reply_shadow_budget_ledger (event_hash,budget_identity,reserved_at,neurons)
select encode(sha256(convert_to('paid_v41_test_' || n, 'UTF8')), 'hex'),
  'clef2-v41-owner-20261230', clock_timestamp() - interval '40 days', 1430
from generate_series(1,6) n;
select is(pg_temp.paid_v41() ->> 'status', 'budget', 'seventh attempt refused across a month boundary');
select is(pg_temp.reserve() ->> 'status', 'budget', 'regular RPC cannot bypass paid lifetime cap');
select pg_temp.reset();
select is(pg_temp.paid_v41() ->> 'status', 'reserved', 'closed original pilot provides exact owner scope');
select is(pg_temp.spent(), 1, 'one real reservation counted once in the shared ledger');
select is(pg_temp.pilot() ->> 'status', 'off', 'historical pilot remains closed');

set local role authenticated;
select throws_ok($$ select public.service_reserve_clef_reply_shadow_residual(gen_random_uuid(), gen_random_uuid()) $$,
  '42501', null, 'not callable by a signed-in user');
select throws_ok($$ select public.service_reserve_clef_reply_shadow_paid_v41(gen_random_uuid(), gen_random_uuid()) $$,
  '42501', null, 'paid mode not callable by a signed-in user');
reset role;

select * from finish();
rollback;
