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

-- A client reaction: recorded, but nothing about the thread moves.
create temp table before_416 as select last_inbound_at, last_message_at,
  crm_private.client_ai_watermark(artist_id, client_id) as watermark,
  (select count(*) from public.crm_agent_jobs where client_id = 'f4162222-2222-4222-8222-222222222222') as jobs
  from pg_temp.conversation();
select is((pg_temp.react('wamid.SYNTH416INBOUND01', 'wamid.SYNTH416CLIENT001', '🙏', interval '1 minute', 'inbound')->>'changed')::boolean,
  true, 'the client reaction is stored');
select results_eq(
  $q$select last_inbound_at, last_message_at, crm_private.client_ai_watermark(artist_id, client_id),
       (select count(*) from public.crm_agent_jobs where client_id = 'f4162222-2222-4222-8222-222222222222')
     from pg_temp.conversation()$q$,
  $q$select last_inbound_at, last_message_at, watermark, jobs from before_416$q$,
  'no new activity, context or job');

-- A reaction stored before this change has no metadata and keeps the old rule.
select pg_temp.client('wamid.SYNTH416CLIENT003', 'Thank you so much!', interval '3 hours');
insert into public.communication_messages (conversation_id, artist_id, channel, direction, origin, status, message_type,
  provider_message_id, provider_timestamp, sent_at)
values ((pg_temp.conversation()).id, 'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'provider_app', 'sent',
  'reaction', 'wamid.SYNTH416LEGACY0001', now() - interval '2 hours', now() - interval '2 hours');
select ok(not pg_temp.waiting(), 'an earlier stored reaction is unchanged');

select * from finish();
rollback;
