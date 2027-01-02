-- 050_rls_roles.sql
--
-- Role behaviour end to end: owner, booking_manager, read_only, a deactivated
-- profile, the anonymous public, and the trusted Worker. Plus finance-column
-- isolation and the append-only activity log.
--
-- These tests use SET LOCAL ROLE so that table and column privileges are
-- exercised as well as row policies. Hiding a control in the CRM is never a
-- security boundary; the database refuses the operation.

begin;
select no_plan();

-- ---------------------------------------------------------------------------
-- Fixtures created by the privileged test/migration owner
-- ---------------------------------------------------------------------------

-- The claims let the stricter plain-PostgreSQL harness satisfy FORCE RLS.
-- These direct inserts are fixture setup and do not represent Worker table
-- access; the service_role section below exercises its controlled RPC surface.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

insert into auth.users (id, email) values
  ('11111111-1111-4111-8111-111111111111', 'owner@example.test'),
  ('22222222-2222-4222-8222-222222222222', 'manager@example.test'),
  ('33333333-3333-4333-8333-333333333333', 'readonly@example.test'),
  ('44444444-4444-4444-8444-444444444444', 'disabled@example.test'),
  ('55555555-5555-4555-8555-555555555555', 'nonstaff@example.test');

insert into public.profiles (id, email, display_name, role, is_active) values
  ('11111111-1111-4111-8111-111111111111', 'owner@example.test', 'Owner', 'owner', true),
  ('22222222-2222-4222-8222-222222222222', 'manager@example.test', 'Manager', 'booking_manager', true),
  ('33333333-3333-4333-8333-333333333333', 'readonly@example.test', 'Reader', 'read_only', true),
  ('44444444-4444-4444-8444-444444444444', 'disabled@example.test', 'Former', 'booking_manager', false);
-- 55555555 deliberately has an auth user but NO profile row.

-- Artist access is explicit. The owner trigger grants both artist scopes; these
-- fixtures model one shared operational manager and one read-only colleague for
-- Vladimir without introducing any production fallback assignment.
insert into public.artist_memberships (
  profile_id, artist_id, access_level,
  can_view_finance, can_manage_finance,
  can_manage_sessions, can_manage_integrations, is_active
) values
  ('22222222-2222-4222-8222-222222222222', 'a1111111-1111-4111-8111-111111111111',
   'manager', false, false, true, true, true),
  ('33333333-3333-4333-8333-333333333333', 'a1111111-1111-4111-8111-111111111111',
   'read_only', false, false, false, false, true),
  ('44444444-4444-4444-8444-444444444444', 'a1111111-1111-4111-8111-111111111111',
   'manager', false, false, true, true, true);

create function pg_temp.claims(p text) returns void language sql as $$
  select set_config('request.jwt.claims', p, true)::void;
$$;
grant execute on function pg_temp.claims(text)
  to anon, authenticated, service_role;

create temporary table t_enq as
select public.create_enquiry_intake(
  'aaaaaaaa-0000-4000-8000-000000000001',
  jsonb_build_object('full_name', 'RLS Client', 'email', 'rls@example.test'),
  jsonb_build_object(
    'idea', 'A raven',
    'privacy_acknowledged', true,
    'privacy_notice_version', '2026-07-29'
  ),
  jsonb_build_array(jsonb_build_object('mime_type', 'image/jpeg', 'safe_extension', 'jpg', 'byte_size', 1024))
) as r;

select public.mark_enquiry_file_uploaded(f.id) from public.enquiry_files f;
select public.finalize_enquiry_intake((select r ->> 'enquiry_id' from t_enq)::uuid);

-- These tests impersonate database roles with SET LOCAL ROLE, so the scratch
-- tables holding fixture ids need to be readable by those roles too.
grant select on t_enq to anon, authenticated, service_role;

-- A project with finance values, created as the owner.
select pg_temp.claims('{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}');
select public.transition_enquiry_status((select (r ->> 'enquiry_id')::uuid from t_enq), 'accepted');

create temporary table proj as
select (public.convert_enquiry_to_project((select (r ->> 'enquiry_id')::uuid from t_enq),
        'Finance project') ->> 'project_id')::uuid as id;

grant select on proj to anon, authenticated, service_role;

select public.update_project_estimate((select id from proj), 140.00, 980.00, 2, 7.0);
select public.update_project_deposit((select id from proj), 150.00, 'requested');
select public.schedule_session((select id from proj), now() + interval '30 days',
                               now() + interval '30 days 7 hours', 'proposed');

-- ---------------------------------------------------------------------------
-- Public browser: no direct table access at all
-- ---------------------------------------------------------------------------

set local role anon;
select pg_temp.claims('{"role":"anon"}');

select throws_ok($$select count(*) from public.clients$$, '42501', null,
  'anon cannot select clients');
select throws_ok($$select count(*) from public.enquiries$$, '42501', null,
  'anon cannot select enquiries');
select throws_ok($$select count(*) from public.enquiry_files$$, '42501', null,
  'anon cannot select enquiry files');
select throws_ok($$select count(*) from public.activity_log$$, '42501', null,
  'anon cannot select the activity log');
select throws_ok($$select count(*) from public.projects$$, '42501', null,
  'anon cannot select projects');
select throws_ok($$insert into public.clients (full_name) values ('anon')$$, '42501', null,
  'anon cannot insert a client');
select is((select count(*)::int from storage.objects), 0,
  'anon reads zero Storage objects through the managed-table RLS boundary');
select throws_ok($$select public.create_enquiry_intake(gen_random_uuid(), '{}'::jsonb, '{}'::jsonb, '[]'::jsonb)$$,
  '42501', null, 'anon cannot call the intake RPC directly');
select ok(
  not has_function_privilege('authenticated',
    'public.create_enquiry_intake(uuid,jsonb,jsonb,jsonb)', 'EXECUTE'),
  'authenticated has no intake RPC privilege even though Supabase normally grants new functions'
);
reset role;

-- ---------------------------------------------------------------------------
-- An authenticated account with no CRM profile
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"55555555-5555-4555-8555-555555555555","role":"authenticated"}');

select is((select count(*)::int from public.clients), 0,
          'an account with no profile row sees no clients');
select is((select count(*)::int from public.enquiries), 0,
          'an account with no profile row sees no enquiries');
select ok(not public.is_active_user(), 'an account with no profile row is not an active user');
reset role;

-- ---------------------------------------------------------------------------
-- A deactivated profile
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}');

select ok(not public.is_active_user(), 'a deactivated profile is not an active user');
select is((select count(*)::int from public.clients), 0, 'a deactivated profile sees no clients');
select is((select count(*)::int from public.enquiries), 0, 'a deactivated profile sees no enquiries');
select is((select count(*)::int from public.profiles), 0, 'a deactivated profile cannot even read itself');
select throws_ok(
  format($$select public.transition_enquiry_status(%L, 'reviewing')$$,
         (select (r ->> 'enquiry_id')::uuid from t_enq)),
  '42501', null,
  'a deactivated profile cannot run a workflow RPC even with a valid session'
);
reset role;

-- ---------------------------------------------------------------------------
-- read_only
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}');

select is((select current_crm_role()::text), 'read_only', 'the read_only role is reported correctly');
select is((select count(*)::int from public.clients), 1, 'read_only can read clients');
select is((select count(*)::int from public.enquiries), 1, 'read_only can read enquiries');
select is((select count(*)::int from public.follow_ups), 0, 'read_only can query follow-ups');

select is((select count(*)::int from public.enquiry_files), 0,
          'read_only sees no file metadata');
select is((select count(*)::int from public.internal_notes), 0,
          'read_only sees no internal notes');
select is((select count(*)::int from public.email_messages), 0,
          'read_only sees no email messages');
select is((select count(*)::int from public.activity_log), 0,
          'read_only sees no activity log entries');
select is((select count(*)::int from public.integration_outbox), 0,
          'read_only sees no integration jobs');

select throws_ok($$select hourly_rate from public.projects$$, '42501', null,
  'read_only cannot select the hourly rate column');
select throws_ok($$select price from public.sessions$$, '42501', null,
  'read_only cannot select the session price column');
select is((select count(*)::int from public.projects_finance), 0,
          'read_only reads no rows from the finance view');

select throws_ok($$insert into public.clients (full_name, email) values ('X', 'x@example.test')$$,
  '42501', null, 'read_only holds no insert privilege on clients');
select throws_ok($$update public.enquiries set idea = 'edited'$$, '42501', null,
  'read_only holds no update privilege on enquiries');
select throws_ok($$delete from public.clients$$, '42501', null,
  'read_only holds no delete privilege on clients');
select throws_ok($$select * from public.list_profiles()$$, '42501', null,
  'read_only cannot list staff profiles');
select is((select count(*)::int from public.system_settings), 0,
          'read_only reads no system settings rows');
reset role;

-- ---------------------------------------------------------------------------
-- booking_manager
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}');

select is((select current_crm_role()::text), 'booking_manager', 'the manager role is reported correctly');
select is((select count(*)::int from public.enquiry_files), 1, 'a manager can read file metadata');
select ok((select count(*) from public.activity_log) > 0, 'a manager sees operational activity');
select is((select count(*)::int from public.profiles), 1,
          'a manager sees only their own base profile row');
select throws_ok(
  $$insert into public.activity_log (event_type, actor_kind, metadata)
    values ('enquiry.reviewed', 'owner', '{}'::jsonb)$$,
  '42501', null,
  'a manager cannot forge an audit row through direct table access'
);

-- but not the user-management or settings trail
select is((select count(*)::int from public.activity_log where event_type like 'profile.%'), 0,
          'a manager sees no profile.* activity');
select is((select count(*)::int from public.activity_log where event_type like 'settings.%'), 0,
          'a manager sees no settings.* activity');

select throws_ok($$select hourly_rate from public.projects$$, '42501', null,
  'a manager cannot select the hourly rate column');
select throws_ok($$select estimate_total from public.projects$$, '42501', null,
  'a manager cannot select the estimate total column');
select throws_ok($$select deposit_amount from public.projects$$, '42501', null,
  'a manager cannot select the deposit amount column');
select throws_ok($$select price from public.sessions$$, '42501', null,
  'a manager cannot select the session price column');
select is((select count(*)::int from public.projects_finance), 0,
          'a manager reads no rows from the project finance view');
select is((select count(*)::int from public.sessions_finance), 0,
          'a manager reads no rows from the session finance view');
select ok(not has_table_privilege('authenticated', 'public.projects_finance', 'UPDATE'),
          'authenticated has SELECT-only access to the finance view');

-- Operational project columns are still readable, so the CRM stays usable.
select is((select count(*)::int from public.projects), 1, 'a manager can read operational project data');
select is((select deposit_status::text from public.projects), 'requested',
          'a manager can see the deposit STATE without the amount');

select throws_ok($$update public.projects set title = 'renamed'$$, '42501', null,
  'a manager holds no direct update privilege on projects');
select throws_ok($$delete from public.enquiries$$, '42501', null,
  'a manager cannot hard-delete an enquiry');
select throws_ok($$select * from public.list_profiles()$$, '42501', null,
  'a manager cannot list staff profiles');
select throws_ok($$select public.set_profile_role('33333333-3333-4333-8333-333333333333', 'owner')$$,
  '42501', null, 'a manager cannot change a role');
select throws_ok($$select public.set_profile_active('33333333-3333-4333-8333-333333333333', false)$$,
  '42501', null, 'a manager cannot deactivate a profile');
select throws_ok($$select public.update_retention_policy(true, 365)$$,
  '42501', null, 'a manager cannot change the retention policy');

select lives_ok($$select * from public.list_assignable_profiles()$$,
  'a manager can list assignable colleagues');
select is((select count(*)::int from public.list_assignable_profiles()), 2,
          'the assignable list contains only active owners and managers');
reset role;

-- ---------------------------------------------------------------------------
-- owner
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}');

select is((select current_crm_role()::text), 'owner', 'the owner role is reported correctly');
select is((select count(*)::int from public.projects_finance), 1, 'the owner reads the finance view');
select is((select hourly_rate from public.projects_finance), 140.00,
          'the finance view returns the exact numeric rate');
select is((select estimate_total from public.projects_finance), 980.00,
          'the finance view returns the exact numeric total');
select is((select count(*)::int from public.sessions_finance), 1, 'the owner reads session finance');

-- Even the owner reads finance through the view, never off the base table.
select throws_ok($$select hourly_rate from public.projects$$, '42501', null,
  'finance columns are not granted on the base table to any CRM role, including the owner');
select throws_ok(
  $$update public.projects_finance set deposit_amount = 1$$,
  '42501', null,
  'the owner cannot bypass the audited finance RPC by updating the view'
);

select is((select count(*)::int from public.list_profiles()), 4, 'the owner lists every staff profile');
select ok((select count(*) from public.integration_outbox) > 0, 'the owner sees integration jobs');
select is((select count(*)::int from public.system_settings), 1, 'the owner reads system settings');
select lives_ok($$select public.set_profile_role('33333333-3333-4333-8333-333333333333', 'booking_manager')$$,
  'the owner can change a role');
select lives_ok($$select public.set_profile_active('33333333-3333-4333-8333-333333333333', false)$$,
  'the owner can deactivate a profile');
select throws_ok($$select public.set_profile_active('11111111-1111-4111-8111-111111111111', false)$$,
  '22023', null,
  'the acting owner cannot deactivate themselves and lock everyone out');

select throws_ok($$delete from public.clients$$, '42501', null,
  'even the owner cannot hard-delete a client through the table');
reset role;

-- ---------------------------------------------------------------------------
-- The activity log is append-only for everyone
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}');

-- Layer 1: the authenticated ACL/RLS boundary. No application role has a
-- mutation grant or an UPDATE/DELETE policy.
create temporary table log_before as select count(*) as n from public.activity_log;
select throws_ok($$update public.activity_log set event_type = 'client.contacted'$$,
  '42501', null, 'an authenticated owner cannot update activity_log directly');
select throws_ok($$delete from public.activity_log$$,
  '42501', null, 'an authenticated owner cannot delete activity_log directly');
select is((select count(*)::int from public.activity_log), (select n::int from log_before),
          'authenticated mutation attempts leave activity_log unchanged');

-- Layer 2: the trigger, which is what protects the audit trail from a role that
-- bypasses RLS entirely - hosted Supabase gives `postgres` and `service_role`
-- exactly that. FORCE is lifted here only to reach that code path.
-- activity_log's entity references are DEFERRABLE INITIALLY DEFERRED, and
-- ALTER TABLE refuses to run while their triggers are still pending.
reset role;
set constraints all immediate;
alter table public.activity_log no force row level security;

select throws_ok($$update public.activity_log set event_type = 'client.contacted'$$,
  '42501', null, 'a role that bypasses RLS still cannot update activity_log');
select throws_ok($$delete from public.activity_log$$,
  '42501', null, 'a role that bypasses RLS still cannot delete activity_log');
select throws_ok($$truncate public.activity_log$$,
  '42501', null, 'activity_log cannot be truncated');

alter table public.activity_log force row level security;

select hasnt_column('public', 'activity_log', 'deleted_at',
  'there is no soft-delete escape hatch on the activity log');
select is((select count(*)::int from pg_policy
           where polrelid = 'public.activity_log'::regclass and polcmd in ('w', 'd')), 0,
          'no UPDATE or DELETE policy exists on activity_log');

-- Metadata may not become a second copy of the client's personal data.
-- These are privileged constraint probes, not service_role table inserts.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select throws_ok(
  $$insert into public.activity_log (event_type, metadata)
    values ('enquiry.created', '{"email":"leak@example.test"}'::jsonb)$$,
  '23514', null, 'an activity row carrying an email address is rejected');
select throws_ok(
  $$insert into public.activity_log (event_type, metadata)
    values ('enquiry.created', '{"idea":"a raven with a skull"}'::jsonb)$$,
  '23514', null, 'an activity row carrying the client idea text is rejected');
select throws_ok(
  $$insert into public.activity_log (event_type, metadata)
    values ('enquiry.created', '{"signed_url":"https://example.test/x"}'::jsonb)$$,
  '23514', null, 'an activity row carrying a signed URL is rejected');
select throws_ok(
  $$insert into public.activity_log (event_type, metadata)
    values ('enquiry.created', '{"context":{"email":"nested@example.test"}}'::jsonb)$$,
  '23514', null, 'nested personal data is also rejected from activity metadata');

-- ---------------------------------------------------------------------------
-- The trusted Worker has no arbitrary table access
-- ---------------------------------------------------------------------------

set local role service_role;
select pg_temp.claims('{"role":"service_role"}');

select throws_ok($$select count(*) from public.clients$$, '42501', null,
  'service_role holds no direct select privilege on clients');
select throws_ok($$update public.enquiries set idea = 'x'$$, '42501', null,
  'service_role holds no direct update privilege on enquiries');
select throws_ok($$select count(*) from public.integration_outbox$$, '42501', null,
  'service_role reaches the outbox only through narrow RPCs, not the table endpoint');
select throws_ok($$select count(*) from public.enquiry_ai_jobs$$, '42501', null,
  'service_role reaches AI jobs only through bounded RPCs, never the raw private-text table');
select throws_ok($$delete from public.activity_log$$, '42501', null,
  'service_role cannot delete audit history');
select lives_ok($$select public.create_enquiry_intake(
    'bbbbbbbb-0000-4000-8000-000000000001',
    jsonb_build_object('full_name', 'Worker Client', 'email', 'worker@example.test'),
    jsonb_build_object(
      'privacy_acknowledged', true,
      'privacy_notice_version', '2026-07-29'
    ),
    jsonb_build_array(jsonb_build_object('mime_type','image/png','safe_extension','png','byte_size',512)))$$,
  'service_role can still perform the narrow intake it is granted');
select ok(
  has_function_privilege('service_role',
    'public.create_enquiry_intake(uuid,jsonb,jsonb,jsonb)', 'EXECUTE'),
  'service_role has the intake RPC privilege explicitly'
);
reset role;

-- ---------------------------------------------------------------------------
-- Private schema is unreachable from the browser roles
-- ---------------------------------------------------------------------------

set local role authenticated;
select pg_temp.claims('{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}');
select throws_ok($$select count(*) from crm_private.profile_access$$, '42501', null,
  'the access mirror is unreachable from an authenticated session');
select throws_ok($$select crm_private.require_role('owner')$$, '42501', null,
  'the role-assertion helper is not executable from an authenticated session');
select throws_ok(
  $$select crm_private.enqueue_outbox('telegram_notification', 'telegram:forged:1')$$,
  '42501', null,
  'the outbox enqueue helper is not executable from an authenticated session');
reset role;

-- The mirror must stay in step with profiles, or access control would drift.
select is(
  (select count(*)::int from public.profiles p
   join crm_private.profile_access a on a.profile_id = p.id
   where a.role = p.role and a.is_active = p.is_active),
  (select count(*)::int from public.profiles),
  'the access mirror matches every profile row'
);

-- Supabase grants new public objects to API roles unless migrations change the
-- defaults. A probe created after all migrations must stay closed.
create table public.default_acl_probe (id integer);
create function public.default_acl_probe() returns integer language sql as $$select 1$$;
create function crm_private.default_acl_probe() returns integer language sql as $$select 1$$;

select is(current_user, 'postgres'::name,
          'canonical migrations and pgTAP use the postgres owner context');
select is(
  (select r.rolname
   from pg_proc p
   join pg_roles r on r.oid = p.proowner
   where p.oid = 'public.convert_enquiry_to_project(uuid,text,text)'::regprocedure),
  'postgres'::name,
  'CRM migration functions are owned by postgres'
);

select is(
  (select count(*)::int
   from pg_default_acl d
   join pg_roles r on r.oid = d.defaclrole
   where r.rolname = 'postgres'
     and d.defaclnamespace = 0::oid
     and d.defaclobjtype = 'f'),
  1,
  'postgres has a global function default-ACL row'
);
select is(
  (select count(*)::int
   from pg_default_acl d
   join pg_roles r on r.oid = d.defaclrole
   cross join lateral aclexplode(d.defaclacl) a
   left join pg_namespace n on n.oid = d.defaclnamespace
   where r.rolname = 'postgres'
     and d.defaclobjtype = 'f'
     and (d.defaclnamespace = 0::oid or n.nspname in ('public', 'crm_private'))
     and a.privilege_type = 'EXECUTE'
     and (
       a.grantee = 0
       or a.grantee in (
         select oid from pg_roles
         where rolname in ('anon', 'authenticated', 'service_role')
       )
     )),
  0,
  'global/public/crm_private defaults grant no function EXECUTE to PUBLIC or API roles'
);

select ok(not has_table_privilege('anon', 'public.default_acl_probe', 'SELECT'),
          'new public tables are closed to anon by default');
select ok(not has_table_privilege('authenticated', 'public.default_acl_probe', 'SELECT'),
          'new public tables are closed to authenticated by default');
select ok(not has_table_privilege('service_role', 'public.default_acl_probe', 'SELECT'),
          'new public tables are closed to service_role by default');
select ok(not has_function_privilege('anon', 'public.default_acl_probe()', 'EXECUTE'),
          'new public functions are closed to anon by default');
select ok(not has_function_privilege('authenticated', 'public.default_acl_probe()', 'EXECUTE'),
          'new public functions are closed to authenticated by default');
select ok(not has_function_privilege('service_role', 'public.default_acl_probe()', 'EXECUTE'),
          'new public functions are closed to service_role by default');
select ok(not has_function_privilege('anon', 'crm_private.default_acl_probe()', 'EXECUTE'),
          'new crm_private functions are closed to anon by default');
select ok(not has_function_privilege('authenticated', 'crm_private.default_acl_probe()', 'EXECUTE'),
          'new crm_private functions are closed to authenticated by default');
select ok(not has_function_privilege('service_role', 'crm_private.default_acl_probe()', 'EXECUTE'),
          'new crm_private functions are closed to service_role by default');

-- Every callable CRM function belongs to an explicit allow-list. This checks
-- effective privileges, so an accidental PUBLIC grant would expose unexpected
-- functions and fail the inventory even if direct role ACLs looked correct.
create temporary table expected_function_acl (
  signature             text primary key,
  anon_allowed          boolean not null,
  authenticated_allowed boolean not null,
  service_role_allowed  boolean not null
);

insert into expected_function_acl values
  -- Identity/policy helpers used by authenticated CRM requests and the backend.
  ('public.is_active_user()', false, true, true),
  ('public.current_crm_role()', false, true, true),
  ('public.is_owner()', false, true, true),
  ('public.can_manage_crm()', false, true, true),
  ('public.can_access_client(uuid)', false, true, true),
  ('public.can_manage_client(uuid)', false, true, true),
  ('public.crm_storage_object_is_known(text)', false, true, true),
  ('public.crm_storage_object_readable(text)', false, true, true),
  ('public.crm_storage_object_writable(text)', false, true, true),
  ('public.can_access_artist(uuid)', false, true, true),
  ('public.can_manage_artist(uuid)', false, true, true),
  ('public.can_view_artist_finance(uuid)', false, true, true),
  ('public.can_manage_artist_finance(uuid)', false, true, true),
  ('public.can_manage_artist_sessions(uuid)', false, true, true),
  ('public.can_manage_artist_integrations(uuid)', false, true, true),
  ('public.can_manage_artist_booking_sources(uuid)', false, true, true),

  -- Worker-only durable intake, reconciliation and payment RPCs.
  ('public.create_enquiry_intake(uuid,jsonb,jsonb,jsonb)', false, false, true),
  ('public.create_trusted_enquiry_intake(text,text,text,uuid,jsonb,jsonb,jsonb)', false, false, true),
  ('public.create_hosted_enquiry_intake(uuid,uuid,jsonb,jsonb,jsonb)', false, false, true),
  ('public.mark_enquiry_file_uploaded(uuid,text)', false, false, true),
  ('public.finalize_enquiry_intake(uuid)', false, false, true),
  ('public.fail_enquiry_intake(uuid,text)', false, false, true),
  ('public.record_outbox_attempt(uuid,boolean,text)', false, false, true),
  ('public.record_whatsapp_inbound_message(uuid,text,text,text,timestamptz,text,text)', false, false, true),
  -- Signed audio reception queues a Meta media ID in a private, leased
  -- backend-only job. Neither anon nor CRM browser operators can call it.
  ('public.service_queue_whatsapp_audio_transcription(uuid,text,text,text)', false, false, true),
  ('public.service_claim_whatsapp_audio_transcriptions(text,integer,integer)', false, false, true),
  ('public.service_complete_whatsapp_audio_transcription(uuid,text,text,text)', false, false, true),
  -- Client photos and voice notes (specs/messages-media): a leased,
  -- backend-only queue. Neither anon nor CRM browser operators can call it.
  ('public.service_queue_communication_media(uuid,text,text,text,text,text,text,text)', false, false, true),
  ('public.service_claim_communication_media(text,integer,integer)', false, false, true),
  ('public.service_complete_communication_media(uuid,text,text,text,text,boolean)', false, false, true),
  ('public.service_stage_communication_audio(uuid,text,text)', false, false, true),
  ('public.service_claim_instagram_voice_recovery()', false, false, true),
  ('public.service_complete_instagram_voice_recovery(uuid,uuid,text,boolean)', false, false, true),
  ('public.record_whatsapp_message_status(uuid,text,text,text,timestamptz)', false, false, true),
  ('public.claim_whatsapp_outbox(text,integer,integer)', false, false, true),
  ('public.claim_whatsapp_outbox_by_id(uuid,text,integer)', false, false, true),
  ('public.record_whatsapp_outbox_result(uuid,text,boolean,text,text)', false, false, true),
  ('public.claim_telegram_outbox(text,integer,integer)', false, false, true),
  ('public.claim_telegram_outbox_by_id(uuid,text,integer)', false, false, true),
  ('public.record_telegram_outbox_result(uuid,text,boolean,text)', false, false, true),
  ('public.service_complete_telegram_link(text,text,text)', false, false, true),
  ('public.service_resolve_telegram_destination(uuid,uuid)', false, false, true),
  ('public.service_claim_telegram_notifications(text,integer,integer)', false, false, true),
  ('public.service_record_telegram_notification_result(uuid,text,boolean,text)', false, false, true),
  ('public.service_resolve_appointment_client_action(text)', false, false, true),
  ('public.service_apply_appointment_client_action(text)', false, false, true),
  ('public.service_resolve_private_arrival_guide(text,integer)', false, false, true),
  -- 045 removes every gpt_* authenticated grant here; 425 proves the actor grant.
  ('public.gpt_consume_image_preview_permit(text,uuid,uuid,uuid,timestamptz,text,bigint,text)', false, false, false),
  ('public.service_admit_image_preview_canary(integer,uuid,text,text,uuid,uuid,timestamptz,text)', false, false, true),
  ('public.service_verify_image_preview_canary(integer,text)', false, false, true),
  ('public.service_stop_image_preview_canary()', false, false, true),
  ('public.service_read_image_preview_canary()', false, false, true),
  ('public.service_admit_image_preview_canary_exact(text,text,timestamptz,text)', false, false, true),
  ('public.service_image_preview_switch_custody_state()', false, false, true),
  ('public.service_read_image_preview_switch_receipt(text,text)', false, false, true),
  ('public.service_store_image_preview_switch_receipt(text,text,text)', false, false, true),
  ('public.resolve_outbox_route(uuid)', false, false, true),
  ('public.list_incomplete_intakes(integer,integer)', false, false, true),
  ('public.resolve_booking_source(text,text,text)', false, false, true),
  ('public.resolve_booking_source_public(uuid,text)', false, false, true),
  ('public.resolve_hosted_booking_source(uuid)', false, false, true),
  ('public.register_payment_webhook_event(text,text,text,text)', false, false, true),
  ('public.record_provider_payment(uuid,uuid,uuid,text,numeric,boolean,timestamptz)', false, false, true),
  ('public.record_calendar_sync_result(uuid,integer,boolean,public.calendar_provider,text,text)', false, false, true),
  ('public.claim_calendar_outbox(text,integer,integer)', false, false, true),
  ('public.record_calendar_outbox_result(uuid,text,integer,boolean,text,text)', false, false, true),
  -- #1596: backend-only calendar recovery after a verified reconnect.
  ('public.service_record_calendar_attempt(uuid,text,integer,text,text,text)', false, false, true),
  ('public.service_run_calendar_oauth_recovery(integer)', false, false, true),
  ('public.service_claim_calendar_recovery_outbox(text,integer,integer)', false, false, true),
  ('public.claim_calendar_availability_outbox(text,integer,integer)', false, false, true),
  ('public.record_calendar_availability_outbox_result(uuid,text,integer,boolean,text,text)', false, false, true),
  ('public.set_calendar_connection_metadata(uuid,text,text,boolean)', false, false, true),
  ('public.authorize_calendar_actor(text,uuid)', false, false, true),
  ('public.resolve_calendar_artist_route(text,text)', false, false, true),
  ('public.list_calendar_access_operators()', false, false, true),
  ('public.resolve_monzo_deposit_redirect(uuid)', false, false, true),
  ('public.register_monzo_reconciliation_candidate(text,text,text,numeric,text,timestamptz)', false, false, true),
  ('public.service_resolve_gmail_target(uuid,uuid,uuid)', false, false, true),
  ('public.service_resolve_gmail_client_target(uuid,uuid)', false, false, true),
  ('public.service_resolve_gmail_mailbox(uuid)', false, false, true),
  ('public.service_match_gmail_clients(uuid,text[])', false, false, true),
  ('public.service_list_gmail_mailboxes()', false, false, true),
  ('public.service_list_gmail_history_candidates(uuid,integer)', false, false, true),
  ('public.service_record_gmail_client_history(uuid,uuid,timestamptz,text)', false, false, true),
  ('public.service_record_gmail_outbound_messages(uuid,jsonb)', false, false, true),
  ('public.service_list_gmail_reply_candidates(uuid,integer)', false, false, true),
  ('public.service_record_gmail_enquiry_reply_check(uuid,uuid,timestamptz)', false, false, true),
  ('public.service_record_gmail_enquiry_reply_check(uuid,uuid,timestamptz,boolean)', false, false, true),
  ('public.service_resolve_gmail_outbox_target(uuid,text)', false, false, true),
  ('public.service_set_gmail_integration(uuid,text,text,text[])', false, false, true),
  ('public.service_disable_gmail_integration(uuid,text,text)', false, false, true),
  ('public.service_upsert_gmail_thread_context(uuid,uuid,uuid,text,text,text,text)', false, false, true),
  ('public.service_get_gmail_thread_context(uuid,uuid,uuid,uuid)', false, false, true),
  ('public.claim_email_outbox(text,integer,integer)', false, false, true),
  ('public.record_email_outbox_result(uuid,text,boolean,text,text)', false, false, true),
  ('public.list_calendar_connection_status()', false, true, false),
  ('public.reset_calendar_expected_account(uuid)', false, true, false),
  ('public.set_google_contacts_sync(uuid,text,boolean)', false, false, true),
  ('public.claim_google_contact_outbox(text,integer,integer)', false, false, true),
  ('public.record_google_contact_outbox_result(uuid,text,boolean,text,text)', false, false, true),

  -- Authenticated CRM RPCs. Their bodies enforce owner/manager sub-roles.
  ('public.complete_vladimir_whatsapp_connection()', false, true, false),
  ('public.complete_artist_whatsapp_connection(uuid,text)', false, true, false),
  ('public.record_activity(text,uuid,uuid,uuid,uuid,jsonb)', false, true, false),
  ('public.create_manual_enquiry(uuid,uuid,jsonb,jsonb,boolean)', false, true, false),
  ('public.transition_enquiry_status(uuid,public.enquiry_status)', false, true, false),
  ('public.set_enquiry_reply_outside_crm(uuid,text,boolean)', false, true, false),
  ('public.get_enquiry_reply_state(uuid)', false, true, false),
  ('public.assign_enquiry(uuid,uuid)', false, true, false),
  ('public.convert_enquiry_to_project(uuid,text,text)', false, true, false),
  ('public.schedule_session(uuid,timestamptz,timestamptz,public.session_status,text)', false, true, false),
  ('public.set_session_status(uuid,public.session_status)', false, true, false),
  ('public.list_appointment_conflicts(uuid,timestamptz,timestamptz,uuid)', false, true, false),
  ('public.list_booking_conflicts(uuid,public.appointment_type,timestamptz,timestamptz,uuid)', false, true, false),
  ('public.get_artist_scheduling_preferences(uuid)', false, true, false),
  ('public.set_artist_scheduling_preferences(uuid,text,text,text[],text,text,boolean,integer)', false, true, false),
  ('public.list_artist_schedule_overrides(uuid,date,date)', false, true, false),
  ('public.set_artist_schedule_override(uuid,date,text,text,text)', false, true, false),
  ('public.schedule_appointment(uuid,uuid,public.appointment_type,timestamptz,timestamptz,public.session_status,uuid,uuid,text)', false, true, false),
  ('public.set_appointment_status(uuid,public.session_status)', false, true, false),
  ('public.reschedule_appointment(uuid,timestamptz,timestamptz)', false, true, false),
  ('public.list_artist_availability_blocks(uuid,timestamptz,timestamptz,boolean)', false, true, false),
  ('public.create_artist_availability_block(uuid,public.availability_block_kind,timestamptz,timestamptz,boolean,text)', false, true, false),
  ('public.update_artist_availability_block(uuid,public.availability_block_kind,timestamptz,timestamptz,boolean,text)', false, true, false),
  ('public.cancel_artist_availability_block(uuid)', false, true, false),
  ('public.update_project_deposit(uuid,numeric,public.deposit_status,text)', false, true, false),
  ('public.update_project_estimate(uuid,numeric,numeric,integer,numeric,text)', false, true, false),
  ('public.set_project_status(uuid,public.project_status)', false, true, false),
  -- Phase 4: artist-scoped project operations with owner-only archive in RPC.
  ('public.create_client_project(uuid,uuid,uuid,text,text)', false, true, false),
  ('public.update_project_description(uuid,text,text)', false, true, false),
  ('public.set_project_archive_state(uuid,boolean)', false, true, false),
  ('public.create_internal_note(text,uuid,uuid,uuid,uuid)', false, true, false),
  ('public.create_follow_up(text,timestamptz,uuid,uuid,uuid,uuid,text)', false, true, false),
  ('public.complete_follow_up(uuid)', false, true, false),
  ('public.create_email_draft(text,text,text,uuid,uuid,uuid,text)', false, true, false),
  ('public.approve_email_draft(uuid)', false, true, false),
  ('public.dismiss_failed_email_message(uuid)', false, true, false),
  ('public.list_attention_acknowledgements(uuid)', false, true, false),
  ('public.acknowledge_attention_item(uuid,text,uuid,timestamptz)', false, true, false),
  ('public.clear_attention_acknowledgement(uuid,text,uuid)', false, true, false),
  ('public.set_profile_active(uuid,boolean)', false, true, false),
  ('public.set_profile_role(uuid,public.crm_role)', false, true, false),
  ('public.list_profiles()', false, true, false),
  ('public.list_team_memberships()', false, true, false),
  ('public.begin_staff_invite(uuid,text,text,public.crm_role,jsonb)', false, true, false),
  ('public.finalize_staff_invite(uuid)', false, true, false),
  ('public.list_assignable_profiles()', false, true, false),
  ('public.update_retention_policy(boolean,integer,integer,integer,integer,boolean)', false, true, false),
  ('public.run_retention_dry_run()', false, true, false),
  ('public.list_accessible_artists()', false, true, false),
  ('public.list_unmatched_potential_enquiries(uuid,uuid[])', false, true, false),
  ('public.read_next_action_queue(uuid,text,uuid,integer)', false, true, false),
  ('public.list_booking_sources(uuid)', false, true, false),
  ('public.create_booking_source(uuid,text,text,text,text,boolean)', false, true, false),
  ('public.update_booking_source(uuid,text,text,boolean)', false, true, false),
  ('public.update_client_details(uuid,jsonb)', false, true, false),
  ('public.update_enquiry_details(uuid,jsonb)', false, true, false),
  ('public.update_enquiry_project_details(uuid,jsonb,jsonb)', false, true, false),
  ('public.set_enquiry_file_classification(uuid,text,text[])', false, true, false),
  ('public.prepare_enquiry_reference_upload(uuid,text,text,bigint)', false, true, false),
  ('public.finalize_enquiry_reference_upload(uuid)', false, true, false),
  ('public.cancel_enquiry_reference_upload(uuid)', false, true, false),
  ('public.remove_enquiry_reference_manifest(uuid)', false, true, false),
  ('public.upsert_artist_membership(uuid,uuid,public.artist_access_level,boolean,boolean,boolean,boolean,boolean)', false, true, false),
  ('public.configure_artist_integration(uuid,public.artist_integration_type,text,text,text,jsonb,boolean)', false, true, false),
  ('public.create_artist_payment_policy(uuid,integer,public.payment_policy_mode,numeric,numeric,integer,boolean,text,timestamptz)', false, true, false),
  ('public.create_payment_request(uuid,uuid,uuid,public.payment_request_purpose,numeric,uuid,uuid,text,timestamptz)', false, true, false),
  ('public.record_manual_payment(uuid,uuid,numeric,timestamptz,text)', false, true, false),
  ('public.confirm_project_deposit_manually(uuid,uuid,timestamptz)', false, true, false),
  ('public.record_manual_refund(uuid,uuid,numeric,boolean,timestamptz,text)', false, true, false),
  ('public.cancel_payment_request(uuid)', false, true, false),
  ('public.transfer_work_to_artist(uuid,uuid,uuid,text)', false, true, false),
  ('public.configure_monzo_easy_bank_transfer(uuid,text,boolean)', false, true, false),
  ('public.get_monzo_easy_bank_transfer_settings(uuid)', false, true, false),
  ('public.request_session_deposit(uuid,uuid,text)', false, true, false),
  ('public.request_grouped_session_deposit(uuid[],uuid,text)', false, true, false),
  ('public.get_session_deposit_group(uuid)', false, true, false),
  ('public.attach_monzo_one_off_payment_destination(uuid,text)', false, true, false),
  ('public.get_telegram_connector_info()', false, true, false),
  ('public.configure_telegram_connector_identity(text)', false, true, false),
  ('public.list_telegram_destinations()', false, true, false),
  ('public.begin_telegram_link(text,uuid)', false, true, false),
  ('public.disconnect_telegram_destination(text,uuid)', false, true, false),
  ('public.list_monzo_payment_destinations(uuid)', false, true, false),
  ('public.upsert_monzo_payment_destination(uuid,numeric,text)', false, true, false),
  ('public.archive_monzo_payment_destination(uuid)', false, true, false),
  ('public.configure_project_deposit_policy(uuid,text,numeric,numeric,numeric,numeric)', false, true, false),
  ('public.get_project_deposit_policy(uuid)', false, true, false),
  ('public.preview_project_deposit(uuid)', false, true, false),
  ('public.set_project_deposit_override(uuid,numeric)', false, true, false),
  ('public.request_project_deposit(uuid,uuid,text)', false, true, false),
  ('public.list_monzo_reconciliation_candidates(uuid)', false, true, false),
  ('public.match_monzo_reconciliation_candidate(uuid,uuid)', false, true, false),
  ('public.ignore_monzo_reconciliation_candidate(uuid)', false, true, false),
  ('public.confirm_monzo_reconciliation_candidate(uuid)', false, true, false),
  -- Evidence-only matching to an already paid manual invoice. Artist-finance gated,
  -- no access for the anonymous or service backend role.
  ('public.link_monzo_recorded_receipt(uuid,uuid)', false, true, false),
  ('public.reconcile_monzo_legacy_paid_deposit(uuid,uuid)', false, true, false),
  ('public.ensure_whatsapp_conversation_for_enquiry(uuid)', false, true, false),
  ('public.queue_whatsapp_message(uuid,text,uuid)', false, true, false),
  ('public.queue_communication_message(uuid,text,uuid)', false, true, false),
  ('public.list_communication_conversations(text,text,integer,timestamptz,boolean)', false, true, false),
  ('public.mark_communication_conversation_read(uuid)', false, true, false),
  ('public.set_communication_conversation_state(uuid,text)', false, true, false),
  ('public.set_conversation_not_crm(uuid,boolean)', false, true, false),
  ('public.get_conversation_attention(uuid)', false, true, false),
  ('public.get_inbound_attention(uuid,integer)', false, true, false),
  ('public.get_outgoing_message_review_context(uuid,uuid)', false, true, false),
  ('public.get_reply_draft_context(uuid)', false, true, false),
  ('public.link_communication_conversation_client(uuid,uuid)', false, true, false),
  ('public.create_client_from_communication(uuid,text,text,text,text)', false, true, false),
  ('public.create_client_from_communication(uuid,text,text,text,text,boolean)', false, true, false),
  ('public.record_client_privacy_acknowledgement(uuid,uuid)', false, true, false),
  ('public.get_privacy_notice_version(uuid)', false, true, false),
  ('public.create_enquiry_from_communication(uuid,uuid,jsonb,jsonb,boolean)', false, true, false),
  ('public.authorize_instagram_connection(uuid)', false, true, false),
  ('public.claim_communication_outbox(text,text,integer,integer)', false, false, true),
  ('public.claim_communication_outbox_by_id(uuid,text,integer)', false, false, true),
  ('public.record_communication_outbox_result(uuid,text,boolean,text,text)', false, false, true),
  ('public.record_communication_inbound_message(uuid,text,text,text,text,timestamptz,text,text,jsonb,jsonb)', false, false, true),
  ('public.record_communication_message_status(uuid,text,text,text,text,timestamptz)', false, false, true),
  ('public.record_communication_read_receipt(uuid,text,text,text,text,timestamptz)', false, false, true),
  ('public.record_communication_outbound_echo(uuid,text,text,text,text,timestamptz,text,text,jsonb)', false, false, true),
  ('public.service_update_communication_participant(uuid,text,text,text,text)', false, false, true),
  ('public.service_list_unenriched_participants(text,integer)', false, false, true),
  ('public.service_authorize_instagram_connection(uuid,uuid)', false, false, true),
  ('public.service_set_instagram_integration(uuid,text,text,text,text[])', false, false, true),
  ('public.service_set_instagram_welcome_mode(uuid,text,text,text[],boolean)', false, false, true),
  ('public.service_disable_instagram_integration(uuid,text,text)', false, false, true),
  ('public.service_resolve_instagram_route(text)', false, false, true),
  ('public.service_resolve_instagram_booking_card_payload(uuid,text)', false, false, true),
  ('public.service_resolve_instagram_booking_card_cancel_payload(uuid,text)', false, false, true),
  ('public.service_resolve_instagram_lifecycle_payload(uuid,text)', false, false, true),
  ('public.service_apply_instagram_booking_card_action(uuid,text,text,text,timestamptz,text,text)', false, false, true),
  ('public.service_record_instagram_webhook_delivery(jsonb)', false, false, true),
  -- #1639: ingestion and acknowledgement with the observed provider account.
  ('public.service_record_communication_inbound_with_account(uuid,text,text,text,text,timestamp with time zone,text,text,jsonb,jsonb,text)', false, false, true),
  ('public.service_record_communication_echo_with_account(uuid,text,text,text,text,timestamp with time zone,text,text,jsonb,text)', false, false, true),
  ('public.service_record_outbox_result_with_account(uuid,text,boolean,text,text,text)', false, false, true),
  ('public.service_list_instagram_maintenance_targets()', false, false, true),
  ('public.service_record_instagram_webhook_subscription(uuid,text,text[],text)', false, false, true),
  ('public.get_instagram_webhook_health(integer)', false, true, false),
  ('public.list_capabilities(uuid)', false, true, false),
  ('public.can_access_workspace(uuid)', false, true, true),
  ('public.can_manage_workspace(uuid)', false, true, true),
  ('public.list_workspaces()', false, true, false),
  ('public.upsert_workspace_membership(uuid,uuid,public.workspace_role,boolean,boolean,boolean,boolean)', false, true, false),
  ('public.grant_workspace_artist_membership(uuid,uuid,public.artist_access_level,boolean,boolean,boolean,boolean,boolean)', false, true, false),
  ('public.configure_workspace_integration(uuid,public.artist_integration_type,text,text,text,jsonb,boolean)', false, true, false),
  ('public.assign_workspace_integration(uuid,uuid,text,boolean)', false, true, false),
  ('public.select_artist_integration_route(uuid,public.artist_integration_type,public.integration_route_kind,uuid,uuid)', false, true, false),
  ('public.list_integration_status()', false, true, false),
  -- Personal ChatGPT Plugin OAuth diagnostic: profile identity and session-only, no credential exposure.
  ('public.refresh_my_chatgpt_plugin_auth_status()', false, true, false),
  ('public.service_sweep_due_follow_ups(integer)', false, false, true),
  ('public.list_notifications(public.notification_status,integer)', false, true, false),
  ('public.mark_notification_read(uuid)', false, true, false),
  ('public.mark_all_notifications_read()', false, true, false),
  ('public.set_my_ui_language(text)', false, true, false),
  ('public.snooze_follow_up(uuid,timestamptz)', false, true, false),
  ('public.set_notification_preference(public.notification_channel,boolean)', false, true, false),
  ('public.service_run_automation_tick(integer)', false, false, true),
  ('public.service_record_session_actual_end(uuid,timestamptz)', false, false, true),
  ('public.service_record_lifecycle_whatsapp_template_status(uuid,text,text,text,text,text)', false, false, true),
  ('public.service_record_lifecycle_whatsapp_template_failure(uuid,text,text,text,text)', false, false, true),
  ('public.service_set_lifecycle_whatsapp_delivery_enabled(uuid,boolean)', false, false, true),
  ('public.service_claim_lifecycle_whatsapp_template_targets(integer)', false, false, true),
  ('public.service_claim_whatsapp_coexistence_targets(integer)', false, false, true),
  ('public.service_record_whatsapp_coexistence_state(uuid,jsonb)', false, false, true),
  -- CRM operator only. Once-only Meta sync progress has no customer content.
  ('public.claim_whatsapp_coexistence_sync(uuid,text,text,text)', false, true, false),
  ('public.record_whatsapp_coexistence_sync_accepted(uuid,text)', false, true, false),
  ('public.service_resolve_whatsapp_lifecycle_payload(uuid,text)', false, false, true),
  ('public.service_claim_whatsapp_template_smoke_test()', false, false, true),
  ('public.service_record_whatsapp_template_smoke_result(uuid,boolean,text,text)', false, false, true),
  ('public.service_record_automation_scheduler_heartbeat()', false, false, true),
  ('public.service_sweep_lifecycle_failure_alerts(integer)', false, false, true),
  ('public.list_automation_rules(uuid)', false, true, false),
  ('public.create_automation_rule(uuid,text,text,text,text,text,text,integer,public.notification_priority)', false, true, false),
  ('public.set_automation_rule_enabled(uuid,boolean)', false, true, false),
  ('public.create_client_lifecycle_rule(uuid,text,public.appointment_type,text,public.automation_schedule_anchor,integer,text)', false, true, false),
  ('public.list_client_lifecycle_rules(uuid)', false, true, false),
  ('public.upsert_workspace_client_lifecycle_default(uuid,uuid,text,public.appointment_type,text,public.automation_schedule_anchor,integer,text,boolean)', false, true, false),
  ('public.list_workspace_client_lifecycle_defaults(uuid)', false, true, false),
  ('public.set_message_template_active(uuid,boolean)', false, true, false),
  ('public.list_client_lifecycle_templates(uuid)', false, true, false),
  ('public.list_client_lifecycle_template_purposes(uuid)', false, true, false),
  ('public.list_client_lifecycle_template_variables(uuid)', false, true, false),
  ('public.list_client_lifecycle_preview_sessions(uuid,integer)', false, true, false),
  ('public.preview_client_lifecycle_rule(uuid,uuid,uuid)', false, true, false),
  ('public.list_client_lifecycle_execution_history(uuid,integer)', false, true, false),
  ('public.retry_client_lifecycle_job(uuid)', false, true, false),
  ('public.update_client_lifecycle_rule_timing(uuid,text,integer,text)', false, true, false),
  ('public.list_lifecycle_configuration_history(uuid,integer,timestamptz,uuid)', false, true, false),
  ('public.get_lifecycle_automation_health(uuid)', false, true, false),
  ('public.may_contact_client(uuid,public.message_template_channel,text)', false, true, true),
  ('public.resolve_message_template(uuid,text,public.message_template_channel,text)', false, true, true),
  ('public.upsert_message_template(uuid,text,public.message_template_channel,text,text,text,uuid)', false, true, false),
  ('public.record_client_marketing_consent(uuid,public.message_template_channel,public.consent_state,text,text)', false, true, false),
  ('public.suppress_client_communications(uuid,public.message_template_channel,public.suppression_reason,text)', false, true, true),
  ('public.get_gpt_consent_details(text)', false, true, false),
  ('public.create_workspace(text,public.workspace_type,text,text,text)', false, true, false),
  ('public.update_workspace(uuid,text,text,text,boolean)', false, true, false),
  ('public.create_artist(uuid,text,text,text,text,text)', false, true, false),
  ('public.update_artist(uuid,text,text,text,boolean)', false, true, false),
  ('public.seat_artist_owner(uuid,uuid)', false, true, false),
  ('public.list_workspace_artists(uuid)', false, true, false),
  ('public.list_workspace_team(uuid)', false, true, false),
  ('public.list_artist_memberships(uuid)', false, true, false),
  ('public.artist_onboarding_state(uuid)', false, true, false),
  ('public.preview_membership_capabilities(uuid,uuid,public.artist_access_level,boolean,boolean,boolean,boolean)', false, true, false),
  ('public.list_workspace_automation_defaults(uuid)', false, true, false),
  ('public.apply_workspace_automation_defaults_to_artist(uuid)', false, true, false),
  ('public.list_directory_profiles()', false, true, false),
  ('public.control_plane_access()', false, true, false),
  ('public.artist_control_plane_context(uuid)', false, true, false),
  ('public.transfer_workspace_ownership(uuid,uuid)', false, true, false),
  ('public.self_service_signup_policy()', true, true, false),
  ('public.set_self_service_signup(boolean,integer,integer)', false, true, false),
  ('public.bootstrap_artist_account(text,text,text,text)', false, true, false),
  ('public.tenant_invite_policy(uuid)', false, true, false),
  ('public.set_tenant_invites(boolean,integer,integer,integer)', false, true, false),
  ('public.begin_artist_invite(uuid,text,text,uuid,jsonb)', false, true, false),
  ('public.finalize_artist_invite(uuid)', false, true, false),
  ('public.account_overview()', false, true, false),
  ('public.set_my_display_name(text)', false, true, false),
  ('public.delete_my_account(text)', false, true, false),
  ('public.service_route_telegram_enquiry_notification(uuid,text)', false, false, true),
  ('public.service_recover_telegram_enquiry_outbox(uuid)', false, false, true),
  ('public.service_recover_transient_dead_outbox(integer)', false, false, true),
  ('public.service_sweep_operational_failure_alerts(integer)', false, false, true),
  ('public.service_sweep_unanswered_client_reminders(integer,timestamp with time zone)', false, false, true),
  ('public.service_begin_communication_send(uuid,text)', false, false, true),
  ('public.get_scheduler_heartbeat_status()', true, true, true),
  ('public.get_booking_outbox_wake_hints()', false, true, false),
  ('public.service_record_meta_attribution(uuid,text,boolean,text,text,text)', false, false, true),
  ('public.service_record_enquiry_touch_attribution(uuid,uuid,boolean,jsonb,jsonb)', false, false, true),
  ('public.claim_meta_conversion_outbox(text,integer,integer)', false, false, true),
  ('public.record_meta_conversion_outbox_result(uuid,text,boolean,boolean,text)', false, false, true),
  ('public.service_meta_crm_funnel(text,date,date)', false, false, true),
  -- Signed marketing spend intake: backend only, with no direct client table grant.
  ('crm_private.store_marketing_spend_snapshot(jsonb)', false, false, true),
  ('public.service_store_marketing_spend_snapshot(jsonb)', false, false, true),
  ('public.service_marketing_spend_identity(text)', false, false, true),
  ('public.service_notify_marketing_spend_outage(text)', false, false, true),
  ('public.get_marketing_spend_report(uuid,date,date,text)', false, true, false),
  ('public.get_marketing_ad_spend_report(uuid,date,date,text)', false, true, false),
  ('crm_private.marketing_creative_observation_identity_candidate(text,uuid)', false, false, true),
  ('crm_private.store_marketing_creative_observation_candidate(jsonb,text,timestamptz,uuid)', false, false, true),
  ('crm_private.marketing_creative_observation_read_candidate(uuid,text,text,date,date)', false, true, false),
  ('crm_private.marketing_creative_observation_retention_candidate(integer,boolean)', false, false, false),
  ('public.service_marketing_creative_observation_identity(text,uuid)', false, false, true),
  ('public.service_store_marketing_creative_observations(jsonb,text,timestamptz,uuid)', false, false, true),
  ('public.get_marketing_creative_observations(uuid,text,text,date,date)', false, true, false),
  ('public.marketing_geo_list_candidate(uuid)', false, true, false),
  ('public.marketing_geo_read_candidate(uuid,text,date,date,text,integer)', false, true, false),
  ('public.service_marketing_geo_snapshot_candidate(uuid,uuid,text,text,jsonb)', false, false, true),
  ('public.service_marketing_geo_commit_candidate(uuid,uuid,text,bigint,jsonb)', false, false, true),

  -- Bounded AI enquiry intake. Worker orchestration is service-only; the CRM
  -- can only read/retry its own result and edit an existing draft in-scope.
  ('public.service_observe_gmail_enquiry_ai(uuid,uuid,uuid,text,text,text,text,text)', false, false, true),
  ('public.service_claim_enquiry_ai_jobs(integer,uuid)', false, false, true),
  ('public.service_complete_enquiry_ai_job(uuid,uuid,jsonb,text,text)', false, false, true),
  ('public.service_fail_enquiry_ai_job(uuid,uuid,text)', false, false, true),
  ('public.get_enquiry_ai_result(uuid)', false, true, false),
  ('public.retry_enquiry_ai(uuid)', false, true, false),
  ('public.edit_email_draft(uuid,text,timestamptz)', false, true, false),

  -- Statistics exclusion is a narrow artist-manage mutation. It never grants
  -- direct UPDATE on enquiries and cannot be called anonymously or by the
  -- service backend.
  ('public.set_enquiry_analytics_exclusion(uuid,boolean)', false, true, false),

  -- Derived CRM AI client state. Orchestration is service-only; the artist
  -- surface reads its own scope and resolves or recomputes a recommendation.
  -- No API role reaches the four derived tables directly.
  ('public.service_schedule_client_ai_refresh(uuid,uuid,text)', false, false, true),
  ('public.service_claim_crm_agent_jobs(integer)', false, false, true),
  ('public.service_complete_client_ai_state_job(uuid,uuid,text,jsonb,jsonb,text,text)', false, false, true),
  ('public.service_complete_reference_image_job(uuid,uuid,jsonb,text,text)', false, false, true),
  ('public.service_fail_crm_agent_job(uuid,uuid,text)', false, false, true),
  ('public.get_client_ai_state(uuid,uuid)', false, true, false),
  ('public.list_client_ai_next_actions(uuid,integer)', false, true, false),
  ('public.get_client_timeline(uuid,uuid,integer)', false, true, false),
  ('public.resolve_client_ai_next_action(uuid,text)', false, true, false),
  ('public.service_telegram_chat_language(text)', false, false, true),
  ('public.refresh_client_ai_state(uuid,uuid)', false, true, false),
  ('public.service_telegram_client_ai_digest(text,integer)', false, false, true),
  ('public.service_record_gmail_client_message(uuid,uuid,uuid,text,text,text,text,text)', false, false, true),
  -- 20261113010000: independent backend-only Gmail client AI capture.
  ('public.service_select_background_gmail_ai_candidates(uuid,text,jsonb)', false, false, true),
  ('public.service_record_background_gmail_ai_message(uuid,uuid,text,text,text,text,text,text,timestamptz)', false, false, true),
  -- AI run telemetry (20260924010000). Service-only write and aggregate read.
  ('public.service_record_ai_run(jsonb)', false, false, true),
  ('public.service_ai_run_summary(integer)', false, false, true),
  -- Manual enquiry translation (20261004160000). The artist starts and reads
  -- it; only the TattooAI Worker claims, completes or fails a job.
  ('public.request_enquiry_translation(uuid,text)', false, true, false),
  ('public.get_enquiry_translation(uuid,text)', false, true, false),
  ('public.service_claim_enquiry_translation(uuid,text)', false, false, true),
  ('public.service_complete_enquiry_translation(uuid,uuid,text,text,text)', false, false, true),
  ('public.service_fail_enquiry_translation(uuid,uuid,text)', false, false, true),
  -- Deterministic attention shadow recording (20260924030000).
  ('public.service_record_attention_shadow()', false, false, true),
  ('public.service_run_retention_dry_run()', false, false, true),
  -- Stale-brief convergence sweep (20260924036000). Backend only.
  ('public.service_converge_client_ai_briefs(integer)', false, false, true),
  -- Narrow client-state contract (20260924040000).
  ('public.service_record_client_reply_state(uuid,text)', false, false, true),
  ('crm_private.enquiry_reply_states(uuid[],timestamp with time zone)', false, false, false),
  ('crm_private.clef_terminal_pair_proven(uuid,timestamp with time zone,uuid,uuid,uuid,text,text)', false, false, false),
  ('crm_private.clef_terminal_booking_text_matches(text,text,timestamp with time zone,timestamp with time zone,text)', false, false, false),
  ('crm_private.clef_terminal_booking_closure_proven(uuid,timestamp with time zone,uuid,uuid,uuid,text,text)', false, false, false),
  ('public.service_reserve_clef_reply_shadow(uuid,uuid)', false, false, true),
  ('public.service_reserve_clef_reply_shadow_residual(uuid,uuid)', false, false, true),
  ('public.service_reserve_clef_reply_shadow_paid_v41(uuid,uuid)', false, false, true),
  ('public.service_record_clef_reply_shadow(uuid,uuid,uuid,text,text,text,text,text,text)', false, false, true),
  -- Dormant owner-device Web Push pilot, backend only.
  ('public.service_web_push_context(uuid,uuid,text)', false, false, true),
  ('public.service_web_push_device_status(uuid,uuid,uuid,text)', false, false, true),
  ('public.service_web_push_purge()', false, false, true),
  ('public.service_web_push_register(uuid,uuid,uuid,text,text,text,uuid)', false, false, true),
  ('public.service_web_push_reserve()', false, false, true),
  ('public.service_web_push_revoke(uuid,uuid,uuid,text,uuid,uuid,text)', false, false, true),
  ('public.service_web_push_spend(uuid,uuid,uuid,uuid,uuid,uuid)', false, false, true),
  ('public.service_web_push_terminal(uuid,uuid,uuid,uuid,uuid,uuid,text)', false, false, true),
  ('public.service_contract_rule_summary(integer)', false, false, true),
  -- Today pulse (20260924050000). CRM read under the caller's capabilities;
  -- Telegram read for the backend only.
  ('public.get_today_pulse(uuid)', false, true, false),
  ('public.get_waiting_on_clients_count(uuid)', false, true, false),
  ('public.snooze_attention_item(uuid,text,uuid,timestamp with time zone,timestamp with time zone)', false, true, false),
  -- Statistics 2.0 aggregates; per-artist capability checked inside.
  ('public.get_statistics(uuid[],timestamptz,timestamptz)', false, true, false),
  -- Net goal rings (20261228060000). Listing and view_finance on both artists checked inside.
  ('public.get_finance_goals()', false, true, false),
  ('public.get_shared_finance_goals(date)', false, true, false),
  ('public.record_rent_reserve_event(uuid,uuid,uuid,date,text,bigint,bigint,bigint,uuid,text,bigint)', false, true, false),
  ('public.service_telegram_today_pulse(text,integer)', false, false, true),
  -- Unknown-sender triage (20260924060000). Read-only suggestion.
  ('public.get_conversation_link_suggestion(uuid)', false, true, false),
  -- Fact provenance (20260924070000). CRM read, operators only.
  ('public.get_client_fact_provenance(uuid,uuid)', false, true, false),
  -- Intake preflight telemetry (20260924090000). Backend only, metadata only.
  ('public.service_record_intake_preflight(jsonb)', false, false, true),
  ('public.service_mark_intake_preflight_submitted(uuid,text,uuid)', false, false, true),
  -- Booking cards (20260926130000-20260926220000). Price and rate writes are
  -- finance-gated operator RPCs; card status is an operator read; template
  -- and WhatsApp action plumbing is backend only.
  ('public.set_appointment_price(uuid,numeric)', false, true, false),
  ('public.schedule_appointment_with_price(uuid,uuid,public.appointment_type,timestamptz,timestamptz,public.session_status,uuid,uuid,text,numeric)', false, true, false),
  ('public.get_artist_session_pricing(uuid)', false, true, false),
  ('public.set_artist_session_pricing(uuid,numeric,numeric,numeric,numeric,text)', false, true, false),
  ('public.get_session_booking_card_status(uuid)', false, true, false),
  ('public.service_apply_whatsapp_booking_card_action(uuid,text,text,text,timestamptz,text)', false, false, true),
  ('public.service_claim_booking_card_template_targets(integer)', false, false, true),
  ('public.service_claim_video_booking_template_targets(integer)', false, false, true),
  ('public.service_record_video_booking_template_status(uuid,text)', false, false, true),
  ('public.service_record_booking_card_template_status(uuid,text,text,text,jsonb,jsonb)', false, false, true),
  ('public.service_claim_whatsapp_template_proposals(integer)', false, false, true),
  ('public.service_record_whatsapp_template_proposal(uuid,text,text,text,text,text)', false, false, true),
  ('public.service_resolve_whatsapp_booking_card_payload(uuid,text)', false, false, true),

  -- Invoicing (20260920121000). Browser-callable and finance-gated: every one
  -- of these re-derives the artist from the record it is given and requires
  -- manage_finance on that artist, except the two reads, which require
  -- view_finance. None is reachable by anon or by the service backend.
  ('public.get_invoice(uuid)', false, true, false),
  ('public.list_invoices(uuid,uuid,uuid,public.invoice_status,integer)', false, true, false),
  ('public.create_invoice(uuid,uuid,date,text)', false, true, false),
  ('public.set_invoice_line_item(uuid,text,numeric,numeric,uuid,uuid,integer)', false, true, false),
  ('public.remove_invoice_line_item(uuid)', false, true, false),
  ('public.set_invoice_details(uuid,date,numeric,text)', false, true, false),
  ('public.issue_invoice(uuid,date)', false, true, false),
  ('public.void_invoice(uuid,text)', false, true, false),
  ('public.attach_payment_request_to_invoice(uuid,uuid)', false, true, false),
  ('public.record_invoice_payment(uuid,uuid,numeric,timestamptz,text,text)', false, true, false),
  ('public.record_session_receipt(uuid,uuid,text,numeric,text,timestamptz)', false, true, false),
  ('public.record_grouped_session_deposit_receipt(uuid,jsonb,numeric,text,timestamptz)', false, true, false),
  ('public.confirm_monzo_session_receipt(uuid,uuid,text)', false, true, false),
  ('public.create_credit_note(uuid,uuid,numeric,text)', false, true, false),

  -- Visit outcomes: signed-in CRM users only; every call re-checks the
  -- appointment artist's session/finance capabilities.
  ('public.get_visit_outcome_context(uuid)', false, true, false),
  ('public.record_visit_outcome(uuid,uuid,integer,text,jsonb)', false, true, false),
  ('public.defer_visit_outcome(uuid,uuid,integer,timestamptz)', false, true, false),
  ('public.list_visit_outcome_history(uuid)', false, true, false),
  ('public.list_client_visit_outcomes(uuid)', false, true, false),
  -- Fill a cancelled slot: read-only, re-checks view_sessions + view_clients.
  ('public.list_cancelled_slot_candidates(uuid)', false, true, false),
  -- Google review request (20261118230000): suggestions re-check view_clients +
  -- view_sessions; later/don't-ask decisions need send_communications.
  ('public.list_review_suggestions(uuid)', false, true, false),
  ('public.act_on_review_suggestion(uuid,uuid,text,uuid,integer)', false, true, false),
  ('public.send_healing_question(uuid,uuid,uuid)', false, true, false),
  ('public.list_review_followups(uuid)', false, true, false),
  ('public.ask_for_review(uuid,uuid,uuid,text)', false, true, false),
  ('public.send_healing_question_v2(uuid,uuid,uuid,text)', false, true, false),
  ('public.ask_for_review_v2(uuid,uuid,uuid,text,text)', false, true, false),
  ('public.service_record_review_email_sent(uuid,text,text,text,text)', false, false, true),
  ('public.service_list_review_email_checks(uuid,text,text)', false, false, true),
  ('public.service_record_review_email_check(uuid,text,uuid,text,text,timestamptz,text)', false, false, true),
  ('public.close_review_request(uuid,uuid,uuid)', false, true, false),

  -- Lead magnet: only the backend can capture, unsubscribe and dispatch;
  -- CRM aggregate reporting requires an authenticated artist capability.
  ('public.service_capture_lead_magnet(text,text,uuid,text,text,boolean,text,jsonb)', false, false, true),
  ('public.service_unsubscribe_lead_magnet(uuid)', false, false, true),
  ('public.service_claim_lead_magnet_jobs(text,integer)', false, false, true),
  ('public.service_authorize_lead_magnet_job(uuid,text,uuid)', false, false, true),
  ('public.service_finish_lead_magnet_job(uuid,text,uuid,text,text)', false, false, true),
  ('public.get_lead_magnet_summary(uuid)', false, true, false),
  ('public.service_lead_magnet_pdf_token(uuid)', false, false, true),
  ('public.service_issue_lead_magnet_pdf(uuid,text)', false, false, true),
  ('public.service_sweep_marketing_delivery_alerts(integer)', false, false, true),

  -- Resend correspondence: only the Gmail Worker backend reserves, records,
  -- expires and binds Vladimir's Resend sends to their Gmail mailbox copy.
  ('public.service_reserve_resend_correspondence(uuid,text,text,text,uuid,text)', false, false, true),
  ('public.service_record_resend_correspondence(uuid,text,text,text,uuid)', false, false, true),
  ('public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz)', false, false, true),
  ('public.service_expire_resend_correspondence_reservations()', false, false, true),
  ('public.service_list_resend_copy_checks()', false, false, true),
  ('public.service_record_resend_mailbox_copy(uuid,text,text,text)', false, false, true),
  ('public.get_marketing_hub(uuid,timestamp with time zone,timestamp with time zone,uuid,text,text,boolean,uuid,integer)', false, true, false),

  -- Dormant isolated diagnostic registry. Owner-only operator functions
  -- enforce ownership and artist capability internally; service-only
  -- wrappers accept only isolated run claims, evidence and delivery leases.
  ('public.issue_meta_booking_diagnostic(uuid,text)', false, true, false),
  ('public.get_meta_booking_diagnostic(uuid)', false, true, false),
  ('public.cancel_meta_booking_diagnostic(uuid)', false, true, false),
  ('public.service_claim_meta_booking_diagnostic(text,uuid,text)', false, false, true),
  ('public.service_persist_meta_booking_diagnostic(uuid,text,boolean,integer)', false, false, true),
  ('public.service_claim_meta_booking_diagnostic_delivery(uuid)', false, false, true),
  ('public.service_ack_meta_booking_diagnostic_delivery(uuid,uuid,boolean,boolean,text)', false, false, true),

  -- Stored enquiry JPEG, exact actor read and backend-only derivative custody.
  ('public.service_prepare_enquiry_derivative(uuid,uuid)', false, false, true),
  ('public.service_prepare_new_enquiry_derivative(uuid,uuid,timestamptz)', false, false, true),
  ('crm_private.reserve_enquiry_derivative(jsonb,jsonb,text,integer)', false, false, false),
  ('crm_private.finalize_enquiry_derivative(jsonb,jsonb,text,integer)', false, false, false),
  ('public.service_prepare_completed_enquiry_derivative(uuid,uuid,uuid,text)', false, false, true),
  ('public.service_reserve_enquiry_derivative(uuid,uuid,jsonb,text,integer)', false, false, true),
  ('public.service_reserve_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer)', false, false, true),
  ('public.service_finalize_enquiry_derivative(uuid,uuid,jsonb,text,integer)', false, false, true),
  ('public.service_finalize_completed_enquiry_derivative(uuid,uuid,uuid,text,jsonb,text,integer)', false, false, true),
  -- 045 hides all gpt_* authenticated grants until 1835 restores the migrated surface.
  ('public.gpt_resolve_stored_enquiry_derivative(text,uuid,uuid)', false, false, false),
  ('crm_private.stored_enquiry_derivative_readable(text)', false, true, false),
  ('public.service_claim_enquiry_derivative_cleanup(text,text)', false, false, true),
  ('public.service_confirm_enquiry_derivative_cleanup(text,text)', false, false, true),
  ('public.service_pick_enquiry_derivative_cleanup()', false, false, true),
  ('public.service_verify_enquiry_derivative_cleanup(text,text,uuid,timestamp with time zone)', false, false, true),

  -- Reel insights: the Instagram connector service only.
  ('public.service_register_reel_post(uuid,text,timestamp with time zone,text,text,text)', false, false, true),
  ('public.service_record_reel_graduation(uuid,text,timestamp with time zone)', false, false, true),
  ('public.service_delete_reel_post(uuid,text)', false, false, true),
  ('public.service_claim_reel_insights(integer)', false, false, true),
  ('public.service_record_reel_insights(uuid,text,jsonb)', false, false, true),
  ('public.service_list_reel_insights(uuid)', false, false, true),
  ('public.service_register_manual_reel_observation(uuid,uuid,text,timestamp with time zone,text,text)', false, false, true),
  ('public.service_list_manual_reel_observations(uuid,uuid)', false, false, true),
  ('public.service_delete_manual_reel_observation(uuid,uuid,text)', false, false, true),

  -- Transfer proof classification is backend only; manual assignment requires finance permission.
  ('public.service_record_transfer_proof_classification(uuid,text,numeric,text,date,text,text)', false, false, true),
  ('public.service_enqueue_transfer_proof_job(uuid,timestamp with time zone)', false, false, true),
  ('public.service_claim_transfer_proof_jobs(text,integer,integer,timestamp with time zone)', false, false, true),
  ('public.service_complete_transfer_proof_job(uuid,text,text,numeric,text,date,text,boolean,text)', false, false, true),
  ('public.service_reserve_transfer_proof_inference(uuid,text,integer)', false, false, true),
  ('public.service_defer_transfer_proof_quota(uuid,text,text)', false, false, true),
  ('public.assign_transfer_proof_payment_request(uuid,uuid,text)', false, true, false),
  ('public.unlink_transfer_proof_payment_request(uuid,text)', false, true, false),
  ('public.reject_transfer_proof(uuid,text)', false, true, false),

  -- Inbound history queue: only the verified Gmail backend can lease,
  -- commit a page or record a gap. Browser roles must never execute these.
  ('public.service_claim_muse_gmail_page(uuid,text,text)', false, false, true),
  ('public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)', false, false, true),
  ('public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)', false, false, true),
  ('public.service_record_whatsapp_media_caption(uuid,text,text,text,text,text,text)', false, false, true),
  ('public.service_record_whatsapp_reaction(uuid,text,text,text,timestamptz,text,text,text)', false, false, true),

  -- Inbound review counts are authenticated and artist-authorized; Meta capture is backend only.
  ('public.get_muse_inbound_review_snapshot(uuid)', false, true, false),
  ('public.get_muse_inbound_review_snapshot(uuid,text,text)', false, true, false),
  ('crm_private.muse_inbound_review_snapshot(uuid)', false, true, false),
  ('crm_private.muse_inbound_review_snapshot(uuid,text,text)', false, true, false),
  ('public.service_capture_muse_meta_refs(uuid,text,integer)', false, false, true),

  -- Dormant Google Contacts generation, recovery and durable send RPCs.
  -- No browser access. Private implementation helpers remain uncallable.
  ('public.claim_google_contacts_recovery_checks(integer)', false, false, true),
  ('public.complete_google_contact_send(uuid,text,text,text,uuid,timestamp with time zone,uuid,text)', false, false, true),
  ('public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamp with time zone,uuid,uuid)', false, false, true),
  ('public.fail_google_contact_send(uuid,text,text,text,uuid,timestamp with time zone,text)', false, false, true),
  ('public.finish_google_contact_send(uuid,text,text,text,uuid,timestamp with time zone,uuid,text)', false, false, true),
  ('public.inspect_google_contacts_oauth_connection(uuid,text)', false, false, true),
  ('public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamp with time zone,boolean)', false, false, true),
  ('public.read_google_contacts_oauth_binding(uuid,text,text,uuid)', false, false, true),
  ('public.record_google_contacts_recovery_check_failure(uuid,uuid,text)', false, false, true),
  ('public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamp with time zone,timestamp with time zone)', false, false, true),
  ('public.register_google_contacts_oauth_generation(uuid,text,text,timestamp with time zone,uuid,uuid)', false, false, true),

  -- M08 Muse admission and read-only reconciliation are CRM Worker only.
  ('crm_private.muse_m08_transaction(text,text,jsonb,jsonb,jsonb)', false, false, true),
  ('public.service_muse_m08_admit(text,jsonb,jsonb,jsonb)', false, false, true),
  ('public.service_muse_m08_reconcile(text,jsonb,jsonb)', false, false, true),

  -- Browser check-in cancellation is dormant: no API role until activation.
  ('public.manage_scheduled_checkin_cancellation(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)', false, false, false),

  -- Private helpers required by RLS; crm_private is not a PostgREST schema.
  ('crm_private.jwt_role()', false, true, true),
  ('crm_private.is_service_backend()', false, true, true),
  ('crm_private.no_active_owner()', false, true, true),
  -- The communication-media storage read policy asks it about one object.
  ('crm_private.communication_media_object_readable(text)', false, true, true);

select is(
  (select string_agg(format('%s [anon=%s, authenticated=%s, service=%s]', e.signature,
      has_function_privilege('anon', e.signature, 'EXECUTE'),
      has_function_privilege('authenticated', e.signature, 'EXECUTE'),
      has_function_privilege('service_role', e.signature, 'EXECUTE')), E'\n' order by e.signature)
   from expected_function_acl e
   where (has_function_privilege('anon', e.signature, 'EXECUTE'),
          has_function_privilege('authenticated', e.signature, 'EXECUTE'),
          has_function_privilege('service_role', e.signature, 'EXECUTE'))
         is distinct from (e.anon_allowed, e.authenticated_allowed, e.service_role_allowed)),
  null::text,
  'every intentionally callable function has exactly its documented API-role grants'
);

select is(
  (select count(*)::int
   from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'crm_private')
     and (
       has_function_privilege('anon', p.oid, 'EXECUTE')
       or has_function_privilege('authenticated', p.oid, 'EXECUTE')
       or has_function_privilege('service_role', p.oid, 'EXECUTE')
     )
     and not exists (
       select 1
       from expected_function_acl e
       where to_regprocedure(e.signature) = p.oid
     )),
  0,
  'no public or crm_private function outside the explicit allow-list is callable by an API role'
);

drop function crm_private.default_acl_probe();
drop function public.default_acl_probe();
drop table public.default_acl_probe;

-- ---------------------------------------------------------------------------
-- RLS is enabled AND forced everywhere
-- ---------------------------------------------------------------------------

select ok(
  (select bool_and(relrowsecurity and relforcerowsecurity)
   from pg_class
   where relnamespace = 'public'::regnamespace
     and relkind = 'r'
     and relname in (
       'profiles', 'clients', 'enquiries', 'enquiry_files', 'projects',
       'project_files', 'sessions', 'activity_log', 'internal_notes',
       'email_messages', 'follow_ups', 'integration_outbox', 'enquiry_ai_jobs',
       'enquiry_status_transitions', 'system_settings', 'retention_holds',
       'artist_availability_blocks',
       'artist_scheduling_preferences', 'artist_schedule_overrides',
       'capability_registry', 'workspaces', 'workspace_memberships',
       'workspace_integrations', 'integration_assignments',
       'artist_integration_routes', 'notifications', 'notification_preferences',
       'automation_trigger_catalog', 'automation_events', 'automation_rules',
       'automation_jobs', 'automation_kill_switches',
       'message_template_purposes', 'message_template_variables',
       'message_templates', 'client_marketing_consent',
       'communication_suppressions',
       'invoices', 'invoice_line_items', 'credit_notes',
      'monzo_recorded_receipt_links', 'visit_outcomes', 'visit_outcome_revisions', 'review_requests',
      'communication_transfer_proofs')),
  'every CRM table has row level security enabled and forced'
);

select * from finish(true);
rollback;
