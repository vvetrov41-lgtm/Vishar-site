-- Run ONLY on a disposable local database reset to the canonical schema.
-- psql -X -v ON_ERROR_STOP=1 -f specs/whatsapp-google-contact-sync/oauth-recovery-candidate-test.sql
begin;
\ir oauth-recovery-candidate.sql
select plan(8);
select ok(not has_function_privilege('authenticated',
 'public.recover_google_contacts_after_oauth(uuid,text,text,timestamptz,timestamptz)','EXECUTE'),
 'browser cannot recover contacts');
select ok(has_function_privilege('service_role',
 'public.recover_google_contacts_after_oauth(uuid,text,text,timestamptz,timestamptz)','EXECUTE'),
 'backend can recover contacts');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-recovery@example.test','{"google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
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
 where kind='google_contact_create' and client_id='ca619999-9999-4999-8999-999999999999'),1,'fixture enqueued');
-- Same transaction has a single now(); create a binding observation later
-- than the failed row using an explicit test-only receipt timestamp. A second
-- transaction is required to prove actual temporal ordering with live triggers.
create temp table recovery_fixture as
select o.id as job_id, i.updated_at as binding, clock_timestamp() as verified
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.client_id='ca619999-9999-4999-8999-999999999999'
 and o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir';
update public.integration_outbox set status='dead',attempt_count=1,last_error_code='calendar_oauth_expired'
where id=(select job_id from recovery_fixture);
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','wrong@example.test',
 (select binding from recovery_fixture),(select verified from recovery_fixture))$q$,
 '55000','Google Contacts recovery binding changed or disabled','wrong account fails closed');
select throws_ok($q$select public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),clock_timestamp()-interval '10 minutes')$q$,
 '22023','Google Contacts recovery proof is invalid or stale','stale proof rejected');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),(select verified from recovery_fixture)),0,
 'same-transaction failure is not proven older than binding');
select is(public.recover_google_contacts_after_oauth(
 'a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-recovery@example.test',
 (select binding from recovery_fixture),(select verified from recovery_fixture)),0,'same receipt cannot replay');
select is((select status::text from public.integration_outbox where id=(select job_id from recovery_fixture)),
 'dead','unproven row remains intact');
select * from finish();
rollback;
