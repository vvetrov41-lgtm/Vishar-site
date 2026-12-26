-- 410_payment_evidence_snapshot.sql
--
-- FR-003 (#1429): the dormant single-statement deposit evidence reader. It adds
-- no access of its own: an active finance membership reads this project's rows,
-- everyone else gets the same empty no-access answer.

begin;
select no_plan();

select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, email) values
  ('84111111-1111-4111-8111-111111111111', 'evidence-finance@example.test'),
  ('84222222-2222-4222-8222-222222222222', 'evidence-no-finance@example.test'),
  ('84333333-3333-4333-8333-333333333333', 'evidence-owner@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('84111111-1111-4111-8111-111111111111', 'evidence-finance@example.test', 'Evidence Finance', 'booking_manager', true),
  ('84222222-2222-4222-8222-222222222222', 'evidence-no-finance@example.test', 'Evidence No Finance', 'booking_manager', true),
  ('84333333-3333-4333-8333-333333333333', 'evidence-owner@example.test', 'Evidence Owner', 'owner', true);
insert into public.artist_memberships (
  profile_id, artist_id, access_level,
  can_view_finance, can_manage_finance, can_manage_sessions, can_manage_integrations, is_active
) values
  ('84111111-1111-4111-8111-111111111111', 'a2222222-2222-4222-8222-222222222222', 'artist', true, false, true, false, true),
  ('84222222-2222-4222-8222-222222222222', 'a2222222-2222-4222-8222-222222222222', 'artist', false, false, true, false, true);
-- The owner's memberships are created by the schema itself; the reader has no
-- owner branch of its own.

insert into public.clients (id, full_name, email) values
  ('c4111111-1111-4111-8111-111111111111', 'Synthetic Evidence Payer', 'evidence-payer@example.test');
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint,
  status, intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'e4111111-1111-4111-8111-111111111111', 'c4111111-1111-4111-8111-111111111111',
  'a2222222-2222-4222-8222-222222222222', 'PENDING', '54000000-0000-4000-8000-000000000001', repeat('4', 64),
  'accepted', 'complete', 'Synthetic Evidence Payer', 'evidence-payer@example.test', '2026-07-29', now()
);
insert into public.projects (id, client_id, enquiry_id, artist_id, title, status, currency) values (
  'd4111111-1111-4111-8111-111111111111', 'c4111111-1111-4111-8111-111111111111',
  'e4111111-1111-4111-8111-111111111111', 'a2222222-2222-4222-8222-222222222222',
  'Synthetic Evidence Project', 'draft', 'GBP'
);
insert into public.payment_requests (
  id, idempotency_key, artist_id, client_id, project_id, purpose, amount, currency, provider,
  provider_account_key, expires_at, created_by
) values (
  'a8444444-4444-4444-8444-444444444444', '64000000-0000-4000-8000-000000000004',
  'a2222222-2222-4222-8222-222222222222', 'c4111111-1111-4111-8111-111111111111',
  'd4111111-1111-4111-8111-111111111111', 'additional_payment', 200.00, 'GBP', 'stripe',
  'kristina_staging', now() + interval '48 hours', '84333333-3333-4333-8333-333333333333'
);
insert into public.payment_transactions (
  id, idempotency_key, payment_request_id, artist_id, transaction_type, direction, amount, currency,
  status, occurred_at, recorded_by, recorded_by_kind, safe_note_code
) values
  ('74111111-1111-4111-8111-111111111111', '74000000-0000-4000-8000-000000000001',
   'a8444444-4444-4444-8444-444444444444', 'a2222222-2222-4222-8222-222222222222',
   'manual_payment', 'credit', 80.00, 'GBP', 'succeeded', now(),
   '84333333-3333-4333-8333-333333333333', 'human', 'cash_received'),
  ('74222222-2222-4222-8222-222222222222', '74000000-0000-4000-8000-000000000002',
   'a8444444-4444-4444-8444-444444444444', 'a2222222-2222-4222-8222-222222222222',
   'adjustment', 'credit', 10.00, 'GBP', 'succeeded', now(),
   '84333333-3333-4333-8333-333333333333', 'human', 'cash_received'),
  ('74333333-3333-4333-8333-333333333333', '74000000-0000-4000-8000-000000000003',
   'a8444444-4444-4444-8444-444444444444', 'a2222222-2222-4222-8222-222222222222',
   'adjustment', 'debit', 5.00, 'GBP', 'failed', now(),
   '84333333-3333-4333-8333-333333333333', 'human', 'cash_received');

insert into public.clients (id, full_name, email) values
  ('c4222222-2222-4222-8222-222222222222', 'Synthetic Other Payer', 'other-payer@example.test');
insert into public.enquiries (
  id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint,
  status, intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at
) values (
  'e4222222-2222-4222-8222-222222222222', 'c4222222-2222-4222-8222-222222222222',
  'a1111111-1111-4111-8111-111111111111', 'PENDING', '54000000-0000-4000-8000-000000000002', repeat('5', 64),
  'accepted', 'complete', 'Synthetic Other Payer', 'other-payer@example.test', '2026-07-29', now()
);
insert into public.projects (id, client_id, enquiry_id, artist_id, title, status, currency) values (
  'd4222222-2222-4222-8222-222222222222', 'c4222222-2222-4222-8222-222222222222',
  'e4222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111',
  'Synthetic Other Artist Project', 'draft', 'GBP'
);
insert into public.payment_requests (
  id, idempotency_key, artist_id, client_id, project_id, purpose, amount, currency, provider,
  provider_account_key, expires_at, created_by
) values (
  'a8555555-5555-4555-8555-555555555555', '64000000-0000-4000-8000-000000000005',
  'a1111111-1111-4111-8111-111111111111', 'c4222222-2222-4222-8222-222222222222',
  'd4222222-2222-4222-8222-222222222222', 'additional_payment', 90.00, 'GBP', 'stripe',
  'vladimir_staging', now() + interval '48 hours', '84333333-3333-4333-8333-333333333333'
);

-- Definition: the frontend pins these, so a change here must change the pin.
select is(
  (select format('%s|%s|%s|%s', md5(prosrc), prosecdef, provolatile, proconfig)
   from pg_proc where oid = 'public.payment_evidence_snapshot_v1(uuid)'::regprocedure),
  'f6782dc1e9e43337382dd05a751ddab9|f|s|{"search_path=pg_catalog, public"}',
  'the reader is the pinned stable security invoker definition'
);
select ok(not has_function_privilege('anon', 'public.payment_evidence_snapshot_v1(uuid)', 'EXECUTE'),
  'anon cannot run the reader');
select ok(not has_function_privilege('service_role', 'public.payment_evidence_snapshot_v1(uuid)', 'EXECUTE'),
  'service_role cannot run the reader');
select ok(has_function_privilege('authenticated', 'public.payment_evidence_snapshot_v1(uuid)', 'EXECUTE'),
  'authenticated can run the reader');

create temporary table seen (who text primary key, payload jsonb);
grant insert, select on seen to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"84111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
insert into seen values
  ('finance', public.payment_evidence_snapshot_v1('d4111111-1111-4111-8111-111111111111')),
  ('finance_unknown', public.payment_evidence_snapshot_v1('d9999999-9999-4999-8999-999999999999')),
  ('other_artist', public.payment_evidence_snapshot_v1('d4222222-2222-4222-8222-222222222222'));
select set_config('request.jwt.claims', '{"sub":"84333333-3333-4333-8333-333333333333","role":"authenticated"}', true);
insert into seen values
  ('owner', public.payment_evidence_snapshot_v1('d4222222-2222-4222-8222-222222222222'));
select set_config('request.jwt.claims', '{"sub":"84222222-2222-4222-8222-222222222222","role":"authenticated"}', true);
insert into seen values
  ('no_finance', public.payment_evidence_snapshot_v1('d4111111-1111-4111-8111-111111111111'));
reset role;

select is(
  (select format('%s|%s|%s|%s', payload->'access'->>'finance_view', payload->>'request_count',
                 payload->>'ledger_count', payload->>'contract') from seen where who = 'finance'),
  'true|1|3|r23-evidence-reader-v1',
  'an active finance viewer reads the request and every ledger row of the project'
);
select is(
  (select string_agg(format('%s:%s', row->>'transaction_type', row->>'status'), ',' order by row->>'id')
   from seen, jsonb_array_elements(payload->'ledger') row where who = 'finance'),
  'manual_payment:succeeded,adjustment:succeeded,adjustment:failed',
  'adjustments arrive raw with their status, so the consumer can apply the policy'
);
select is(
  (select jsonb_agg(payload - 'snapshot' - 'project_id' order by who) from seen where who = 'no_finance'),
  (select jsonb_agg(payload - 'snapshot' - 'project_id' order by who) from seen where who = 'finance_unknown'),
  'no finance right and no such project answer identically'
);
select is(
  (select format('%s|%s|%s|%s|%s', payload->'access'->>'finance_view', payload->'requests',
                 payload->'ledger', payload->>'request_count', payload->>'ledger_count')
   from seen where who = 'no_finance'),
  'false|[]|[]|0|0',
  'a member without finance view gets no rows'
);

select is(
  (select jsonb_agg(payload - 'snapshot' - 'project_id') from seen where who = 'other_artist'),
  (select jsonb_agg(payload - 'snapshot' - 'project_id') from seen where who = 'finance_unknown'),
  'another artist''s existing project answers like one that does not exist'
);
select is(
  (select format('%s|%s', payload->'access'->>'finance_view', payload->>'request_count') from seen where who = 'owner'),
  'true|1',
  'the owner reads through the membership the schema created'
);

update public.artist_memberships set is_active = false
where profile_id = '84111111-1111-4111-8111-111111111111';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"84111111-1111-4111-8111-111111111111","role":"authenticated"}', true);
insert into seen values
  ('inactive', public.payment_evidence_snapshot_v1('d4111111-1111-4111-8111-111111111111'));
reset role;
select is(
  (select format('%s|%s', payload->'access'->>'finance_view', payload->>'request_count') from seen where who = 'inactive'),
  'false|0',
  'an inactive membership reads nothing'
);

select * from finish();
rollback;
