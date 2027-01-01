-- 427_clef_reply_context.sql
--
-- #1639: the account a message was actually seen on or sent from decides what
-- enters the Clef context, not the integration_key it was filed under.
-- Synthetic, rolled back.

begin;
select plan(28);
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.clients (id, full_name, email) values
  ('f4271111-1111-4111-8111-111111111111', 'Context Client', 'context-427@example.test');
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('a1111111-1111-4111-8111-111111111111', 'whatsapp', 'meta_cloud_api', 'vladimir-production', '{}'::jsonb, true)
on conflict do nothing;
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('f4276111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'f4271111-1111-4111-8111-111111111111', 'linked', 'vladimir-production', '447700900427'),
 ('f4276222-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'instagram', 'f4271111-1111-4111-8111-111111111111', 'linked', 'vladimir-instagram', '900000000000427');
insert into public.artist_integrations (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('a1111111-1111-4111-8111-111111111111', 'instagram', 'instagram_login', 'vladimir-instagram',
  '{"instagram_user_id":"17841400000000427"}'::jsonb, true)
on conflict do nothing;

-- A and B are two provider accounts behind the same integration_key.
create function pg_temp.fp(p text) returns text language sql as $$
  select encode(extensions.digest(p, 'sha256'), 'hex');
$$;
create function pg_temp.inbound(n int, p_account text, p_type text default 'text') returns jsonb language sql as $$
  select public.service_record_communication_inbound_with_account(
    p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'whatsapp',
    p_integration_key := 'vladimir-production', p_external_contact_id := '447700900427',
    p_provider_message_id := 'wamid.CONTEXT427-' || n, p_provider_timestamp := now() - (40 - n) * interval '1 minute',
    p_message_type := p_type, p_body := case when p_type = 'text' then 'Turn ' || n end,
    p_account_fingerprint := pg_temp.fp(p_account));
$$;
create function pg_temp.echo(n int, p_wamid text, p_account text) returns jsonb language sql as $$
  select public.service_record_communication_echo_with_account(
    p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'whatsapp',
    p_integration_key := 'vladimir-production', p_external_contact_id := '447700900427',
    p_provider_message_id := p_wamid, p_provider_timestamp := now() - (40 - n) * interval '1 minute',
    p_message_type := 'text', p_body := 'Turn ' || n, p_account_fingerprint := pg_temp.fp(p_account));
$$;
-- A CRM send as the composer and drain leave it: queued and leased, then intended.
create function pg_temp.lease(n int) returns void language plpgsql as $$
declare
  v_message uuid := ('f427700' || n || '-1111-4111-8111-111111111111')::uuid;
  v_job uuid := ('f427800' || n || '-1111-4111-8111-111111111111')::uuid;
begin
  insert into public.communication_messages (id, conversation_id, artist_id, channel, direction, origin, status, body, created_at)
  values (v_message, 'f4276111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
    'whatsapp', 'outbound', 'crm', 'queued', 'Turn ' || n, now() - (40 - n) * interval '1 minute');
  insert into public.integration_outbox (id, artist_id, kind, status, communication_message_id, client_id, dedupe_key, payload)
  values (v_job, 'a1111111-1111-4111-8111-111111111111', 'whatsapp_message', 'pending', v_message,
    'f4271111-1111-4111-8111-111111111111', 'context:427-' || n, '{}'::jsonb);
  update public.integration_outbox set status = 'leased', leased_by = 'worker-427', leased_at = clock_timestamp(),
    lease_expires_at = clock_timestamp() + interval '2 minutes' where id = v_job;
end;
$$;
create function pg_temp.intend(n int) returns void language sql as $$
  select public.service_begin_communication_send(('f427800' || n || '-1111-4111-8111-111111111111')::uuid, 'worker-427');
$$;
create function pg_temp.send(n int) returns void language sql as $$
  select pg_temp.lease(n);
  select pg_temp.intend(n);
$$;
create function pg_temp.client(p uuid) returns void language sql as $$
  update public.communication_conversations set client_id = p where id = 'f4276111-1111-4111-8111-111111111111';
$$;
create function pg_temp.ack(n int, p_wamid text, p_account text) returns text language sql as $$
  select public.service_record_outbox_result_with_account(('f427800' || n || '-1111-4111-8111-111111111111')::uuid,
    'worker-427', true, p_wamid, null, pg_temp.fp(p_account)) ->> 'status';
$$;
create function pg_temp.account(p_wamid text) returns text language sql as $$
  select coalesce((select case e.account_fingerprint when pg_temp.fp('A') then 'A' when pg_temp.fp('B') then 'B' else 'other' end
    from public.communication_messages m
    join crm_private.communication_account_evidence e on e.message_id = m.id
    where m.provider_message_id = p_wamid), 'unproven');
$$;
-- What the reservation would read for one inbound message.
create function pg_temp.context(n int) returns text language sql as $$
  select (select string_agg(t ->> 'text', ' | ') from jsonb_array_elements(c.turns) t) || ' / ' || c.complete
  from public.communication_messages m
  join public.communication_conversations v on v.id = m.conversation_id
  cross join lateral crm_private.clef_reply_turns(m.id, m.provider_timestamp, v.client_id, m.artist_id,
    v.id, m.channel::text, v.integration_key) c
  where m.provider_message_id = 'wamid.CONTEXT427-' || n;
$$;

-- An old message: ingested without any account.
select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900427', 'wamid.CONTEXT427-1', now() - interval '39 minutes', 'text', 'Turn 1');
select pg_temp.inbound(1, 'A');
select is(pg_temp.account('wamid.CONTEXT427-1'), 'unproven', 'a duplicate never backfills an old message');

select pg_temp.inbound(2, 'A');
select is(pg_temp.account('wamid.CONTEXT427-2'), 'A', 'new inbound carries the account it was seen on');
select is(pg_temp.context(2), 'Turn 2 / false', 'an unproven turn is withheld and keeps the context incomplete');

select pg_temp.send(3);
select is(pg_temp.ack(3, 'wamid.CONTEXT427-S3', 'A'), 'succeeded', 'the send is acknowledged');
select is(pg_temp.account('wamid.CONTEXT427-S3'), 'A', 'and carries the account of its endpoint');

-- An echo of another account got there first.
select pg_temp.send(4);
select pg_temp.echo(4, 'wamid.CONTEXT427-S4', 'B');
select is(pg_temp.ack(4, 'wamid.CONTEXT427-S4', 'A'), 'succeeded', 'the mismatched echo is still folded in');
select is(pg_temp.account('wamid.CONTEXT427-S4'), 'unproven', 'and leaves the message unproven');

-- A matching early echo keeps the proof.
select pg_temp.send(5);
select pg_temp.echo(5, 'wamid.CONTEXT427-S5', 'A');
select pg_temp.ack(5, 'wamid.CONTEXT427-S5', 'A');
select is(pg_temp.account('wamid.CONTEXT427-S5'), 'A', 'a matching early echo agrees');

-- An acknowledgement from a worker without the lease records nothing.
select pg_temp.send(6);
select throws_ok($$select public.service_record_outbox_result_with_account('f4278006-1111-4111-8111-111111111111',
  'other-worker', true, 'wamid.CONTEXT427-S6', null, pg_temp.fp('A'))$$, null, null, 'another worker proves nothing');

-- The tuple, the lease and the receipt must all be the claimed ones.
insert into public.clients (id, full_name, email) values
  ('f4271222-1111-4111-8111-111111111111', 'Other Client', 'other-427@example.test');
select pg_temp.lease(1);
select pg_temp.client('f4271222-1111-4111-8111-111111111111');
select pg_temp.intend(1);
select pg_temp.client('f4271111-1111-4111-8111-111111111111');
select is(pg_temp.ack(1, 'wamid.CONTEXT427-R1', 'A') || ' ' || pg_temp.account('wamid.CONTEXT427-R1'),
  'succeeded unproven', 'a rebind between claim and intent proves nothing');
select pg_temp.send(2);
select pg_temp.client('f4271222-1111-4111-8111-111111111111');
select is(pg_temp.ack(2, 'wamid.CONTEXT427-R2', 'A') || ' ' || pg_temp.account('wamid.CONTEXT427-R2'),
  'succeeded unproven', 'a rebind between intent and acknowledgement proves nothing');
select is((select count(*)::int from crm_private.communication_message_accounts
    where message_id = 'f4277002-1111-4111-8111-111111111111'), 0, 'not even the key is stamped on the other client');
select pg_temp.client('f4271111-1111-4111-8111-111111111111');
select pg_temp.send(8);
update public.integration_outbox set lease_expires_at = clock_timestamp() - interval '1 second'
  where id = 'f4278008-1111-4111-8111-111111111111';
select is(pg_temp.ack(8, 'wamid.CONTEXT427-R8', 'A') || ' ' || pg_temp.account('wamid.CONTEXT427-R8'),
  'succeeded unproven', 'an expired lease acknowledges but proves nothing');
select pg_temp.send(9);
update public.communication_messages set provider_message_id = 'wamid.CONTEXT427-OLD'
  where id = 'f4277009-1111-4111-8111-111111111111';
select is(pg_temp.ack(9, 'wamid.CONTEXT427-R9', 'A') || ' ' || pg_temp.account('wamid.CONTEXT427-OLD'),
  'succeeded unproven', 'a message keeping another receipt proves nothing');
-- An echo of the right account whose evidence names another client.
select pg_temp.send(7);
select pg_temp.client('f4271222-1111-4111-8111-111111111111');
select pg_temp.echo(7, 'wamid.CONTEXT427-R7', 'A');
select pg_temp.client('f4271111-1111-4111-8111-111111111111');
select is(pg_temp.ack(7, 'wamid.CONTEXT427-R7', 'A') || ' ' || pg_temp.account('wamid.CONTEXT427-R7'),
  'succeeded unproven', 'an early echo must match the whole tuple');
-- Out of the windows read below.
update public.communication_messages set created_at = now() - interval '3 hours' where id in (
  select ('f427700' || n || '-1111-4111-8111-111111111111')::uuid from unnest(array[1, 2, 7, 8, 9]) n);

-- Rotation under the same key.
select pg_temp.inbound(7, 'B');
select is(pg_temp.context(7), 'Turn 7 / false', 'no turn of the previous account is supplied');

-- Five new turns of one account: old NULL and rotation leave the window.
select pg_temp.inbound(8, 'B');
select pg_temp.inbound(9, 'B');
select pg_temp.inbound(10, 'B');
select is(pg_temp.context(10), 'Turn 7 | Turn 8 | Turn 9 | Turn 10 / false', 'four proven turns are not yet a window');
select pg_temp.inbound(11, 'B');
select is(pg_temp.context(11), 'Turn 7 | Turn 8 | Turn 9 | Turn 10 | Turn 11 / true', 'the bounded window recovers');
select pg_temp.inbound(12, 'B', 'image');
select pg_temp.inbound(13, 'B');
select is(pg_temp.context(13), 'Turn 9 | Turn 10 | Turn 11 | Turn 13 / false', 'media inside the window keeps it incomplete');

-- Instagram, the same contract.
insert into public.communication_messages (id, conversation_id, artist_id, channel, direction, origin, status, body, created_at)
values ('f4277000-2222-4111-8111-111111111111', 'f4276222-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'instagram', 'outbound', 'crm', 'queued', 'Ig 4', now() - interval '47 minutes');
insert into public.integration_outbox (id, artist_id, kind, status, communication_message_id, client_id, dedupe_key, payload)
values ('f4278000-2222-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111', 'instagram_message', 'pending',
  'f4277000-2222-4111-8111-111111111111', 'f4271111-1111-4111-8111-111111111111', 'context:427-ig', '{}'::jsonb);
update public.integration_outbox set status = 'leased', leased_by = 'worker-427', leased_at = clock_timestamp(),
  lease_expires_at = clock_timestamp() + interval '2 minutes' where id = 'f4278000-2222-4111-8111-111111111111';
select public.service_begin_communication_send('f4278000-2222-4111-8111-111111111111', 'worker-427');
select is(public.service_record_outbox_result_with_account('f4278000-2222-4111-8111-111111111111', 'worker-427',
    true, 'ig_mid_CONTEXT427S', null, pg_temp.fp('A')) ->> 'status' || ' ' || pg_temp.account('ig_mid_CONTEXT427S'),
  'succeeded A', 'an exact Instagram acknowledgement is proven');
select public.service_record_communication_inbound_with_account(
  p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'instagram',
  p_integration_key := 'vladimir-instagram', p_external_contact_id := '900000000000427',
  p_provider_message_id := 'wamid.CONTEXT427-20', p_provider_timestamp := now() - interval '50 minutes',
  p_message_type := 'text', p_body := 'Ig 1', p_account_fingerprint := pg_temp.fp('A'));
select public.service_record_communication_echo_with_account(
  p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'instagram',
  p_integration_key := 'vladimir-instagram', p_external_contact_id := '900000000000427',
  p_provider_message_id := 'ig_mid_CONTEXT427E', p_provider_timestamp := now() - interval '49 minutes',
  p_message_type := 'text', p_body := 'Ig 2', p_account_fingerprint := pg_temp.fp('A'));
select public.service_record_communication_inbound_with_account(
  p_artist_id := 'a1111111-1111-4111-8111-111111111111', p_channel := 'instagram',
  p_integration_key := 'vladimir-instagram', p_external_contact_id := '900000000000427',
  p_provider_message_id := 'wamid.CONTEXT427-21', p_provider_timestamp := now() - interval '48 minutes',
  p_message_type := 'text', p_body := 'Ig 3', p_account_fingerprint := pg_temp.fp('A'));
select is(pg_temp.context(21), 'Ig 1 | Ig 2 | Ig 3 / true', 'one Instagram account is a complete context');

select throws_ok($$update crm_private.communication_account_evidence set account_fingerprint = pg_temp.fp('A')$$,
  null, 'account evidence is append-only', 'evidence is never rewritten');
select ok(
  not has_function_privilege('authenticated', 'public.service_record_outbox_result_with_account(uuid,text,boolean,text,text,text)', 'execute')
  and not has_function_privilege('anon', 'public.service_record_communication_inbound_with_account(uuid,text,text,text,text,timestamptz,text,text,jsonb,jsonb,text)', 'execute')
  and not has_table_privilege('service_role', 'crm_private.communication_account_evidence', 'select'),
  'service wrappers only, and no table access');

-- An open enquiry only, then the client's message reaches the reservation.
insert into public.enquiries (id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint,
  status, intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at)
values ('f4272111-1111-4111-8111-111111111111', 'f4271111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111', 'ENQ-2099-427001', 'f4272111-1111-4111-8111-222222222222',
  md5('427-a') || md5('427-b'), 'reviewing', 'complete', 'Context Client', 'context-427@example.test',
  '2026-08-05', now());
select pg_temp.inbound(30, 'B');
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

select is((select c ->> 'status' || ' ' || (c ->> 'relationship') from claim), 'reserved existing_enquiry',
  'an open enquiry is its own relationship');
select is((select string_agg(t ->> 'text', ' | ') || ' / ' || (c ->> 'context_complete')
    from claim, jsonb_array_elements(c -> 'turns') t group by c),
  'Turn 10 | Turn 11 | Turn 13 | Turn 30 / false', 'the reservation reads the same bounded window');
select is((select (c - 'turns' - 'message_id' - 'dispatch_within_ms' - 'status' - 'relationship' - 'context_complete') from claim),
  '{"deposit_outstanding": false, "has_confirmed_booking": false, "has_open_follow_up": false, "has_pending_booking": false, "has_upcoming_booking": false, "terminal_booking_closure_proven": false}'::jsonb,
  'obligations and strict terminal proof are booleans, with no amounts and no fingerprint');

-- A current message with no account on record, despite an open enquiry.
select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900427', 'wamid.CONTEXT427-31', now() - interval '5 minutes', 'text', 'Turn 31');
update public.crm_agent_jobs set status = 'pending', lease_token = null, lease_until = null
  where id = 'f4278111-1111-4111-8111-111111111111';
update public.crm_agent_jobs set status = 'processing', lease_token = 'f427a222-1111-4111-8111-111111111111',
  lease_until = now() + interval '5 minutes', created_at = clock_timestamp(),
  snapshot_hash = crm_private.client_ai_watermark(artist_id, client_id)
  where id = 'f4278111-1111-4111-8111-111111111111';
create temp table unproven as select public.service_reserve_clef_reply_shadow(
  'f4278111-1111-4111-8111-111111111111', 'f427a222-1111-4111-8111-111111111111') as c;
select is((select c ->> 'status' || ' ' || (c ->> 'relationship') || ' ' || (c ->> 'context_complete') from unproven),
  'reserved unknown false', 'an unproven message states no relationship');
select is((select string_agg(t ->> 'text', ' | ') from unproven, jsonb_array_elements(c -> 'turns') t),
  'Turn 31', 'and carries nothing earlier');

select * from finish(true);
rollback;
