-- 416_reaction_exact_target.sql
--
-- A studio reaction closes only the exact client message it was put on, and a
-- client reaction is not a new message. Synthetic, rolled back.

begin;
select no_plan();
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('f4161111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'meta_cloud_api', 'vladimir-production', '{}'::jsonb, true);
insert into public.clients (id, full_name, email, phone) values
  ('f4162222-2222-4222-8222-222222222222', 'Reaction Client', 'reaction-416@example.test', '+447700900416');
insert into public.enquiries (id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at)
values ('f4163333-3333-4333-8333-333333333333', 'f4162222-2222-4222-8222-222222222222',
  'a1111111-1111-4111-8111-111111111111', 'ENQ-2099-4160', 'f4164444-4444-4444-8444-444444444444',
  repeat('e', 64), 'converted', 'complete', 'Reaction Client', 'reaction-416@example.test', '2026-08-05', now());

create function pg_temp.client(p_id text, p_body text, p_ago interval) returns jsonb language sql as $$
  select public.record_communication_inbound_message('a1111111-1111-4111-8111-111111111111', 'whatsapp',
    'vladimir-production', '447700900416', p_id, now() - p_ago, 'text', p_body);
$$;
create function pg_temp.react(p_id text, p_target text, p_emoji text, p_ago interval, p_direction text default 'outbound') returns jsonb language sql as $$
  select public.service_record_whatsapp_reaction('a1111111-1111-4111-8111-111111111111', 'vladimir-production',
    '447700900416', p_id, now() - p_ago, p_direction, p_target, p_emoji);
$$;
create function pg_temp.conversation() returns public.communication_conversations language sql stable as $$
  select c from public.communication_conversations c where c.channel = 'whatsapp' and c.external_contact_id = '447700900416';
$$;
create function pg_temp.waiting() returns boolean language sql stable as $$
  select crm_private.conversation_awaiting_reply_since((pg_temp.conversation()).id) is not null;
$$;

select pg_temp.client('wamid.SYNTH416FIRST0001', 'Hello', interval '7 hours');
select public.record_communication_outbound_echo('a1111111-1111-4111-8111-111111111111', 'whatsapp',
  'vladimir-production', '447700900416', 'wamid.SYNTH416STUDIO001', now() - interval '6 hours', 'text', 'Synthetic studio note');
select pg_temp.client('wamid.SYNTH416CLIENT001', 'Thank you so much, see you!', interval '5 hours');
select ok(pg_temp.waiting(), 'the client''s thanks is waiting');
select pg_temp.react('wamid.SYNTH416REACT0001', 'wamid.SYNTH416OTHER0001', '👍', interval '290 minutes');
select pg_temp.react('wamid.SYNTH416REACT0002', null, '👍', interval '280 minutes');
select ok(pg_temp.waiting(), 'another or unreadable target closes nothing');
select pg_temp.react('wamid.SYNTH416REACT0003', 'wamid.SYNTH416CLIENT001', '👍', interval '270 minutes');
select ok(not pg_temp.waiting(), 'a reaction on that exact message closes it');
update public.communication_conversations set integration_key = 'other-account-416' where id = (pg_temp.conversation()).id;
select ok(pg_temp.waiting(), 'not across accounts');
update public.communication_conversations set integration_key = 'vladimir-production' where id = (pg_temp.conversation()).id;
select pg_temp.react('wamid.SYNTH416REACT0004', 'wamid.SYNTH416CLIENT001', null, interval '260 minutes');
select ok(pg_temp.waiting(), 'removing it reopens');
select pg_temp.react('wamid.SYNTH416REACT0003', 'wamid.SYNTH416CLIENT001', '👍', interval '270 minutes');
select ok(pg_temp.waiting(), 'a replayed add does not undo the removal');
select pg_temp.react('wamid.SYNTH416REACT0005', 'wamid.SYNTH416CLIENT001', '❤️', interval '250 minutes');
select ok(not pg_temp.waiting(), 'a later add closes again');
select pg_temp.react('wamid.SYNTH416REACT0005', 'wamid.SYNTH416CLIENT001', null, interval '250 minutes');
select ok(pg_temp.waiting(), 'a removal under the add''s own id is honoured');
select pg_temp.client('wamid.SYNTH416CLIENT002', 'Can we move Friday?', interval '4 hours');
select pg_temp.react('wamid.SYNTH416REACT0006', 'wamid.SYNTH416CLIENT002', '👍', interval '230 minutes');
select ok(pg_temp.waiting(), 'a question stays open');

select pg_temp.client('wamid.SYNTH416CLIENT004', 'Можно перенести запись на пятницу', interval '200 minutes');
select pg_temp.react('wamid.SYNTH416REACT0007', 'wamid.SYNTH416CLIENT004', '👍', interval '190 minutes');
select ok(pg_temp.waiting(), 'a request without a question mark stays open');

-- A mark closes only when it can belong to one message.
insert into crm_private.client_reply_marks (artist_id, client_id, message_at, reply_state, source)
values ('a1111111-1111-4111-8111-111111111111', 'f4162222-2222-4222-8222-222222222222',
  now() - interval '200 minutes', 'no_reply_needed', 'operator');
select ok(not pg_temp.waiting(), 'a mark on the only message of that time counts');
select pg_temp.client('wamid.SYNTH416CLIENT005', 'Second message at the same instant', interval '200 minutes');
select is(crm_private.studio_reaction_acknowledged_at((select id from public.communication_messages
  where provider_message_id = 'wamid.SYNTH416CLIENT004')), null::timestamptz, 'a shared time makes the mark ambiguous');

-- A reaction stored before this change has no metadata and closes nothing new.
select pg_temp.client('wamid.SYNTH416CLIENT003', 'Thank you so much!', interval '3 hours');
insert into public.communication_messages (conversation_id, artist_id, channel, direction, origin, status, message_type,
  provider_message_id, provider_timestamp, sent_at)
values ((pg_temp.conversation()).id, 'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'provider_app', 'sent',
  'reaction', 'wamid.SYNTH416LEGACY0001', now() - interval '2 hours', now() - interval '2 hours');
select ok(pg_temp.waiting(), 'an unbound earlier reaction leaves fresh input open');

-- A client reaction on an unknown route or target writes nothing at all.
create function pg_temp.quiet() returns text language sql stable as $$
  select concat_ws('|',
    (select jsonb_agg(to_jsonb(c) order by c.id) from public.communication_conversations c),
    (select count(*) from public.crm_agent_jobs),
    crm_private.client_ai_watermark('a1111111-1111-4111-8111-111111111111', 'f4162222-2222-4222-8222-222222222222'));
$$;
create function pg_temp.stored() returns bigint language sql stable as $$
  select (select count(*) from public.communication_messages) + (select count(*) from crm_private.communication_reaction_targets);
$$;
update public.communication_conversations set integration_key = 'other-account-416' where id = (pg_temp.conversation()).id;
create temp table before_416 as select pg_temp.quiet() as quiet, pg_temp.stored() as stored;
select is(public.service_record_whatsapp_reaction('a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  '447700900999', 'wamid.SYNTH416NOROUTE01', now(), 'inbound', 'wamid.SYNTH416STUDIO001', '🙏')->>'reason',
  'reaction_unbound', 'an absent conversation is refused');
select is(public.service_record_whatsapp_reaction('a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  '447700900416', 'wamid.SYNTH416MISMATCH1', now(), 'inbound', 'wamid.SYNTH416STUDIO001', '🙏')->>'reason',
  'reaction_unbound', 'another account is refused');
select is(pg_temp.react('wamid.SYNTH416NOTARGET1', 'wamid.SYNTH416OTHER0001', '🙏', interval '1 minute', 'inbound')->>'reason',
  'reaction_unbound', 'an unknown target is refused');
select results_eq('select pg_temp.quiet(), pg_temp.stored()', 'select quiet, stored from before_416',
  'no contact, message, rebind, activity or job');
update public.communication_conversations set integration_key = 'vladimir-production' where id = (pg_temp.conversation()).id;
update before_416 set quiet = pg_temp.quiet();

select is((pg_temp.react('wamid.SYNTH416INBOUND01', 'wamid.SYNTH416STUDIO001', '🙏', interval '1 minute', 'inbound')->>'changed')::boolean,
  true, 'a client reaction to a known studio message is stored');
select is((pg_temp.react('wamid.SYNTH416INBOUND01', 'wamid.SYNTH416STUDIO001', '🙏', interval '1 minute', 'inbound')->>'changed')::boolean,
  false, 'and its replay is a duplicate');
select results_eq('select pg_temp.quiet()', 'select quiet from before_416',
  'without moving the conversation, context or jobs');

-- A studio removal that names no target still takes the closure away.
select pg_temp.client('wamid.SYNTH416CLIENT007', 'Thank you so much!', interval '55 seconds');
select pg_temp.react('wamid.SYNTH416REACT0008', 'wamid.SYNTH416CLIENT007', '👍', interval '50 seconds');
create temp table inert_416 as select
  (select count(*) from public.communication_messages where direction = 'inbound') as inbound,
  (select count(*) from public.communication_conversations) as conversations,
  (select count(*) from public.crm_agent_jobs) as jobs;
select is(public.service_record_whatsapp_reaction('a1111111-1111-4111-8111-111111111111', 'vladimir-production',
  '447700900999', 'wamid.SYNTH416GONE00001', now() - interval '45 seconds', 'outbound', null, null)->>'reason',
  'reaction_unbound', 'a removal on an unknown route is refused');
select ok(not pg_temp.waiting(), 'and does not touch this thread');
select pg_temp.react('wamid.SYNTH416GONE00002', null, null, interval '40 seconds');
select ok(pg_temp.waiting(), 'a targetless removal reopens it');
select results_eq($q$select (select count(*) from public.communication_messages where direction = 'inbound'),
    (select count(*) from public.communication_conversations), (select count(*) from public.crm_agent_jobs)$q$,
  'select inbound, conversations, jobs from inert_416', 'without an inbound message, contact or job');

-- A -> B: the thread moves to another account. A reaction from B on a message
-- that came through A is refused and closes nothing.
select pg_temp.client('wamid.SYNTH416CLIENT006', 'Thank you so much!', interval '30 seconds');
update public.artist_integrations set is_enabled = false where id = 'f4161111-1111-4111-8111-111111111111';
insert into public.artist_integrations (id, artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values ('f4161111-1111-4111-8111-111111111112', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'meta_cloud_api', 'vladimir-staging', '{}'::jsonb, true);
update public.communication_conversations set integration_key = 'vladimir-staging' where id = (pg_temp.conversation()).id;
select is(public.service_record_whatsapp_reaction('a1111111-1111-4111-8111-111111111111', 'vladimir-staging',
  '447700900416', 'wamid.SYNTH416FROMB0001', now(), 'outbound', 'wamid.SYNTH416CLIENT006', '👍')->>'reason',
  'reaction_unbound', 'account B cannot react to a message of account A');
select ok(pg_temp.waiting(), 'and the dialogue stays open');

select * from finish();
rollback;
