-- 427_clef_reply_context.sql
--
-- #1639: a CRM send carries its own account into the Clef context, an echo of
-- another account does not, and an open enquiry is its own relationship.
-- Synthetic, rolled back.

begin;
select plan(12);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.clients (id, full_name, email) values
  ('f4271111-1111-4111-8111-111111111111', 'Context Client', 'context-427@example.test');
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('a1111111-1111-4111-8111-111111111111', 'whatsapp', 'meta_cloud_api', 'vladimir-production', '{}'::jsonb, true)
on conflict do nothing;
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4276111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'f4271111-1111-4111-8111-111111111111', 'linked', 'vladimir-production', '447700900427');

-- Three CRM sends, queued as the composer leaves them.
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
)
select ('f427700' || n || '-1111-4111-8111-111111111111')::uuid, 'f4276111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'crm', 'queued', 'Studio turn ' || n,
  now() - (10 - n) * interval '1 hour'
from generate_series(1, 3) n;
insert into public.integration_outbox (id, artist_id, kind, status, communication_message_id, client_id, dedupe_key, payload)
select ('f427800' || n || '-1111-4111-8111-111111111111')::uuid, 'a1111111-1111-4111-8111-111111111111',
  'whatsapp_message', 'pending', ('f427700' || n || '-1111-4111-8111-111111111111')::uuid,
  'f4271111-1111-4111-8111-111111111111', 'context:427-' || n, '{}'::jsonb
from generate_series(1, 3) n;

create function pg_temp.lease(n int) returns void language sql as $$
  update public.integration_outbox set status = 'leased', leased_by = 'worker-427', leased_at = clock_timestamp(),
    lease_expires_at = clock_timestamp() + interval '2 minutes'
    where id = ('f427800' || n || '-1111-4111-8111-111111111111')::uuid;
$$;
create function pg_temp.ack(n int, p_wamid text) returns text language sql as $$
  select public.record_whatsapp_outbox_result(('f427800' || n || '-1111-4111-8111-111111111111')::uuid,
    'worker-427', true, p_wamid, null) ->> 'status';
$$;
create function pg_temp.account(n int) returns text language sql as $$
  select coalesce((select integration_key from crm_private.communication_message_accounts
    where message_id = ('f427700' || n || '-1111-4111-8111-111111111111')::uuid), 'unproven');
$$;
create function pg_temp.intend(n int) returns boolean language sql as $$
  select (public.service_begin_communication_send(('f427800' || n || '-1111-4111-8111-111111111111')::uuid,
    'worker-427') ->> 'proceed')::boolean;
$$;

-- 1: leased, intended, acknowledged.
select pg_temp.lease(1);
select ok(pg_temp.intend(1), 'the send is intended');
select is(pg_temp.ack(1, 'wamid.CONTEXT427A'), 'succeeded', 'and acknowledged');
select is(pg_temp.account(1), 'vladimir-production', 'the send carries its account');

-- 2: the echo of this send arrived first, through another account.
select pg_temp.lease(2);
select pg_temp.intend(2);
select public.record_communication_outbound_echo('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900427', 'wamid.CONTEXT427B', now() - interval '8 hours', 'text', 'Studio turn 2');
-- Only to stand for an echo recorded under a different account.
alter table crm_private.communication_message_accounts disable trigger keep_communication_message_account;
update crm_private.communication_message_accounts set integration_key = 'other-account'
  where message_id in (select id from public.communication_messages where provider_message_id = 'wamid.CONTEXT427B');
alter table crm_private.communication_message_accounts enable trigger keep_communication_message_account;
select is(pg_temp.ack(2, 'wamid.CONTEXT427B'), 'succeeded', 'the early echo is folded in');
select is(pg_temp.account(2), 'unproven', 'a disagreeing echo leaves the message unproven');

-- 3: the conversation moved to another account between lease and intent.
select pg_temp.lease(3);
update public.communication_conversations set integration_key = 'other-account'
  where id = 'f4276111-1111-4111-8111-111111111111';
select pg_temp.intend(3);
update public.communication_conversations set integration_key = 'vladimir-production'
  where id = 'f4276111-1111-4111-8111-111111111111';
select pg_temp.ack(3, 'wamid.CONTEXT427C');
select is(pg_temp.account(3), 'unproven', 'a rebinding is never read back as proof');

-- An open enquiry only, then the client's message reaches the reservation.
insert into public.enquiries (id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint,
  status, intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at)
values ('f4272111-1111-4111-8111-111111111111', 'f4271111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'ENQ-2099-427001', 'f4272111-1111-4111-8111-222222222222',
  md5('427-a') || md5('427-b'), 'reviewing', 'complete', 'Context Client', 'context-427@example.test',
  '2026-08-05', now());
select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900427', 'wamid.CONTEXT427IN', now() - interval '1 hour', 'text', 'Is Friday still free?');
insert into public.crm_agent_jobs (
  id, artist_id, workspace_id, client_id, job_type, source_event_id, snapshot_hash, status, attempts
)
select 'f4278111-1111-4111-8111-111111111111', a.id, a.workspace_id, 'f4271111-1111-4111-8111-111111111111',
       'refresh_client_ai_state', 'context-427:event',
       crm_private.client_ai_watermark(a.id, 'f4271111-1111-4111-8111-111111111111'), 'pending', 0
from public.artists a where a.id = 'a1111111-1111-4111-8111-111111111111';
update crm_private.conversation_reply_evidence_admission set writer_since = now() - interval '1 day';
update crm_private.clef_reply_shadow_admission set budget_identity = 'synthetic-context', daily_call_limit = 5,
  daily_neuron_limit = 5000, monthly_call_limit = 100, monthly_neuron_limit = 38000, expires_at = now() + interval '1 day';
update public.crm_agent_jobs set status = 'processing', lease_token = 'f427a111-1111-4111-8111-111111111111',
  lease_until = now() + interval '5 minutes', created_at = clock_timestamp(),
  snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
  where id = 'f4278111-1111-4111-8111-111111111111';
create temp table claim as select public.service_reserve_clef_reply_shadow(
  'f4278111-1111-4111-8111-111111111111', 'f427a111-1111-4111-8111-111111111111') as c;

select is((select c ->> 'status' from claim), 'reserved', 'reserved');
select is((select c ->> 'relationship' from claim), 'existing_enquiry', 'an open enquiry is its own relationship');
select is((select string_agg(t ->> 'text', ' | ') from claim, jsonb_array_elements(c -> 'turns') t),
  'Studio turn 1 | Is Friday still free?', 'only proven turns are supplied');
select is((select c ->> 'context_complete' from claim), 'false', 'anything earlier keeps the context incomplete');
select is((select (c - 'turns' - 'message_id' - 'dispatch_within_ms' - 'status' - 'relationship' - 'context_complete') from claim),
  '{"deposit_outstanding": false, "has_confirmed_booking": false, "has_open_follow_up": false, "has_pending_booking": false, "has_upcoming_booking": false}'::jsonb,
  'obligations are booleans, with no amounts');

-- Matching integration_key is not provider identity: still incomplete.
update public.communication_messages set status = 'failed', failed_at = now(), error_code = 'provider_failed' where id in
  ('f4277002-1111-4111-8111-111111111111', 'f4277003-1111-4111-8111-111111111111');
select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900427', 'wamid.CONTEXT427IN2', now() - interval '30 minutes', 'text', 'Or Saturday?');
update public.crm_agent_jobs set status = 'processing', created_at = clock_timestamp(),
  snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
  where id = 'f4278111-1111-4111-8111-111111111111';
-- The job's earlier claim of the first message is not this event's.
delete from crm_private.conversation_reply_evidence_claim where job_id = 'f4278111-1111-4111-8111-111111111111';
update public.crm_agent_jobs set status = 'pending', lease_token = null, lease_until = null
  where id = 'f4278111-1111-4111-8111-111111111111';
update public.crm_agent_jobs set status = 'processing', lease_token = 'f427a222-1111-4111-8111-111111111111',
  lease_until = now() + interval '5 minutes', created_at = clock_timestamp(),
  snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
  where id = 'f4278111-1111-4111-8111-111111111111';
select is((select string_agg(t ->> 'text', ' | ') || ' / ' || (c ->> 'context_complete')
    from (select public.service_reserve_clef_reply_shadow('f4278111-1111-4111-8111-111111111111',
      'f427a222-1111-4111-8111-111111111111') as c) x, jsonb_array_elements(c -> 'turns') t group by c),
  'Studio turn 1 | Is Friday still free? | Or Saturday? / false', 'matching keys alone never complete a context');

select * from finish(true);
rollback;
