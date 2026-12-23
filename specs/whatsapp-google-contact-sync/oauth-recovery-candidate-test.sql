-- Run ONLY on a disposable local database reset to the canonical schema.
-- psql -X -v ON_ERROR_STOP=1 -f specs/whatsapp-google-contact-sync/oauth-recovery-candidate-test.sql
begin;
\ir oauth-recovery-candidate.sql
select plan(58);
select ok(not has_function_privilege('authenticated',
 'public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)','EXECUTE'),
 'browser cannot recover contacts');
select ok(has_function_privilege('service_role',
 'public.recover_google_contacts_after_oauth(uuid,text,text,uuid,timestamptz,timestamptz)','EXECUTE'),
 'backend can recover contacts');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-recovery@example.test','{"google_contacts_sync":false,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619999-9999-4999-8999-999999999999','Synthetic Recovery Fixture','+447700900999',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
values ('e6199999-9999-4999-8999-999999999999','ca619999-9999-4999-8999-999999999999','ENQ-2099-9699',
 '96999999-9999-4999-8999-999999999999',repeat('a',64),false,'Synthetic Recovery Fixture','fixture@example.test',
 '+447700900999','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select is((select count(*)::integer from public.integration_outbox
 where kind='google_contact_create' and client_id='ca619999-9999-4999-8999-999999999999'),0,'disabled integration does not enqueue');
-- Insert an older terminal row directly as a fixture while the capability is
-- disabled. All normal insert constraints/triggers remain active. This avoids
-- transaction-stable now() overwriting the simulated failure time on UPDATE.
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create',
 'google_contact_create:a1111111-1111-4111-8111-111111111111:ca619999-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619999-9999-4999-8999-999999999999"}',
 'ca619999-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',
 1,8,'calendar_oauth_expired',now()-interval '1 day',now()-interval '1 day');
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619998-9999-4999-8999-999999999999','Synthetic Negative Recovery Fixture','+447700900998',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
values ('e6199998-9999-4999-8999-999999999999','ca619998-9999-4999-8999-999999999999','ENQ-2099-9698','96999998-9999-4999-8999-999999999999',repeat('b',64),false,'Synthetic Negative Recovery Fixture',
 'negative-recovery@example.test','+447700900998','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create','google_contact_create:a1111111-1111-4111-8111-111111111111:ca619998-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619998-9999-4999-8999-999999999999"}','ca619998-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',1,8,
 'google_contacts_permission_denied',now()-interval '1 day',now()-interval '1 day');
insert into public.clients(id,full_name,phone,workspace_id)
values ('ca619997-9999-4999-8999-999999999999','Synthetic Negative Recovery Fixture','+447700900997',
 (select workspace_id from public.artists where id='a1111111-1111-4111-8111-111111111111'));
insert into public.integration_outbox(kind,dedupe_key,status,payload,client_id,artist_id,
 attempt_count,max_attempts,last_error_code,created_at,updated_at)
values ('google_contact_create','google_contact_create:a1111111-1111-4111-8111-111111111111:ca619997-9999-4999-8999-999999999999',
 'dead','{"client_id":"ca619997-9999-4999-8999-999999999999"}','ca619997-9999-4999-8999-999999999999','a1111111-1111-4111-8111-111111111111',1,8,
 'calendar_oauth_expired',now()-interval '1 day',now()-interval '1 day');
update public.artist_integrations
set configuration=jsonb_set(configuration,'{google_contacts_sync}','true'::jsonb)
where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_key='google_calendar_vladimir';
create temp table recovery_fixture as
select o.id as job_id, i.updated_at as binding, clock_timestamp() as verified, o.dedupe_key
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.client_id='ca619999-9999-4999-8999-999999999999'
 and o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir';
select ok(not has_function_privilege('authenticated','public.register_google_contacts_oauth_generation(uuid,text,text,timestamptz,uuid,uuid)','EXECUTE'),'browser cannot register generation');
select ok(not has_function_privilege('authenticated','public.read_google_contacts_oauth_binding(uuid,text,text,uuid)','EXECUTE'),'browser cannot read backend binding');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d1111111-1111-4111-8111-111111111111')->>'changed','true','register first generation');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d1111111-1111-4111-8111-111111111111')->>'changed','false','same registration is idempotent');
select is(public.read_google_contacts_oauth_binding(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111')->>'generation','d1111111-1111-4111-8111-111111111111','read exact current binding');
select throws_ok($q$select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),null,'d2222222-2222-4222-8222-222222222222')$q$,'55000','Google Contacts generation CAS rejected','stale CAS cannot rotate generation');
-- Synthetic historical lineage for the preexisting recovery assertions.
update crm_private.google_contacts_oauth_generations
 set recovery_not_before=now()-interval '2 days' where generation='d1111111-1111-4111-8111-111111111111';
select ok((select updated_at < (select binding from recovery_fixture)
 from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'fixture failure predates verified binding');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','wrong@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture))$q$,
 '55000','Google Contacts recovery binding changed or disabled','wrong account fails closed');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),clock_timestamp()-interval '10 minutes')$q$,
 '22023','Google Contacts recovery proof is invalid or stale','stale proof rejected');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture)),1,
 'fresh verified same-account binding restores exactly one eligible old failure');
select is((select status::text from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'pending','existing job restored');
select is((select attempt_count from public.integration_outbox where id=(select job_id from recovery_fixture)),
 0,'fresh grant starts a new bounded attempt budget');
select is((select last_error_code from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'calendar_oauth_expired','unresolved diagnostic retained until provider disposition');
select is((select dedupe_key from public.integration_outbox where id=(select job_id from recovery_fixture)),
 (select dedupe_key from recovery_fixture),'original row and dedupe key preserved');
select is((select status::text from public.integration_outbox where client_id='ca619998-9999-4999-8999-999999999999' and kind='google_contact_create'),
 'dead','permanent provider denial is not recovered');
select is((select status::text from public.integration_outbox where client_id='ca619997-9999-4999-8999-999999999999' and kind='google_contact_create'),
 'dead','ineligible client is not recovered');
-- A transaction-stable now() precedes the recovery clock_timestamp(). Set the
-- fixture due explicitly to simulate the next scheduler transaction.
update public.integration_outbox set next_attempt_at=now()
where id=(select job_id from recovery_fixture);
select is((select job_valid from public.claim_google_contact_outbox('google-contacts-recovery-test',20,120)
 where outbox_id=(select job_id from recovery_fixture)),true,'normal claim validates restored job');
select is(public.record_google_contact_outbox_result((select job_id from recovery_fixture),
 'google-contacts-recovery-test',false,null,'google_contacts_provider_unavailable')->>'status',
 'failed','real acknowledgement schedules temporary failure for retry');
select ok((select next_attempt_at > now() from public.integration_outbox
 where id=(select job_id from recovery_fixture)),'temporary failure backs off');
update public.integration_outbox set next_attempt_at=now()
where id=(select job_id from recovery_fixture);
select is((select job_valid from public.claim_google_contact_outbox('google-contacts-recovery-test',20,120)
 where outbox_id=(select job_id from recovery_fixture)),true,'due retry claims the same row');
select is(public.record_google_contact_outbox_result((select job_id from recovery_fixture),
 'google-contacts-recovery-test',false,null,'calendar_oauth_expired')->>'status',
 'dead','revoked authorization remains terminal pending new proof');
-- A renewed failure after the receipt must not be reopened by a repeated call.
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd1111111-1111-4111-8111-111111111111', (select binding from recovery_fixture),(select verified from recovery_fixture)),0,'same receipt cannot replay');
select is((select status::text from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'dead','new failure remains intact');
select is(public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),'d1111111-1111-4111-8111-111111111111','d2222222-2222-4222-8222-222222222222')->>'changed','true','valid CAS rotates generation');
select throws_ok($q$select public.read_google_contacts_oauth_binding(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111')$q$,
 '55000','Google Contacts generation binding changed','retired generation cannot read binding');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d1111111-1111-4111-8111-111111111111',
 (select binding from recovery_fixture),(select verified from recovery_fixture))$q$,
 '55000','Google Contacts generation binding changed','retired generation cannot recover');
select throws_ok($q$select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),'d2222222-2222-4222-8222-222222222222','d1111111-1111-4111-8111-111111111111')$q$,
 '55000','Google Contacts generation CAS rejected','retired generation cannot be reused');
select ok(not has_function_privilege('authenticated','public.connect_google_contacts_oauth_generation(uuid,text,text,uuid,timestamptz,uuid,uuid)','EXECUTE'),'browser cannot commit OAuth generation');
create temp table prior_connection as select public.inspect_google_contacts_oauth_connection(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir') as state;
select is((select state->>'generation' from prior_connection),'d2222222-2222-4222-8222-222222222222','inspect returns exact previous generation');
select throws_ok($q$select public.connect_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select (state->>'integrationId')::uuid from prior_connection),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),
 'd1111111-1111-4111-8111-111111111111','d5555555-5555-4555-8555-555555555555')$q$,'55000','Google Contacts connection CAS rejected','stale callback cannot change metadata');
select is(public.connect_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select (state->>'integrationId')::uuid from prior_connection),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),
 'd2222222-2222-4222-8222-222222222222','d5555555-5555-4555-8555-555555555555')->>'generation','d5555555-5555-4555-8555-555555555555','metadata and new generation committed together');
select is((select recovery_not_before from crm_private.google_contacts_oauth_generations where generation='d5555555-5555-4555-8555-555555555555'),
 (select (state->>'bindingUpdatedAt')::timestamptz from prior_connection),'same-account history is bounded by prior binding');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test','d5555555-5555-4555-8555-555555555555',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 clock_timestamp()),0,'old backlog outside verified previous binding cannot reopen');
select ok(not has_function_privilege('authenticated','public.claim_google_contacts_recovery_checks(integer)','EXECUTE'),'browser cannot claim recovery check');
select ok(not has_function_privilege('authenticated','public.record_google_contacts_recovery_check_failure(uuid,uuid,text)','EXECUTE'),'browser cannot record recovery failure');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'verified receipt excludes current binding from retry');
select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 'd5555555-5555-4555-8555-555555555555','d6666666-6666-4666-8666-666666666666');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
create temp table retry_claim as select public.claim_google_contacts_recovery_checks(2) as claims;
select is(jsonb_array_length((select claims from retry_claim)),1,'unverified current grant is claimed once');
select is((select claims->0->>'generation' from retry_claim),'d6666666-6666-4666-8666-666666666666','retired generations excluded');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'overlapping claim cannot reclaim before due');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666','d7777777-7777-4777-8777-777777777777','temporary'),false,'wrong attempt cannot change result');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666',
 (select (claims->0->>'attemptId')::uuid from retry_claim),'temporary'),true,'temporary failure recorded');
select is((select recovery_error from crm_private.google_contacts_oauth_generations where generation='d6666666-6666-4666-8666-666666666666'),'temporary','safe failure category persisted');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
create temp table retry_second as select public.claim_google_contacts_recovery_checks(2) as claims;
select is((select (claims->0->>'attemptCount')::integer from retry_second),2,'due retry consumes next bounded attempt');
select is(public.record_google_contacts_recovery_check_failure('d6666666-6666-4666-8666-666666666666',
 (select (claims->0->>'attemptId')::uuid from retry_second),'authorization'),true,'revoked grant requires new consent');
update crm_private.google_contacts_oauth_generations set recovery_next_attempt_at=clock_timestamp()-interval '1 second' where generation='d6666666-6666-4666-8666-666666666666';
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'authorization failure is not retried automatically');

-- Simulate a crash/lost acknowledgement after the last allowed scheduled claim.
select public.register_google_contacts_oauth_generation(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 'd6666666-6666-4666-8666-666666666666','d8888888-8888-4888-8888-888888888888');
update crm_private.google_contacts_oauth_generations
 set recovery_attempt_count=7,recovery_next_attempt_at=clock_timestamp()-interval '1 second'
 where generation='d8888888-8888-4888-8888-888888888888';
create temp table final_probe as select public.claim_google_contacts_recovery_checks(2)->0 as result;
select is((select (result->>'attemptCount')::integer from final_probe),8,'last scheduled claim consumes attempt eight');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'final attempt not reclaimed before due');
select is((select recovery_terminal from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),false,'final attempt is not prematurely terminal');
update crm_private.google_contacts_oauth_generations
 set recovery_next_attempt_at=clock_timestamp()-interval '1 second'
 where generation='d8888888-8888-4888-8888-888888888888';
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'final expiry does not claim a ninth attempt');
select is((select recovery_error from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'exhausted','final expiry records actionable status');
select ok((select recovery_terminal and recovery_attempt_id is null
 from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'exhaustion settles unacknowledged attempt');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 'd8888888-8888-4888-8888-888888888888',
 (select updated_at from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111' and integration_key='google_calendar_vladimir'),
 clock_timestamp()),0,'fresh positive proof can settle exhausted binding without old backlog');
select ok((select not recovery_terminal and recovery_attempt_id is null and recovery_error is null
 from crm_private.google_contacts_oauth_generations where generation='d8888888-8888-4888-8888-888888888888'),'positive receipt supersedes exhaustion diagnostics');
select is(public.record_google_contacts_recovery_check_failure('d8888888-8888-4888-8888-888888888888',
 (select (result->>'attemptId')::uuid from final_probe),'temporary'),false,'late failure cannot clobber receipt');
select is(jsonb_array_length(public.claim_google_contacts_recovery_checks(2)),0,'verified receipt prevents new claims after exhaustion');
select * from finish();
rollback;
