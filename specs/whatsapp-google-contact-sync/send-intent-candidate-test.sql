-- Run in the disposable database only.
begin;
\ir oauth-recovery-candidate.sql
\ir send-intent-candidate.sql
select plan(32);
select ok(not has_function_privilege('authenticated','public.prepare_google_contact_send(uuid,text,text,text,uuid,timestamptz,boolean)','EXECUTE'),'browser cannot reserve');
select ok(not has_function_privilege('service_role','crm_private.google_contacts_intent_context(uuid,text,text,text,uuid,timestamptz)','EXECUTE'),'context helper is private');
insert into public.artist_integrations
 (artist_id,integration_type,provider,integration_key,external_account_label,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','calendar','google','google_calendar_vladimir',
 'contacts-intent@example.test','{"google_contacts_sync":true,"connection_mode":"worker_oauth","oauth_scope":"calendar.events","calendar_id":"primary","artist_slug":"vladimir"}',true)
on conflict (artist_id,integration_type,integration_key) do update
 set external_account_label=excluded.external_account_label,configuration=excluded.configuration,is_enabled=true;
insert into public.clients(id,full_name,phone,workspace_id)
select v.id, 'Synthetic Intent Fixture', '+447700901099', a.workspace_id
from (values ('ca629999-9999-4999-8999-999999999999'::uuid),('ca629998-9999-4999-8999-999999999999'::uuid)) v(id)
cross join public.artists a where a.id='a1111111-1111-4111-8111-111111111111';
insert into public.enquiries(id,client_id,reference_number,idempotency_key,intake_fingerprint,
 client_identifier_conflict,submitted_full_name,submitted_email,submitted_phone,submitted_preferred_contact,
 privacy_notice_version,privacy_acknowledged_at,artist_id)
select v.id,v.client_id,v.ref,v.key::uuid,repeat('c',64),false,'Synthetic Intent Fixture',v.email,
 '+447700901099','WhatsApp','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111'
from (values
 ('e6299999-9999-4999-8999-999999999999'::uuid,'ca629999-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9699','97999999-9999-4999-8999-999999999999','intent-a@example.test'),
 ('e6299998-9999-4999-8999-999999999999'::uuid,'ca629998-9999-4999-8999-999999999999'::uuid,'ENQ-2099-9698','97999998-9999-4999-8999-999999999999','intent-b@example.test')
) v(id,client_id,ref,key,email);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create temp table intent_fixture as select o.id,o.client_id,i.updated_at as binding
from public.integration_outbox o join public.artist_integrations i on i.artist_id=o.artist_id
where o.kind='google_contact_create' and i.integration_key='google_calendar_vladimir'
 and o.client_id in ('ca629999-9999-4999-8999-999999999999','ca629998-9999-4999-8999-999999999999');
select is((select count(*)::integer from intent_fixture),2,'two eligible jobs share phone');
select is(public.register_google_contacts_oauth_generation('a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-intent@example.test',
 (select binding from intent_fixture limit 1),null,'d3333333-3333-4333-8333-333333333333')->>'changed','true','register current OAuth generation for send fence');
-- Deterministically represent two workers with independently leased jobs.
update public.integration_outbox o set status='leased',leased_by='intent-worker-a',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999');
update public.integration_outbox o set status='leased',leased_by='intent-worker-b',leased_at=now(),lease_expires_at=clock_timestamp()+interval '2 minutes'
where o.id=(select id from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999');
create temp view intent_a as select * from intent_fixture where client_id='ca629999-9999-4999-8999-999999999999';
create temp view intent_b as select * from intent_fixture where client_id='ca629998-9999-4999-8999-999999999999';
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent lease invalid','wrong worker cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901098','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent phone changed','stale phone cannot reserve');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','wrong@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts intent binding invalid','wrong account cannot reserve');
create temp table permit_a as select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) as receipt from intent_a;
select is((select receipt->>'status' from permit_a),'reserved','first worker obtains one permit');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','lost reservation response cannot issue permit again');
select is((select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_b),'blocked','second independently leased job cannot issue POST');
select is((select public.finish_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,(select (receipt->>'intent_id')::uuid from permit_a),'definitive_rejection') from intent_a),true,'explicit rejection releases exact live reservation');
create temp table permit_b as select public.prepare_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) as receipt from intent_b;
select is((select receipt->>'status' from permit_b),'reserved','second worker may reserve after definitive rejection');
update public.integration_outbox set lease_expires_at=clock_timestamp()-interval '1 second' where id=(select id from intent_b);
select throws_ok($q$select public.finish_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,(select (receipt->>'intent_id')::uuid from permit_b),'definitive_rejection') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired worker cannot release reservation');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','intent survives expiration and negative search');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,true)->>'status' from intent_a),'existing','positive search can settle ambiguous intent');
select is((select state from crm_private.google_contacts_send_intents),'confirmed','positive observation recorded durably');
select is((select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false)->>'status' from intent_a),'blocked','confirmed contact cannot be created again');
select is(public.register_google_contacts_oauth_generation('a1111111-1111-4111-8111-111111111111','google_calendar_vladimir','contacts-intent@example.test',
 (select binding from intent_fixture limit 1),'d3333333-3333-4333-8333-333333333333','d4444444-4444-4444-8444-444444444444')->>'changed','true','rotate OAuth generation with same metadata timestamp');
select throws_ok($q$select public.prepare_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,false) from intent_a$q$,
 '55000','Google Contacts generation binding changed','old generation cannot reserve after rotation');
select ok(not has_function_privilege('authenticated','public.complete_google_contact_send(uuid,text,text,text,uuid,timestamptz,uuid,text)','EXECUTE'),'browser cannot finalize send');
select throws_ok($q$select public.complete_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,null,'existing') from intent_a$q$,
 '55000','Google Contacts generation binding changed','late success after rotation cannot acknowledge');
select is((select status::text from public.integration_outbox where id=(select id from intent_a)),'leased','stale success leaves job unchanged');
select throws_ok($q$select public.complete_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,null,'existing') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired lease cannot acknowledge positive observation');
select is((select public.complete_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,null,'existing')->>'status' from intent_a),'succeeded','current lease and positive observation complete atomically');
select is((select status::text from public.integration_outbox where id=(select id from intent_a)),'succeeded','success persisted in original job');
select is((select attempt_count from public.integration_outbox where id=(select id from intent_a)),1,'success counted once');
select ok(not has_function_privilege('authenticated','public.fail_google_contact_send(uuid,text,text,text,uuid,timestamptz,text)','EXECUTE'),'browser cannot acknowledge fenced failure');
select throws_ok($q$select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,'calendar_oauth_expired') from intent_b$q$,
 '55000','Google Contacts generation binding changed','retired grant failure cannot kill current queue');
select throws_ok($q$select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,'calendar_oauth_expired') from intent_b$q$,
 '55000','Google Contacts intent lease invalid','expired lease failure cannot kill current queue');
select is((select public.fail_google_contact_send(id,'intent-worker-a','+447700901099','contacts-intent@example.test','d3333333-3333-4333-8333-333333333333',binding,'calendar_oauth_expired')->>'status' from intent_a),'succeeded','lost success receipt is read-only');
update public.integration_outbox set lease_expires_at=clock_timestamp()+interval '2 minutes' where id=(select id from intent_b);
select is((select public.fail_google_contact_send(id,'intent-worker-b','+447700901099','contacts-intent@example.test','d4444444-4444-4444-8444-444444444444',binding,'google_contacts_create_result_unknown')->>'status' from intent_b),'failed','current failure uses existing bounded retry');
select is((select attempt_count from public.integration_outbox where id=(select id from intent_b)),1,'only valid failure consumes attempt');
select * from finish();
rollback;
