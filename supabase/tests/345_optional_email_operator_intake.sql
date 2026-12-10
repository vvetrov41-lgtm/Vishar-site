-- 345_optional_email_operator_intake.sql
--
-- #1587:
--   * Public intake (create_enquiry_intake) requires valid email (including v2 WhatsApp).
--   * Authenticated manual intake (create_manual_enquiry, gpt_create_manual_enquiry)
--     works with phone-only or Instagram-only without email and without prompting
--     for or fabricating privacy consent.
--   * Authenticated communication promotion (create_enquiry_from_communication,
--     gpt_create_enquiry_from_communication) with an already-linked synthetic
--     WhatsApp or Instagram client works without email, reuses the linked client,
--     preserves existing consent state (none created/inferred/modified), and
--     replays idempotently even if email is added later.

begin;
select no_plan();

-- ---------------------------------------------------------------------------
-- Security / grant boundaries
-- ---------------------------------------------------------------------------

select ok(
  not has_function_privilege(
    'authenticated',
    'crm_private.create_manual_enquiry_core(uuid,uuid,jsonb,jsonb,boolean,uuid,public.communication_channel,text,text,uuid)',
    'EXECUTE'
  ),
  'authenticated callers cannot call crm_private.create_manual_enquiry_core directly'
);
select ok(
  to_regprocedure(
    'crm_private.create_manual_enquiry_core(uuid,uuid,jsonb,jsonb,boolean,uuid,public.communication_channel,text,text)'
  ) is null,
  'obsolete 9-argument create_manual_enquiry_core signature is absent'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.create_manual_enquiry(uuid,uuid,jsonb,jsonb,boolean)',
    'EXECUTE'
  ),
  'anon cannot call create_manual_enquiry'
);
select ok(
  not has_function_privilege(
    'anon',
    'public.create_enquiry_from_communication(uuid,uuid,jsonb,jsonb,boolean)',
    'EXECUTE'
  ),
  'anon cannot call create_enquiry_from_communication'
);

-- ---------------------------------------------------------------------------
-- Fixtures (synthetic only)
-- ---------------------------------------------------------------------------

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, email) values
  ('e5111111-1111-4111-8111-111111111111', 'opt-email-manager@example.test'),
  ('e5122222-2222-4222-8222-222222222222', 'opt-email-other-artist@example.test');

insert into public.profiles (id, email, display_name, role, is_active) values
  ('e5111111-1111-4111-8111-111111111111', 'opt-email-manager@example.test',
   'Opt Email Manager', 'booking_manager', true),
  ('e5122222-2222-4222-8222-222222222222', 'opt-email-other-artist@example.test',
   'Other Artist Manager', 'booking_manager', true);

insert into public.artist_memberships (
  profile_id, artist_id, access_level,
  can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active
) values
  ('e5111111-1111-4111-8111-111111111111',
   'a1111111-1111-4111-8111-111111111111',
   'manager', false, false, true, false, true),
  ('e5122222-2222-4222-8222-222222222222',
   'a2222222-2222-4222-8222-222222222222',
   'manager', false, false, true, false, true);

insert into public.artist_integrations
  (artist_id, integration_type, provider, integration_key, configuration, is_enabled)
values
  ('a1111111-1111-4111-8111-111111111111', 'whatsapp', 'meta_cloud_api',
   'vladimir-production', '{}'::jsonb, true),
  ('a1111111-1111-4111-8111-111111111111', 'instagram', 'instagram_login',
   'vladimir-opt-email-ig', '{"instagram_user_id":"17841400000000999"}'::jsonb, true);

-- Two unrelated existing cards used only for the contradictory-contact regression.
insert into public.clients (id, full_name, email, phone) values
  ('e5271111-1111-4111-8111-111111111111', 'Synthetic Match By Email', 'opt-email-match@example.test', null),
  ('e5272222-2222-4222-8222-222222222222', 'Synthetic Match By Phone', null, '+447700950087');

-- Synthetic linked WhatsApp client (no email, no consent record)
insert into public.clients (id, full_name, email, phone) values
  ('e5211111-1111-4111-8111-111111111111', 'Synthetic Linked WA', null, '+447700950001'),
  ('e5222222-2222-4222-8222-222222222222', 'Synthetic Linked IG', null, null);

update public.clients
set instagram = '@synthetic_linked_ig'
where id = 'e5222222-2222-4222-8222-222222222222';

insert into public.client_artist_links (client_id, artist_id, source) values
  ('e5211111-1111-4111-8111-111111111111', 'a1111111-1111-4111-8111-111111111111', 'communication_linked'),
  ('e5222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111', 'communication_linked');

insert into public.client_privacy_acknowledgements (
  client_id, artist_id, privacy_notice_version, acknowledged_at, source
) values (
  'e5211111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  '2026-07-29',
  '2026-08-01 12:00:00+00',
  'client_card'
);

select set_config('vishar.test_wa_consent_ctid',
  (select ctid::text from public.client_privacy_acknowledgements
   where client_id = 'e5211111-1111-4111-8111-111111111111'),
  true);

select public.record_communication_inbound_message(
  'a1111111-1111-4111-8111-111111111111', 'whatsapp', 'vladimir-production',
  '447700950001', 'wamid.OPTEMAIL0001', '2026-12-09 10:00:00+00',
  'text', 'Synthetic WA message'
);

select public.record_communication_inbound_message(
  'a1111111-1111-4111-8111-111111111111', 'instagram', 'vladimir-opt-email-ig',
  '9990000000001', 'ig_mid_OPTEMAIL0001', '2026-12-09 10:05:00+00',
  'text', 'Synthetic IG message'
);

create temporary table t_convs as
select id, channel
from public.communication_conversations
where artist_id = 'a1111111-1111-4111-8111-111111111111'
  and external_contact_id in ('447700950001', '9990000000001');

update public.communication_conversations c
set client_id = case when c.channel = 'whatsapp'
  then 'e5211111-1111-4111-8111-111111111111'::uuid
  else 'e5222222-2222-4222-8222-222222222222'::uuid end,
  link_state = 'linked'::public.communication_link_state
where c.id in (select id from t_convs);

grant select on t_convs to authenticated;

-- ---------------------------------------------------------------------------
-- 1. Public v2 WhatsApp without email is rejected
-- ---------------------------------------------------------------------------

select throws_ok(
  $$select public.create_enquiry_intake(
    'e5300000-0000-4000-8000-000000000001',
    jsonb_build_object('full_name', 'Public WA No Email', 'phone', '+447700950099', 'preferred_contact', 'WhatsApp'),
    jsonb_build_object(
      'project_type', 'Realism', 'placement', 'Forearm', 'approximate_size', '15 cm',
      'cover_up', 'No', 'idea', 'Synthetic public WA', 'privacy_acknowledged', 'true',
      'privacy_notice_version', '2026-09-09'
    ),
    jsonb_build_array(jsonb_build_object(
      'mime_type', 'image/jpeg', 'safe_extension', 'jpg', 'byte_size', 1024,
      'checksum', repeat('c', 64), 'original_filename', 'ref.jpg', 'intake_role', 'design_reference'
    ))
  )$$,
  '22023', null,
  'public intake rejects v2 WhatsApp submission without email'
);

-- Historical pre-rollout v2 WhatsApp receipt without email replays unchanged
insert into public.enquiries (
  client_id, idempotency_key, intake_fingerprint, status, intake_state,
  submitted_full_name, submitted_email, submitted_phone, submitted_preferred_contact,
  project_type, placement, approximate_size, cover_up, idea,
  source, privacy_notice_version, privacy_acknowledged_at, artist_id
) values (
  'e5211111-1111-4111-8111-111111111111',
  'e5300000-0000-4000-8000-000000000002',
  encode(
    extensions.digest(
      convert_to(
        jsonb_build_object(
          'client', jsonb_build_object('full_name', 'Historical WA', 'phone', '+447700950001', 'preferred_contact', 'WhatsApp'),
          'enquiry', jsonb_build_object('project_type', 'Realism', 'placement', 'Forearm', 'approximate_size', '15 cm', 'cover_up', 'No', 'idea', 'Historical public WA', 'privacy_acknowledged', 'true', 'privacy_notice_version', '2026-09-09'),
          'files', jsonb_build_array(jsonb_build_object('mime_type', 'image/jpeg', 'safe_extension', 'jpg', 'byte_size', 1024, 'checksum', repeat('d', 64), 'original_filename', 'ref.jpg', 'intake_role', 'design_reference'))
        )::text,
        'UTF8'
      ),
      'sha256'
    ),
    'hex'
  ),
  'new', 'complete',
  'Historical WA', null, '+447700950001', 'WhatsApp',
  'Realism', 'Forearm', '15 cm', 'No', 'Historical public WA',
  '/booking/', '2026-09-09', now(), 'a1111111-1111-4111-8111-111111111111'
);

select is(
  (select (public.create_enquiry_intake(
    'e5300000-0000-4000-8000-000000000002',
    jsonb_build_object('full_name', 'Historical WA', 'phone', '+447700950001', 'preferred_contact', 'WhatsApp'),
    jsonb_build_object(
      'project_type', 'Realism', 'placement', 'Forearm', 'approximate_size', '15 cm',
      'cover_up', 'No', 'idea', 'Historical public WA', 'privacy_acknowledged', 'true',
      'privacy_notice_version', '2026-09-09'
    ),
    jsonb_build_array(jsonb_build_object(
      'mime_type', 'image/jpeg', 'safe_extension', 'jpg', 'byte_size', 1024,
      'checksum', repeat('d', 64), 'original_filename', 'ref.jpg', 'intake_role', 'design_reference'
    ))
  ) ->> 'replayed')::boolean),
  true,
  'historical pre-rollout v2 WhatsApp no-email receipt replays unchanged'
);

-- ---------------------------------------------------------------------------
-- 2. Authenticated manual intake: phone-only and Instagram-only without email or consent
-- ---------------------------------------------------------------------------

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"e5111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select throws_ok(
  $$select public.create_manual_enquiry(
    'e5311111-1111-4111-8111-111111111187',
    'a1111111-1111-4111-8111-111111111111',
    '{"full_name":"Synthetic Crossed Manual Contacts","email":"opt-email-match@example.test","phone":"+447700950087"}'::jsonb,
    '{}'::jsonb,
    false
  )$$,
  '23514',
  'the enquiry email and phone match different clients',
  'new operator intake rejects identifiers of two different clients'
);

create temporary table t_manual_ig as
select public.create_manual_enquiry(
  'e5311111-1111-4111-8111-111111111111',
  'a1111111-1111-4111-8111-111111111111',
  '{"full_name":"Synthetic IG Manual","instagram":"@synthetic_ig_manual","preferred_contact":"Instagram"}'::jsonb,
  '{"project_type":"Realism","idea":"IG manual without email"}'::jsonb,
  false
) as r;

select is((select r ->> 'intake_state' from t_manual_ig), 'complete',
          'manual intake succeeds with Instagram only and no email');

select throws_ok(
  $$select public.create_manual_enquiry(
    'e5311111-1111-4111-8111-111111111112',
    'a1111111-1111-4111-8111-111111111111',
    '{"full_name":"No Contact"}'::jsonb,
    '{}'::jsonb,
    false
  )$$,
  '22023', null,
  'manual intake without any usable contact route is rejected'
);

select throws_ok(
  $$select public.create_manual_enquiry(
    'e5311111-1111-4111-8111-111111111113',
    'a1111111-1111-4111-8111-111111111111',
    '{"full_name":"Bad Email","email":"not-an-email","instagram":"@ok"}'::jsonb,
    '{}'::jsonb,
    false
  )$$,
  '22023', null,
  'manual intake with malformed supplied email is rejected rather than treated as absent'
);

select throws_ok(
  $$select public.create_manual_enquiry(
    'e5311111-1111-4111-8111-111111111114',
    'a1111111-1111-4111-8111-111111111111',
    '{"full_name":"Bad IG","instagram":"@@bad handle"}'::jsonb,
    '{}'::jsonb,
    false
  )$$,
  '22023', null,
  'manual intake rejects malformed Instagram aliases'
);

-- ---------------------------------------------------------------------------
-- 3. Linked WhatsApp and Instagram conversations without email
-- ---------------------------------------------------------------------------

create temporary table t_comm_wa as
select public.create_enquiry_from_communication(
  (select id from t_convs where channel = 'whatsapp'),
  'e5322222-2222-4222-8222-222222222221',
  '{"full_name":"Synthetic Linked WA"}'::jsonb,
  '{"project_type":"Black and grey","idea":"WA linked without email"}'::jsonb,
  false
) as r;

create temporary table t_comm_ig as
select public.create_enquiry_from_communication(
  (select id from t_convs where channel = 'instagram'),
  'e5322222-2222-4222-8222-222222222222',
  '{"full_name":"Synthetic Linked IG","preferred_contact":"Email"}'::jsonb,
  '{"project_type":"Portrait","idea":"IG linked without email or submitted contact"}'::jsonb,
  false
) as r;

select is(
  (select (r ->> 'client_id')::uuid from t_comm_wa),
  'e5211111-1111-4111-8111-111111111111'::uuid,
  'linked WhatsApp conversation reuses its linked client without email'
);
select is(
  (select (r ->> 'client_id')::uuid from t_comm_ig),
  'e5222222-2222-4222-8222-222222222222'::uuid,
  'linked Instagram conversation reuses its linked client without email'
);

-- Later email addition on client does not break idempotent replay of the no-email intake
select public.update_client_details(
  'e5222222-2222-4222-8222-222222222222'::uuid,
  '{"email":"later-added@example.test"}'::jsonb
);

select set_config('vishar.test_ig_conv_ctid',
  (select ctid::text from public.communication_conversations
   where id = (select id from t_convs where channel = 'instagram')),
  true);
select set_config('vishar.test_ig_enq_ctid',
  (select ctid::text from public.enquiries
   where id = (select (r ->> 'enquiry_id')::uuid from t_comm_ig)),
  true);
select set_config('vishar.test_ig_activity_count',
  (select count(*)::text from public.activity_log
   where enquiry_id = (select (r ->> 'enquiry_id')::uuid from t_comm_ig)),
  true);

select is(
  (select (public.create_enquiry_from_communication(
    (select id from t_convs where channel = 'instagram'),
    'e5322222-2222-4222-8222-222222222222',
    '{"full_name":"Synthetic Linked IG","preferred_contact":"Email"}'::jsonb,
    '{"project_type":"Portrait","idea":"IG linked without email or submitted contact"}'::jsonb,
    false
  ) ->> 'replayed')::boolean),
  true,
  'replaying unchanged no-email communication intake after later email update succeeds idempotently'
);

select is(
  (select ctid::text from public.communication_conversations
   where id = (select id from t_convs where channel = 'instagram')),
  current_setting('vishar.test_ig_conv_ctid'),
  'ordinary replay does not rewrite communication_conversations tuple (ctid unchanged)'
);
select is(
  (select ctid::text from public.enquiries
   where id = (select (r ->> 'enquiry_id')::uuid from t_comm_ig)),
  current_setting('vishar.test_ig_enq_ctid'),
  'ordinary replay does not rewrite enquiries tuple (ctid unchanged)'
);
select is(
  (select count(*)::text from public.activity_log
   where enquiry_id = (select (r ->> 'enquiry_id')::uuid from t_comm_ig)),
  current_setting('vishar.test_ig_activity_count'),
  'ordinary replay emits no duplicate activity_log rows'
);

-- Cross-operation / cross-conversation replay is rejected
select throws_ok(
  $$select public.create_manual_enquiry(
    'e5322222-2222-4222-8222-222222222222',
    'a1111111-1111-4111-8111-111111111111',
    '{"full_name":"Synthetic Linked IG","preferred_contact":"Email"}'::jsonb,
    '{"project_type":"Portrait","idea":"IG linked without email or submitted contact"}'::jsonb,
    false
  )$$,
  '22023', null,
  'cannot replay a communication enquiry key through create_manual_enquiry'
);

select throws_ok(
  format(
    $$select public.create_enquiry_from_communication(
      %L::uuid,
      'e5311111-1111-4111-8111-111111111111',
      '{"full_name":"Synthetic IG Manual","instagram":"@synthetic_ig_manual","preferred_contact":"Instagram"}'::jsonb,
      '{"project_type":"Realism","idea":"IG manual without email"}'::jsonb,
      false
    )$$,
    (select id from t_convs where channel = 'instagram')
  ),
  '22023', null,
  'cannot replay a manual enquiry key through create_enquiry_from_communication'
);

-- Replay must fail when a previously linked conversation no longer has a current authorized link
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
create temporary table t_original_ig_association as
select id, client_id, enquiry_id, link_state
from public.communication_conversations
where id = (select id from t_convs where channel = 'instagram');
update public.communication_conversations
set client_id = null,
    enquiry_id = null,
    link_state = 'unmatched'::public.communication_link_state
where id = (select id from t_convs where channel = 'instagram');

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"e5111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select throws_ok(
  format(
    $$select public.create_enquiry_from_communication(
      %L::uuid,
      'e5322222-2222-4222-8222-222222222222',
      '{"full_name":"Synthetic Linked IG","preferred_contact":"Email"}'::jsonb,
      '{"project_type":"Portrait","idea":"IG linked without email or submitted contact"}'::jsonb,
      false
    )$$,
    (select id from t_convs where channel = 'instagram')
  ),
  '22023', null,
  'replay is rejected when the conversation no longer has a current authorized link'
);

reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
update public.communication_conversations as c
set client_id = original.client_id,
    enquiry_id = original.enquiry_id,
    link_state = original.link_state
from t_original_ig_association as original
where c.id = original.id;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"e5111111-1111-4111-8111-111111111111","role":"authenticated"}', true);

select is(
  (select (public.create_enquiry_from_communication(
    (select id from t_convs where channel = 'instagram'),
    'e5322222-2222-4222-8222-222222222222',
    '{"full_name":"Synthetic Linked IG","preferred_contact":"Email"}'::jsonb,
    '{"project_type":"Portrait","idea":"IG linked without email or submitted contact"}'::jsonb,
    false
  ) ->> 'replayed')::boolean),
  true,
  'replay succeeds again once the authorized link is restored'
);

-- Cross-artist denial
select set_config('request.jwt.claims',
  '{"sub":"e5122222-2222-4222-8222-222222222222","role":"authenticated"}', true);

select throws_ok(
  format(
    $$select public.create_enquiry_from_communication(
      %L::uuid,
      'e5322222-2222-4222-8222-222222222229',
      '{"full_name":"Cross Artist"}'::jsonb,
      '{}'::jsonb,
      false
    )$$,
    (select id from t_convs where channel = 'instagram')
  ),
  '42501', null,
  'other artist manager cannot promote or replay another artist conversation'
);

-- Verify preexisting consent is preserved untouched and zero new consent rows are created
reset role;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

select is(
  (select count(*) from public.client_privacy_acknowledgements
   where client_id = 'e5211111-1111-4111-8111-111111111111'),
  1::bigint,
  'preexisting client_privacy_acknowledgements row count is preserved'
);
select ok(
  (select ctid::text = current_setting('vishar.test_wa_consent_ctid')
      and privacy_notice_version = '2026-07-29'
      and acknowledged_at = '2026-08-01 12:00:00+00'::timestamptz
      and source = 'client_card'
   from public.client_privacy_acknowledgements
   where client_id = 'e5211111-1111-4111-8111-111111111111'),
  'preexisting client_privacy_acknowledgements record is completely untouched'
);

select is(
  (select count(*) from public.client_privacy_acknowledgements
   where client_id in (
     'e5222222-2222-4222-8222-222222222222',
     (select (r ->> 'client_id')::uuid from t_manual_ig)
   )),
  0::bigint,
  'operator no-email intake creates no client_privacy_acknowledgements rows'
);

select is(
  (select count(*) from public.enquiries
   where id in (
     (select (r ->> 'enquiry_id')::uuid from t_manual_ig),
     (select (r ->> 'enquiry_id')::uuid from t_comm_wa),
     (select (r ->> 'enquiry_id')::uuid from t_comm_ig)
   )
   and privacy_notice_version is null
   and privacy_acknowledged_at is null),
  3::bigint,
  'operator no-email enquiries persist with null privacy_notice_version and privacy_acknowledged_at'
);

select ok(
  (select email = 'later-added@example.test'
   from public.clients where id = 'e5222222-2222-4222-8222-222222222222'),
  'replay after later email addition preserves the later email'
);

select is(
  (select count(*) from public.enquiries where idempotency_key = 'e5311111-1111-4111-8111-111111111187'),
  0::bigint,
  'contradictory operator request leaves no enquiry or replay receipt'
);

select is(
  (select count(*) from public.activity_log
   where client_id in ('e5271111-1111-4111-8111-111111111111', 'e5272222-2222-4222-8222-222222222222')
     and event_type in ('client.identifier_conflict', 'enquiry.manual_created')),
  0::bigint,
  'rejected operator conflict emits no successful mutation audit events'
);

select ok(
  (select count(*) = 2 from public.clients
   where (id = 'e5271111-1111-4111-8111-111111111111' and email = 'opt-email-match@example.test' and phone is null)
      or (id = 'e5272222-2222-4222-8222-222222222222' and email is null and phone = '+447700950087')),
  'both synthetic client cards remain unchanged'
);

select * from finish();
rollback;
