-- 298_today_pulse.sql
--
-- Phase 4: one server-side Today. The CRM and Telegram read the same items,
-- every item carries a rule reason, and acknowledgements hide exactly the
-- version that was seen. Everything is rolled back.

begin;
select no_plan();
-- The switch is pinned off here; 20260924055000 turns it on in production.
update crm_private.crm_agent_config set today_pulse = false where singleton;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

-- ---------------------------------------------------------------------------
-- Pure ordering rules
-- ---------------------------------------------------------------------------

select ok(crm_private.pulse_rank('reschedule_requested') < crm_private.pulse_rank('reply')
      and crm_private.pulse_rank('reply') < crm_private.pulse_rank('new_enquiry')
      and crm_private.pulse_rank('new_enquiry') < crm_private.pulse_rank('client_cold')
      and crm_private.pulse_rank('client_cold') < crm_private.pulse_rank('integration_failure'),
  'client-visible delays rank above leads, leads above silence, the system talking about itself last');
select is(crm_private.pulse_section('unmatched_inbound'), 'inbox', 'unknown senders are an Inbox section');
select is(crm_private.pulse_section('client_cold'), 'waiting_on_clients', 'cold clients wait on the client');
select is(crm_private.pulse_section('reply'), 'waiting_for_you', 'a reply owed waits on the operator');

-- ---------------------------------------------------------------------------
-- Fixtures: one manager with a linked Telegram chat, synthetic records.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email) values
  ('d4111111-1111-4111-8111-111111111111', 'pulse-manager@example.test');
insert into public.profiles (id, email, role, is_active) values
  ('d4111111-1111-4111-8111-111111111111', 'pulse-manager@example.test', 'booking_manager', true);
insert into public.artist_memberships (
  profile_id, artist_id, access_level, can_manage_sessions, can_manage_integrations, is_active
) values ('d4111111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111',
  'manager', true, false, true);
insert into crm_private.telegram_destinations (
  destination_kind, profile_id, chat_id, chat_type, safe_label, is_active
) values ('profile', 'd4111111-1111-4111-8111-111111111111', '424242424', 'private', 'Pulse manager', true);
insert into public.notification_preferences (profile_id, channel, is_enabled)
  values ('d4111111-1111-4111-8111-111111111111', 'telegram', true);

insert into public.clients (id, workspace_id, full_name, email) values
  ('d4200000-0000-4000-8000-000000000001',
   (select workspace_id from public.artists where id = 'a1111111-1111-4111-8111-111111111111'),
   'Pulse Lead', 'pulse-lead@example.test'),
  ('d4200000-0000-4000-8000-000000000002',
   (select workspace_id from public.artists where id = 'a1111111-1111-4111-8111-111111111111'),
   'Pulse Talker', 'pulse-talker@example.test');

-- An untouched new enquiry.
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at, created_at
) values (
  'd4300000-0000-4000-8000-000000000001', 'd4200000-0000-4000-8000-000000000001',
  'a1111111-1111-4111-8111-111111111111', 'ENQ-2099-9801', 'd4310000-0000-4000-8000-000000000001',
  repeat('d', 64), 'new', 'complete', 'Pulse Lead', 'pulse-lead@example.test', '2026-08-05', now(),
  now() - interval '3 hours'
);

-- A linked conversation where the client spoke last.
insert into public.communication_conversations (
  id, artist_id, channel, client_id, link_state, integration_key, external_contact_id
) values ('d4400000-0000-4000-8000-000000000001', 'a1111111-1111-4111-8111-111111111111',
  'whatsapp', 'd4200000-0000-4000-8000-000000000002', 'linked', 'vladimir-production', '447700900881');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values ('d4410000-0000-4000-8000-000000000001', 'd4400000-0000-4000-8000-000000000001',
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
  'Synthetic question', now() - interval '2 hours');

-- Two unknown senders waiting.
insert into public.communication_conversations (
  id, artist_id, channel, link_state, integration_key, external_contact_id
) values
  ('d4400000-0000-4000-8000-000000000002', 'a1111111-1111-4111-8111-111111111111',
   'whatsapp', 'unmatched', 'vladimir-production', '447700900882'),
  ('d4400000-0000-4000-8000-000000000003', 'a1111111-1111-4111-8111-111111111111',
   'whatsapp', 'unmatched', 'vladimir-production', '447700900883');
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body, provider_timestamp
) values
  ('d4410000-0000-4000-8000-000000000002', 'd4400000-0000-4000-8000-000000000002',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received', 'Hi', now() - interval '1 hour'),
  ('d4410000-0000-4000-8000-000000000003', 'd4400000-0000-4000-8000-000000000003',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received', 'Hello', now() - interval '1 hour');

-- A proposed appointment nobody confirmed.
insert into public.sessions (id, artist_id, client_id, appointment_type, status, start_at, end_at, duration_hours)
values ('d4500000-0000-4000-8000-000000000001', 'a1111111-1111-4111-8111-111111111111',
  'd4200000-0000-4000-8000-000000000002', 'video_consultation', 'proposed',
  date_trunc('hour', now()) + interval '3 days', date_trunc('hour', now()) + interval '3 days 30 minutes', 0.5);

create temp table pulse_keys on commit drop as
select i ->> 'key' as key, i ->> 'kind' as kind, i ->> 'reason' as reason, o
from jsonb_array_elements(crm_private.pulse_items('a1111111-1111-4111-8111-111111111111', true, true)) with ordinality e(i, o);

select ok(exists (select 1 from pulse_keys where key = 'enquiry-d4300000-0000-4000-8000-000000000001'
                                            and reason = 'new_enquiry_untouched'),
  'an untouched new enquiry is on Today with its rule reason');
select ok(exists (select 1 from pulse_keys where key = 'reply-d4400000-0000-4000-8000-000000000001'
                                            and reason = 'client_message_unanswered'),
  'a linked conversation where the client spoke last is on Today');
select is((select count(*)::int from pulse_keys where kind = 'unmatched_inbound'), 1,
  'unknown senders are one grouped row, not one row each');
select is((select count(*)::int from pulse_keys where kind = 'reply' and key like 'reply-d44%'), 1,
  'an unknown sender is never presented as a known client waiting for a reply');
select ok(exists (select 1 from pulse_keys where key = 'unconfirmed-d4500000-0000-4000-8000-000000000001'),
  'a proposed appointment nobody confirmed is on Today');
select is((select count(*)::int from pulse_keys where reason is null), 0,
  'every item says why it is there');
select ok((select o from pulse_keys where key = 'reply-d4400000-0000-4000-8000-000000000001')
        < (select o from pulse_keys where key = 'enquiry-d4300000-0000-4000-8000-000000000001'),
  'a client waiting for a reply ranks above a new lead');

-- ---------------------------------------------------------------------------
-- The CRM surface
-- ---------------------------------------------------------------------------

create function pg_temp.pulse_claims(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p, 'role', 'authenticated')::text, true)::void;
$$;
grant execute on function pg_temp.pulse_claims(uuid) to authenticated;

set local role authenticated;
select pg_temp.pulse_claims('d4111111-1111-4111-8111-111111111111');

select is((public.get_today_pulse('a1111111-1111-4111-8111-111111111111') ->> 'enabled')::boolean, false,
  'CRM Today keeps the browser list until the pulse is switched on');
reset role;
update crm_private.crm_agent_config set today_pulse = true where singleton;
set local role authenticated;
select pg_temp.pulse_claims('d4111111-1111-4111-8111-111111111111');
select is((public.get_today_pulse('a1111111-1111-4111-8111-111111111111') ->> 'enabled')::boolean, true,
  'with the switch on, CRM Today renders the pulse');
select ok(jsonb_array_length(public.get_today_pulse('a1111111-1111-4111-8111-111111111111') -> 'items') >= 4,
  'the manager sees the artist pulse');
select is(public.get_today_pulse('a1111111-1111-4111-8111-111111111111') #>> '{artists,0,sources,gmail_snapshot}',
  'unavailable', 'a source that could not be read is reported, not shown as zero');

create temp table crm_keys on commit drop as
select i ->> 'key' as key, o
from jsonb_array_elements(public.get_today_pulse('a1111111-1111-4111-8111-111111111111') -> 'items') with ordinality e(i, o)
where i ->> 'kind' not in ('payment_to_confirm', 'integration_failure');

-- Acknowledging the exact version hides it.
select lives_ok(
  $$select public.acknowledge_attention_item('a1111111-1111-4111-8111-111111111111', 'new_enquiry',
      'd4300000-0000-4000-8000-000000000001',
      (select created_at from public.enquiries where id = 'd4300000-0000-4000-8000-000000000001'))$$,
  'the manager acknowledges the new enquiry');
select ok(not exists (
    select 1 from jsonb_array_elements(public.get_today_pulse('a1111111-1111-4111-8111-111111111111') -> 'items') i
    where i ->> 'key' = 'enquiry-d4300000-0000-4000-8000-000000000001'),
  'an acknowledged item leaves the pulse');

reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
delete from public.attention_acknowledgements
where entity_id = 'd4300000-0000-4000-8000-000000000001';

-- ---------------------------------------------------------------------------
-- Telegram: the same items, fewer fields, no money.
-- ---------------------------------------------------------------------------

select results_eq(
  $$ select i ->> 'key' from jsonb_array_elements(public.service_telegram_today_pulse('424242424', 20) -> 'items')
       with ordinality e(i, o)
     where i ->> 'key' in (select key from crm_keys) order by o $$,
  $$ select key from crm_keys order by o limit 20 $$,
  'Telegram /today returns the same items in the same order as CRM Today'
);
select ok(not exists (
    select 1 from jsonb_array_elements(public.service_telegram_today_pulse('424242424', 20) -> 'items') i
    where i ?| array['client_id', 'artist_id', 'ai_suggestion', 'acknowledgement', 'href']),
  'Telegram items carry no identifier, AI suggestion or action handle');
select ok(not exists (
    select 1 from jsonb_array_elements(public.service_telegram_today_pulse('424242424', 20) -> 'items') i
    where i ->> 'kind' in ('payment_to_confirm', 'integration_failure')),
  'Telegram never shows money or integration internals');
select is(public.service_telegram_today_pulse('999000999', 10) ->> 'status', 'empty',
  'an unlinked chat sees nothing');
select throws_ok($$select public.service_telegram_today_pulse('not-a-chat', 10)$$, '22023', null,
  'a malformed chat id is rejected');

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.pulse_claims('d4111111-1111-4111-8111-111111111111');
select throws_ok($$select public.service_telegram_today_pulse('424242424', 10)$$, '42501', null,
  'only the backend reads a Telegram pulse');
reset role;

select ok(not has_function_privilege('anon', 'public.get_today_pulse(uuid)', 'execute'),
  'anonymous callers cannot read the pulse');
select ok(not has_function_privilege('authenticated', 'crm_private.pulse_items(uuid, boolean, boolean, timestamptz)', 'execute'),
  'the pulse engine itself is private');

-- Historical operator cancels stay in the ledger but are not failures needing action.
insert into public.integration_outbox
  (kind, dedupe_key, status, artist_id, last_error_code)
values
  ('reconciliation', 'test:today_manually_cancelled_20261103', 'dead',
   'a1111111-1111-4111-8111-111111111111', 'operator_cancelled'),
  ('reconciliation', 'test:today_direct_gmail_20261103', 'dead',
   'a1111111-1111-4111-8111-111111111111', 'cancelled_by_artist_for_direct_gmail_send'),
  ('reconciliation', 'test:today_actual_failure_20261103', 'dead',
   'a1111111-1111-4111-8111-111111111111', 'provider_unavailable');

select is((
  select (i ->> 'detail')::int from jsonb_array_elements(
    crm_private.pulse_items('a1111111-1111-4111-8111-111111111111', false, true)
  ) i where i ->> 'kind' = 'integration_failure'
), 1, 'Today counts the real provider failure but not the two cancelled jobs');
select is((
  select i ->> 'href' from jsonb_array_elements(
    crm_private.pulse_items('a1111111-1111-4111-8111-111111111111', false, true)
  ) i where i ->> 'kind' = 'integration_failure'
), '/integrations', 'the actionable delivery warning opens the integrations diagnostic screen');

-- Batched Today must match the original scalar reply calculation, including
-- complete item data/order, for every finance/integration combination.
-- Build the reference only in this test transaction from the unchanged
-- remainder of the current pulse and the original scalar helper.
do $reference$
declare
  d text := pg_get_functiondef('crm_private.pulse_items(uuid,boolean,boolean,timestamptz)'::regprocedure);
  start_at integer := strpos(d, '  conv_scope as materialized (');
  end_at integer := strpos(d, '  -- Email grouped the way the Inbox groups it:');
begin
  if start_at = 0 or end_at <= start_at then
    raise exception 'Cannot construct scalar Today reference';
  end if;
  d := overlay(d placing $scalar$  conv as (
    select c.*, crm_private.conversation_awaiting_reply_since(c.id) as awaiting_since
    from public.communication_conversations c
    where c.artist_id = p_artist_id and c.state = 'open'
  ),
$scalar$ from start_at for end_at-start_at);
  d := replace(d, 'FUNCTION crm_private.pulse_items(', 'FUNCTION pg_temp.today_pulse_scalar_reference(');
  if strpos(d, 'FUNCTION pg_temp.today_pulse_scalar_reference(') = 0 then
    raise exception 'Cannot rename scalar Today reference';
  end if;
  execute replace(d, 'SECURITY DEFINER', 'SECURITY INVOKER');
end;
$reference$;

select is(crm_private.pulse_items(a.id,f.val,i.val,now()),
          pg_temp.today_pulse_scalar_reference(a.id,f.val,i.val,now()),
          'batch matches full scalar pulse for artist and capability combination')
from public.artists a
cross join (values (false),(true)) f(val)
cross join (values (false),(true)) i(val)
where a.is_active;

-- A studio reply followed by an explicit closing message is not a new
-- obligation. The newer actionable question must re-open the obligation.
insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body,
  provider_timestamp, created_at
) values
  ('d4410000-0000-4000-8000-000000000004', 'd4400000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'outbound', 'provider_app', 'sent',
   'Synthetic answer', now()-interval '1 hour', now()-interval '1 hour'),
  ('d4410000-0000-4000-8000-000000000005', 'd4400000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'Thanks!', now()-interval '30 minutes', now()-interval '30 minutes');

select ok(not exists (
  select 1 from jsonb_array_elements(crm_private.pulse_items(
    'a1111111-1111-4111-8111-111111111111',true,true,now())) e
  where e->>'key'='reply-d4400000-0000-4000-8000-000000000001'
), 'explicit closing message does not reopen a reply obligation');

select is(crm_private.pulse_items('a1111111-1111-4111-8111-111111111111',true,true,now()),
          pg_temp.today_pulse_scalar_reference('a1111111-1111-4111-8111-111111111111',true,true,now()),
          'batch matches the scalar pulse after explicit closing');

insert into public.communication_messages (
  id, conversation_id, artist_id, channel, direction, origin, status, body,
  provider_timestamp, created_at
) values
  ('d4410000-0000-4000-8000-000000000006', 'd4400000-0000-4000-8000-000000000001',
   'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'inbound', 'contact', 'received',
   'Can we change the date?', now()-interval '15 minutes', now()-interval '15 minutes');

select ok(exists (
  select 1 from jsonb_array_elements(crm_private.pulse_items(
    'a1111111-1111-4111-8111-111111111111',true,true,now())) e
  where e->>'key'='reply-d4400000-0000-4000-8000-000000000001'
), 'new actionable inbound reopens the obligation');

select is(crm_private.pulse_items('a1111111-1111-4111-8111-111111111111',true,true,now()),
          pg_temp.today_pulse_scalar_reference('a1111111-1111-4111-8111-111111111111',true,true,now()),
          'batch matches the scalar pulse after a new question');

select ok(not has_function_privilege('anon','crm_private.pulse_items(uuid,boolean,boolean,timestamptz)','execute')
      and not has_function_privilege('authenticated','crm_private.pulse_items(uuid,boolean,boolean,timestamptz)','execute')
      and not has_function_privilege('service_role','crm_private.pulse_items(uuid,boolean,boolean,timestamptz)','execute'),
  'the existing internal pulse remains private to its owner');


-- Candidate only: never install these helpers in the production schema.
-- Compare full item arrays against the unchanged scalar path on CI fixtures.
do $candidate$
declare
  structural text := pg_get_functiondef('crm_private.pulse_conflicts(uuid,uuid)'::regprocedure);
  batch text := pg_get_functiondef('crm_private.pulse_attention_batch(uuid,timestamptz)'::regprocedure);
  items text := pg_get_functiondef('crm_private.pulse_items(uuid,boolean,boolean,timestamptz)'::regprocedure);
  scalar_tail constant text := $tail$    union all

    select unnest(crm_private.pulse_fact_conflicts(p_artist_id, p_client_id))
$tail$;
  old_call constant text := $old$to_jsonb(crm_private.pulse_conflicts(p_artist_id,c.client_id))$old$;
  new_call constant text := $new$to_jsonb(array(
    select x.code from unnest(pg_temp.structural_conflicts_candidate(p_artist_id,c.client_id)
      || coalesce(fc.codes,'{}'::text[])) as x(code) order by x.code
  ))$new$;
  candidate_ctes constant text := $ctes$), fact_latest as materialized (
  select st.client_id,st.source_watermark,e.placement form_placement,e.approximate_size form_size,
         st.brief->>'placement' brief_placement,st.brief->>'size' brief_size,e.status,
         exists(select 1 from public.enquiries q where q.artist_id=p_artist_id
           and q.client_id=st.client_id and q.archived_at is null
           and q.created_at=e.created_at and q.id<>e.id) as tied
  from active ac join public.client_ai_state st on st.artist_id=p_artist_id and st.client_id=ac.client_id
  join lateral (select q.id,q.created_at,q.status,q.placement,q.approximate_size
    from public.enquiries q where q.artist_id=p_artist_id and q.client_id=ac.client_id
      and q.archived_at is null order by q.created_at desc limit 1) e on true
), fact_parsed as materialized (
  select client_id,source_watermark,crm_private.fact_placement_terms(form_placement) fp,
    crm_private.fact_placement_terms(brief_placement) bp,crm_private.fact_size_cm(form_size) fs,
    crm_private.fact_size_cm(brief_size) bs
  from fact_latest where not tied and status not in ('declined','closed')
), fact_candidates as materialized (
  select client_id,source_watermark,'fact_conflict_placement'::text code from fact_parsed
    where crm_private.fact_placement_is_conflict(fp,bp)
  union all
  select client_id,source_watermark,'fact_conflict_size'::text code from fact_parsed
    where fs is not null and bs is not null and greatest(fs,bs)>1.5*least(fs,bs)
), fact_watermarks as materialized (
  select d.client_id,crm_private.client_ai_watermark(p_artist_id,d.client_id) current_watermark
  from (select distinct client_id from fact_candidates) d
), fact_codes as materialized (
  select c.client_id,array_agg(c.code order by c.code) codes from fact_candidates c
    join fact_watermarks w using(client_id) where coalesce(c.source_watermark=w.current_watermark,true)
    group by c.client_id
  union all
  -- Existing scalar selection is intentionally retained when latest timestamps tie.
  select d.client_id,crm_private.pulse_fact_conflicts(p_artist_id,d.client_id)
    from fact_latest d where d.tied
), items as materialized ($ctes$;
begin
  if strpos(structural,scalar_tail)=0 or strpos(batch,old_call)=0
    or strpos(batch,'), items as materialized (')=0
    or strpos(batch,'left join confirmed cf using(client_id)')=0
    or strpos(items,'crm_private.pulse_attention_batch(')=0 then
    raise exception 'Reviewed Today candidate anchors changed; re-review required';
  end if;
  structural := replace(structural,scalar_tail,'');
  structural := replace(structural,'FUNCTION crm_private.pulse_conflicts(','FUNCTION pg_temp.structural_conflicts_candidate(');
  execute replace(structural,'SECURITY DEFINER','SECURITY INVOKER');
  batch := replace(batch,'FUNCTION crm_private.pulse_attention_batch(','FUNCTION pg_temp.attention_batch_candidate(');
  batch := replace(batch,'), items as materialized (',candidate_ctes);
  batch := replace(batch,old_call,new_call);
  batch := replace(batch,'left join confirmed cf using(client_id)',
    'left join confirmed cf using(client_id) left join fact_codes fc using(client_id)');
  execute replace(batch,'SECURITY DEFINER','SECURITY INVOKER');
  items := replace(items,'FUNCTION crm_private.pulse_items(','FUNCTION pg_temp.pulse_items_candidate(');
  items := replace(items,'crm_private.pulse_attention_batch(','pg_temp.attention_batch_candidate(');
  execute replace(items,'SECURITY DEFINER','SECURITY INVOKER');
end;
$candidate$;

-- Only test fixtures are mutated; the enclosing transaction rolls back.
update public.enquiries set placement='upper arm', approximate_size='10 cm'
where id='d4300000-0000-4000-8000-000000000001';
insert into public.client_ai_state(artist_id,workspace_id,client_id,summary,brief,source_watermark,provider,model)
select a.id,a.workspace_id,'d4200000-0000-4000-8000-000000000001','Synthetic conflict',
  '{"project_summary":null,"stage":"new_enquiry","placement":"lower leg","style":null,"colour":null,"size":"25 cm","cover_up_context":null,"constraints":[],"decisions_made":[],"open_questions":[],"promises_to_client":[],"waiting_on":"artist","last_interaction":null,"discussed":{"session_estimate":{"value":null,"status":"not_discussed"},"price":{"value":null,"status":"not_discussed"},"deposit":{"value":null,"status":"not_discussed"},"candidate_dates":{"value":null,"status":"not_discussed"},"confirmed_dates":{"value":null,"status":"not_discussed"}}}'::jsonb,
  crm_private.client_ai_watermark(a.id,'d4200000-0000-4000-8000-000000000001'),'workers_ai','synthetic-test'
from public.artists a where a.id='a1111111-1111-4111-8111-111111111111';

select is(crm_private.pulse_fact_conflicts('a1111111-1111-4111-8111-111111111111','d4200000-0000-4000-8000-000000000001'),
  array['fact_conflict_placement','fact_conflict_size']::text[], 'fixture exercises both current fact conflicts');
select is((select a->'conflicts' from pg_temp.attention_batch_candidate('a1111111-1111-4111-8111-111111111111',now())
  where client_id='d4200000-0000-4000-8000-000000000001'),
  to_jsonb(crm_private.pulse_conflicts('a1111111-1111-4111-8111-111111111111','d4200000-0000-4000-8000-000000000001')),
  'candidate preserves ordered conflict codes');
select is(pg_temp.pulse_items_candidate(a.id,f.val,i.val,now()),crm_private.pulse_items(a.id,f.val,i.val,now()),
  'candidate matches complete Today with current facts and artist/capability combination')
from public.artists a cross join (values (false),(true)) f(val)
cross join (values (false),(true)) i(val) where a.is_active;

update public.client_ai_state set source_watermark=repeat('0',64)
where artist_id='a1111111-1111-4111-8111-111111111111' and client_id='d4200000-0000-4000-8000-000000000001';
select is(crm_private.pulse_fact_conflicts('a1111111-1111-4111-8111-111111111111','d4200000-0000-4000-8000-000000000001'),
  '{}'::text[], 'stale AI brief suppresses fact conflicts');
select is(pg_temp.pulse_items_candidate(a.id,f.val,i.val,now()),crm_private.pulse_items(a.id,f.val,i.val,now()),
  'candidate matches complete Today with stale facts and artist/capability combination')
from public.artists a cross join (values (false),(true)) f(val)
cross join (values (false),(true)) i(val) where a.is_active;

select ok(not has_function_privilege('authenticated','crm_private.pulse_attention_batch(uuid,timestamptz)','execute')
  and not has_function_privilege('anon','crm_private.pulse_attention_batch(uuid,timestamptz)','execute')
  and not has_function_privilege('service_role','crm_private.pulse_attention_batch(uuid,timestamptz)','execute'),
  'production attention batch remains private');

select * from finish(true);
rollback;
