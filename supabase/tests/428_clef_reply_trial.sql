-- 428_clef_reply_trial.sql
--
-- #1639: the separate 3-attempt, 48-hour Clef shadow trial: scope, window, STOP,
-- account evidence, budget, fail-open record. Synthetic, rolled back.

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.clients (id, full_name, email) values
  ('f4281111-1111-4111-8111-111111111111', 'Trial Client', 'trial-428@example.test');
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('a1111111-1111-4111-8111-111111111111', 'whatsapp', 'meta_cloud_api', 'vladimir-production', '{}'::jsonb, true),
  ('a1111111-1111-4111-8111-111111111111', 'instagram', 'instagram_login', 'vladimir-instagram',
    '{"instagram_user_id":"17841400000000428"}'::jsonb, true)
on conflict do nothing;
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4286111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'instagram', 'f4281111-1111-4111-8111-111111111111', 'linked', 'vladimir-instagram', '900000000000428');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts
)
select 'f4288111-1111-4111-8111-111111111111', a.id, a.workspace_id, 'f4281111-1111-4111-8111-111111111111',
       'refresh_client_ai_state', 'trial-428:event',
       crm_private.client_ai_watermark(a.id, 'f4281111-1111-4111-8111-111111111111'), 'pending', 0
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';

-- A new inbound, stored as the Worker stores it, with or without its account.
create function pg_temp.fp() returns text language sql as $$
  select encode(sha256(convert_to('vishar-provider-account:v1:instagram:' || (configuration ->> 'instagram_user_id'),
    'UTF8')), 'hex') from public.artist_integrations where integration_key = 'vladimir-instagram';
$$;
create function pg_temp.inbound(n int, p_account boolean default true, p_fp text default pg_temp.fp()) returns void language sql as $$
  select public.service_record_communication_inbound_with_account(
    p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'instagram',
    p_integration_key := 'vladimir-instagram', p_external_contact_id := '900000000000428',
    p_provider_message_id := 'ig_mid_TRIAL428-' || n, p_provider_timestamp := now() - (40 - n) * interval '1 minute',
    p_message_type := 'text', p_body := 'Turn ' || n,
    p_account_fingerprint := case when p_account then p_fp end);
$$;
create function pg_temp.claim() returns void language sql as $$
  update public.crm_agent_jobs
    set status = 'processing', lease_token = 'f428a111-1111-4111-8111-111111111111',
      lease_until = now() + interval '5 minutes', created_at = clock_timestamp(),
      snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
    where id = 'f4288111-1111-4111-8111-111111111111';
$$;
create function pg_temp.reserve() returns text language sql as $$
  select public.service_reserve_clef_reply_shadow_trial(
    'f4288111-1111-4111-8111-111111111111', 'f428a111-1111-4111-8111-111111111111') ->> 'status';
$$;
create function pg_temp.next(n int, p_account boolean default true) returns text language sql as $$
  select pg_temp.inbound(n, p_account);
  select pg_temp.claim();
  select pg_temp.reserve();
$$;
create function pg_temp.record(n int) returns text language sql as $$
  select public.service_record_clef_reply_shadow_trial(
    'f4288111-1111-4111-8111-111111111111', 'f428a111-1111-4111-8111-111111111111',
    (select id from public.communication_messages where provider_message_id = 'ig_mid_TRIAL428-' || n),
    '@cf/cloudflare/clef-2', 'clef-reply-enquiry.2026-12-28-v3',
    'no_reply_needed', 'classified', 'no_new_enquiry', 'classified') ->> 'status';
$$;

select is(pg_temp.next(1), 'off', 'disabled as installed');
-- WhatsApp stays refused even with its account recorded: nothing names the current one.
select public.service_record_communication_inbound_with_account(
  p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'whatsapp',
  p_integration_key := 'vladimir-production', p_external_contact_id := '447700900429',
  p_provider_message_id := 'wamid.TRIAL428-WA', p_provider_timestamp := now(),
  p_message_type := 'text', p_body := 'Turn', p_account_fingerprint := repeat('c', 64));
select throws_ok($$ update crm_private.clef_reply_trial_admission set enabled = true,
  artist_id = 'a1111111-1111-4111-8111-111111111111', integration_key = 'vladimir-production', channel = 'whatsapp',
  account_fingerprint = repeat('c', 64) $$, '23514', null, 'WhatsApp is not admitted');
select throws_ok($$ update crm_private.clef_reply_trial_admission set enabled = true,
  artist_id = 'a1111111-1111-4111-8111-111111111111', integration_key = 'vladimir-instagram', channel = 'instagram',
  account_fingerprint = repeat('b', 64) $$, '23514', null, 'an account nothing was recorded for is not pinned');
select throws_ok($$ update crm_private.clef_reply_trial_admission set enabled = true,
  artist_id = 'a1111111-1111-4111-8111-111111111111', integration_key = 'vladimir-staging', channel = 'instagram',
  account_fingerprint = pg_temp.fp() $$,
  '23514', null, 'only an enabled integration of that artist and channel');
update crm_private.clef_reply_trial_admission set enabled = true, expires_at = now() + interval '30 days',
  artist_id = 'a1111111-1111-4111-8111-111111111111', integration_key = 'vladimir-instagram', channel = 'instagram',
  account_fingerprint = pg_temp.fp();
select is((select expires_at - first_enabled_at from crm_private.clef_reply_trial_admission), interval '48 hours',
  'the database sets the window');
select throws_ok($$ update crm_private.clef_reply_trial_admission set expires_at = expires_at + interval '1 hour' $$,
  '23514', null, 'which cannot move');
select is(pg_temp.next(2), 'out_of_scope', 'a message from before the enable is refused');

-- Only to date this one transaction's messages after the enable.
alter table crm_private.clef_reply_trial_admission disable trigger stamp_clef_reply_trial_admission;
update crm_private.clef_reply_trial_admission set first_enabled_at = now() - interval '1 hour',
  expires_at = now() + interval '47 hours';
alter table crm_private.clef_reply_trial_admission enable trigger stamp_clef_reply_trial_admission;

select is(pg_temp.next(3, false), 'no_account_evidence', 'no recorded account, no attempt');
select is((select count(*)::int from crm_private.clef_reply_trial_attempts), 0, 'and nothing spent');
-- A context builder that cannot vouch for the current turn spends nothing.
select pg_temp.inbound(4);
select pg_temp.claim();
savepoint turns;
create or replace function crm_private.clef_reply_turns(
  p_message_id uuid, p_occurred_at timestamptz, p_client_id uuid, p_artist_id uuid,
  p_conversation_id uuid, p_channel text, p_integration_key text,
  out turns jsonb, out complete boolean, out current_proven boolean
) language sql as $$
  select current_setting('test.turns')::jsonb, true, nullif(current_setting('test.proven', true), '')::boolean
$$;
select set_config('test.turns', '[{"speaker":"client","text":"Turn 4"}]', true);
select set_config('test.proven', '', true);
select is(pg_temp.reserve(), 'unproven_turn', 'unknown proof');
select set_config('test.proven', 'false', true);
select is(pg_temp.reserve(), 'unproven_turn', 'no proof');
select set_config('test.proven', 'true', true);
select set_config('test.turns', '[{"speaker":"client","text":"Turn 3"}]', true);
select is(pg_temp.reserve(), 'unproven_turn', 'the current turn is missing from what would be sent');
select is((select count(*)::int from crm_private.clef_reply_trial_attempts), 0, 'and nothing is spent');
rollback to savepoint turns;
select is(pg_temp.reserve(), 'reserved', 'a new proven message in the exact live claim');
select is(pg_temp.reserve(), 'replayed', 'once per message');
-- Turn 3 has no account, so the context is incomplete.
select is(pg_temp.record(4), 'recorded');
select is((select reply_state || '/' || reply_status || ' ' || enquiry_state || '/' || enquiry_status
    from crm_private.clef_reply_trial_attempts where slot = 1),
  'unclear/abstained review/abstained', 'incomplete context never closes anything');
select is(pg_temp.record(4), 'not_reserved', 'recorded once');
select is(pg_temp.next(5), 'reserved', 'second');
-- Another account behind the same integration_key: nothing is spent or counted.
savepoint rebound;
select pg_temp.inbound(12, true, repeat('b', 64));
select pg_temp.claim();
select is(pg_temp.reserve(), 'account_changed', 'a message of another account');
rollback to savepoint rebound;
-- The rest is asked of the second attempt while its message, lease and context
-- are untouched, so only the change under test can make it stale.
savepoint rebound_in_flight;
insert into crm_private.communication_account_evidence
  (message_id, artist_id, client_id, conversation_id, channel, integration_key, provider_message_id, account_fingerprint)
select id, artist_id, 'f4281111-1111-4111-8111-111111111111', conversation_id, 'instagram', 'vladimir-instagram',
  provider_message_id, repeat('b', 64)
from public.communication_messages where provider_message_id = 'ig_mid_TRIAL428-3';
select is(pg_temp.record(5), 'stale', 'another account appearing loses the answer in flight');
rollback to savepoint rebound_in_flight;savepoint reconfigured;
update public.artist_integrations set configuration = '{"instagram_user_id":"17841400000009999"}'::jsonb
  where integration_key = 'vladimir-instagram';
select is(pg_temp.reserve(), 'account_changed', 'another account configured, before any message of it');
rollback to savepoint reconfigured;
savepoint disabled;
update public.artist_integrations set is_enabled = false where integration_key = 'vladimir-instagram';
select is(pg_temp.reserve(), 'account_changed', 'a disabled integration');
rollback to savepoint disabled;
savepoint stopped;
update crm_private.clef_reply_trial_admission set enabled = false;
select is(pg_temp.record(5), 'stale', 'an answer after STOP is not a recorded one');
rollback to savepoint stopped;
savepoint expired;
alter table crm_private.clef_reply_trial_admission disable trigger stamp_clef_reply_trial_admission;
update crm_private.clef_reply_trial_admission set expires_at = now() - interval '1 second';
select is(pg_temp.record(5), 'stale', 'nor after the expiry');
rollback to savepoint expired;
savepoint moved;
update public.crm_agent_jobs set lease_token = gen_random_uuid() where id = 'f4288111-1111-4111-8111-111111111111';
select is(pg_temp.record(5), 'stale', 'nor after the lease moved');
rollback to savepoint moved;
select is(pg_temp.record(5), 'recorded', 'with none of those changes it counts');
select is(pg_temp.next(6), 'reserved', 'third');
select is(pg_temp.next(7), 'budget', 'there is no fourth');
select is((select sum(neurons)::int from crm_private.clef_reply_trial_attempts), 4290, 'the lifetime worst case');
select throws_ok('delete from crm_private.clef_reply_trial_attempts', '55000', null, 'no refund');
select throws_ok($$ update crm_private.clef_reply_trial_attempts set event_hash = repeat('0', 64) $$,
  '55000', null, 'no rewrite');

alter table crm_private.clef_reply_trial_admission disable trigger stamp_clef_reply_trial_admission;
update crm_private.clef_reply_trial_admission set expires_at = now() - interval '1 second';
select is(pg_temp.next(9), 'off', 'expired');
update crm_private.clef_reply_trial_admission set expires_at = now() + interval '47 hours';
alter table crm_private.clef_reply_trial_admission enable trigger stamp_clef_reply_trial_admission;
update crm_private.clef_reply_trial_admission set enabled = false;
select is(pg_temp.next(8), 'off', 'stopped');
select throws_ok($$ update crm_private.clef_reply_trial_admission set enabled = true $$, '23514', null,
  'a stop is final');
select throws_ok('delete from crm_private.clef_reply_trial_admission', '55000', null, 'and cannot be forgotten');

select is(crm_private.clef_reply_trial_report() -> 'eligibility',
  '{"reserved": 3, "out_of_scope": 1, "no_account_evidence": 1, "replayed": 1, "budget": 1}'::jsonb,
  -- Answers inside rolled-back savepoints left no count.
  'every answer of the running trial is counted');
select ok(crm_private.clef_reply_trial_report()::text !~ '[0-9a-f]{8}-[0-9a-f]{4}|[a-f0-9]{64}|Turn|example',
  'the report names no message, person or account');
-- The consumed pilot is left as it was.
select is((select count(*)::int from crm_private.clef_reply_shadow_budget_ledger), 0, 'old ledger untouched');
select is((select daily_call_limit from crm_private.clef_reply_shadow_admission), 0, 'old cap untouched');
select ok((select not enabled and first_enabled_at is null from crm_private.clef_reply_shadow_residual_admission),
  'old residual admission untouched');

set local role authenticated;
select throws_ok($$ select public.service_reserve_clef_reply_shadow_trial(gen_random_uuid(), gen_random_uuid()) $$,
  '42501', null, 'not callable by a signed-in user');
reset role;

select * from finish();
rollback;
