-- 403_resend_crm_correspondence.sql
--
-- Resend transport for Vladimir's CRM correspondence: route switch, atomic
-- reservation under the Gmail outbox lease, terminal receipts, legacy
-- claim/ack exclusion, stale-reservation expiry, Gmail copy binding and
-- artist/ACL boundaries. Synthetic rollback-only clients; no network.
begin;
select no_plan();

-- ACL: every new RPC is backend-only; ledger tables are private.
select ok(bool_and(has_function_privilege('service_role',f,'EXECUTE')
  and not has_function_privilege('authenticated',f,'EXECUTE')
  and not has_function_privilege('anon',f,'EXECUTE')),
  'Resend RPCs are executable by service_role only')
from unnest(array[
  'public.service_reserve_resend_correspondence(uuid,text,text,text,uuid,text)',
  'public.service_record_resend_correspondence(uuid,text,text,text,uuid)',
  'public.service_expire_resend_correspondence_reservations()',
  'public.service_list_resend_copy_checks()',
  'public.service_record_resend_mailbox_copy(uuid,text,text,text)',
  'public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz)']) f;
select ok(not bool_or(has_table_privilege(r,'crm_private.'||t,p)),
  'no API role can touch Resend ledger tables directly')
from unnest(array['anon','authenticated','service_role']) r,
     unnest(array['resend_correspondence_routes','resend_correspondence_attempts','resend_correspondence_events','resend_correspondence_delivery_state']) t,
     unnest(array['SELECT','INSERT','UPDATE','DELETE']) p;
select is((select count(*)::integer from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='crm_private' and c.relname in ('resend_correspondence_routes','resend_correspondence_attempts','resend_correspondence_events')
  and c.relrowsecurity),3,'RLS is enabled on all Resend tables');
select ok((select mode in ('off','live') or (mode='test' and cardinality(test_recipient_sha256)=1)
  from crm_private.resend_correspondence_routes where artist_id='a1111111-1111-4111-8111-111111111111'),
  'the route ships off, as a single-recipient owner test, or live for Vladimir only');
select is((select count(*)::integer from crm_private.resend_correspondence_routes),1,'Vladimir is the only Resend route');
select throws_ok($$insert into crm_private.resend_correspondence_routes(artist_id,integration_key,mailbox_email,mode)
  values ('a2222222-2222-4222-8222-222222222222','google_gmail_kristina',(select mailbox_email from crm_private.resend_correspondence_routes limit 1),'live')$$,
  '23514',null,'Kristina cannot be given a Resend route');

-- Fixtures.
insert into auth.users (id, email) values ('f4031111-1111-4111-8111-111111111111','resend-owner@example.test');
insert into public.profiles (id, email, display_name, role, is_active) values
  ('f4031111-1111-4111-8111-111111111111','resend-owner@example.test','Resend Owner','owner',true);
insert into public.clients (id, full_name, email) values
  ('f4032222-2222-4222-8222-222222222222','Resend Test Client','resend-client@example.test'),
  ('f4032222-2222-4222-8222-222222222223','Resend Other Client','resend-other@example.test'),
  ('f4032222-2222-4222-8222-222222222224','Kristina Client','resend-kristina@example.test');
insert into public.enquiries (id, client_id, artist_id, reference_number, idempotency_key, intake_fingerprint, status,
  intake_state, submitted_full_name, submitted_email, privacy_notice_version, privacy_acknowledged_at)
select gen_random_uuid(), c.id, a.id, 'PENDING', gen_random_uuid(), repeat('f',64), 'accepted', 'complete', c.full_name, c.email,
  '2026-08-05', now()
from public.clients c join (values ('f4032222-2222-4222-8222-222222222222'::uuid,'a1111111-1111-4111-8111-111111111111'::uuid),
  ('f4032222-2222-4222-8222-222222222223','a1111111-1111-4111-8111-111111111111'),
  ('f4032222-2222-4222-8222-222222222224','a2222222-2222-4222-8222-222222222222')) a(client_id,id) on a.client_id=c.id;

create temporary table resend_fixture(name text primary key, email_id uuid, outbox_id uuid, client_id uuid, artist_id uuid);
grant select on resend_fixture to public;
create function pg_temp.queue_email(p_name text, p_client uuid, p_to text, p_artist uuid default 'a1111111-1111-4111-8111-111111111111')
returns void language plpgsql as $$
declare e uuid := gen_random_uuid(); o uuid := gen_random_uuid(); q uuid;
begin
  select id into q from public.enquiries where client_id=p_client and artist_id=p_artist;
  insert into public.email_messages (id, artist_id, client_id, enquiry_id, status, to_email, subject, body, created_by_kind, approved_by, approved_at)
  values (e, p_artist, p_client, q, 'approved', p_to, 'Resend '||p_name, 'Body '||p_name, 'human',
    'f4031111-1111-4111-8111-111111111111', now());
  insert into public.integration_outbox (id, artist_id, kind, dedupe_key, status, client_id, enquiry_id, email_message_id)
  values (o, p_artist, 'approved_email', 'email:approved:'||e, 'pending', p_client, q, e);
  insert into resend_fixture values (p_name, e, o, p_client, p_artist);
end $$;

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select lives_ok($$select public.service_set_gmail_integration('a1111111-1111-4111-8111-111111111111',
  'google_gmail_vladimir','vvetrov41@gmail.com',
  array['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.send']::text[])$$,
  'Vladimir has his Gmail route');
reset role;
select pg_temp.queue_email('off', 'f4032222-2222-4222-8222-222222222222', 'resend-client@example.test');

-- Off: routed=false, legacy Gmail path keeps the job. The shipped route may
-- already be live, so switch it off explicitly for this scenario.
update crm_private.resend_correspondence_routes set mode='off', test_recipient_sha256='{}';
set local role service_role;
select is((select count(*)::integer from public.claim_email_outbox('resend-worker',20,120)),1,'Gmail claim leases the job');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='off'),
  'resend-worker',repeat('a',64),'Resend off')->>'routed','false','route off keeps Gmail');
select throws_ok($$select public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='off'),
  'other-worker',repeat('a',64),'Resend off')$$,'42501',null,'another worker cannot reserve a foreign lease');
reset role;

-- Test route: only allow-listed recipients use Resend.
update crm_private.resend_correspondence_routes set mode='test', test_recipient_sha256=array[encode(sha256(convert_to('resend-client@example.test','UTF8')),'hex')];
select pg_temp.queue_email('test', 'f4032222-2222-4222-8222-222222222222', 'resend-client@example.test');
select pg_temp.queue_email('notlisted', 'f4032222-2222-4222-8222-222222222223', 'resend-other@example.test');
set local role service_role;
select is((select count(*)::integer from public.claim_email_outbox('resend-worker',20,120)),2,'both new jobs are leased');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='notlisted'),
  'resend-worker',repeat('a',64),'Resend notlisted')->>'routed','false','test route ignores a non allow-listed client');
select throws_ok($$select public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('b',64),'Changed subject')$$,'42501',null,'subject must match the approved message');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('b',64),'Resend test')->>'reserved','true','allow-listed recipient is reserved');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('b',64),'Resend test')->>'reserved','false','a repeated reservation can never dispatch twice');
select throws_ok($$select public.record_email_outbox_result((select outbox_id from resend_fixture where name='test'),
  'resend-worker',true,'gmail_message_id',null)$$,'42501',null,'legacy Gmail ack refuses a reserved job');
select throws_ok($$select public.record_email_outbox_result((select outbox_id from resend_fixture where name='test'),
  'resend-worker',false,null,'gmail_api_error')$$,'42501',null,'legacy Gmail failure cannot requeue a reserved job');
select throws_ok($$select public.service_record_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('c',64),'accepted','11111111-1111-4111-8111-111111111111')$$,'42501',null,'receipt must match the reserved payload');
select is(public.service_record_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('b',64),'accepted','11111111-1111-4111-8111-111111111111')->>'changed','true','accepted receipt is recorded');
select is(public.service_record_resend_correspondence((select outbox_id from resend_fixture where name='test'),
  'resend-worker',repeat('b',64),'accepted','11111111-1111-4111-8111-111111111111')->>'changed','false','receipt replay is idempotent');
reset role;
select is((select status::text||'/'||provider||'/'||provider_message_id from public.email_messages where id=(select email_id from resend_fixture where name='test')),
  'sent/resend/11111111-1111-4111-8111-111111111111','CRM history shows a Resend send, not a Gmail ID');
select is((select status::text from public.integration_outbox where id=(select outbox_id from resend_fixture where name='test')),'succeeded','outbox succeeded');

-- Live: a later Gmail lease expiry can never reclaim the Resend job.
update public.integration_outbox set status='leased', leased_by='stale-worker', leased_at=now()-interval '5 minutes', lease_expires_at=now()-interval '1 minute'
 where id=(select outbox_id from resend_fixture where name='test');
set local role service_role;
select is((select count(*)::integer from public.claim_email_outbox('resend-worker',20,120) c
  where c.outbox_id=(select outbox_id from resend_fixture where name='test')),0,'legacy claim excludes reserved jobs');
reset role;
update public.integration_outbox set status='succeeded', leased_by=null, leased_at=null, lease_expires_at=null
 where id=(select outbox_id from resend_fixture where name='test');

update crm_private.resend_correspondence_routes set mode='live', test_recipient_sha256='{}';
select pg_temp.queue_email('live', 'f4032222-2222-4222-8222-222222222223', 'resend-other@example.test');
select pg_temp.queue_email('rejected', 'f4032222-2222-4222-8222-222222222223', 'resend-other@example.test');
select pg_temp.queue_email('stale', 'f4032222-2222-4222-8222-222222222223', 'resend-other@example.test');
select pg_temp.queue_email('kristina', 'f4032222-2222-4222-8222-222222222224', 'resend-kristina@example.test', 'a2222222-2222-4222-8222-222222222222');
set local role service_role;
select ok((select count(*) from public.claim_email_outbox('live-worker',20,120))>=3,'live jobs are leased');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='live'),
  'live-worker',repeat('d',64),'Resend live')->>'mode','live','live route reserves any of Vladimir''s clients');
select is(public.service_record_resend_correspondence((select outbox_id from resend_fixture where name='live'),
  'live-worker',repeat('d',64),'accepted','22222222-2222-4222-8222-222222222222')->>'state','accepted','live send accepted');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='rejected'),
  'live-worker',repeat('e',64),'Resend rejected')->>'reserved','true','second live job reserved');
select is(public.service_record_resend_correspondence((select outbox_id from resend_fixture where name='rejected'),
  'live-worker',repeat('e',64),'rejected',null)->>'state','rejected','rejection is recorded');
select is(public.service_reserve_resend_correspondence((select outbox_id from resend_fixture where name='stale'),
  'live-worker',repeat('f',64),'Resend stale')->>'reserved','true','stale job reserved');
reset role;
select is((select status::text||'/'||last_error_code from public.integration_outbox where id=(select outbox_id from resend_fixture where name='rejected')),
  'dead/resend_correspondence_rejected','a provider rejection is terminal, no Gmail retry');
select is((select status::text from public.email_messages where id=(select email_id from resend_fixture where name='rejected')),'failed','rejected message shows failed');
select ok(not exists(select 1 from crm_private.resend_correspondence_attempts a join resend_fixture f on f.outbox_id=a.outbox_id where f.name='kristina'),
  'Kristina''s jobs never enter the Resend ledger');

-- Abandoned reservation: uncertain, terminal, never resent.
update crm_private.resend_correspondence_attempts set prepared_at=now()-interval '11 minutes'
 where outbox_id=(select outbox_id from resend_fixture where name='stale');
update public.integration_outbox set lease_expires_at=now()-interval '1 minute'
 where id=(select outbox_id from resend_fixture where name='stale');
set local role service_role;
select is(public.service_expire_resend_correspondence_reservations(),1,'one abandoned reservation expires');
select is(public.service_expire_resend_correspondence_reservations(),0,'expiry is idempotent');
reset role;
select is((select status::text||'/'||last_error_code from public.integration_outbox where id=(select outbox_id from resend_fixture where name='stale')),
  'dead/resend_correspondence_uncertain','uncertain outcome is terminal');

-- Gmail mailbox copy binding.
set local role service_role;
select is(jsonb_array_length(public.service_list_resend_copy_checks()),2,'accepted messages await their mailbox copy');
select is(public.service_record_resend_mailbox_copy((select email_id from resend_fixture where name='live'),null,null,null)->>'recorded',
  'false','a missing copy only records the check');
select throws_ok($$select public.service_record_resend_mailbox_copy((select email_id from resend_fixture where name='live'),'gmailcopy1','thread1',null)$$,
  '22023',null,'a copy needs its RFC Message-ID');
select throws_ok($$select public.service_record_resend_mailbox_copy((select email_id from resend_fixture where name='rejected'),'gmailcopy2','thread2','<x@resend.dev>')$$,
  '42501',null,'a rejected message has no copy to bind');
select is(public.service_record_resend_mailbox_copy((select email_id from resend_fixture where name='test'),'gmailcopy3','thread3','<copy3@resend.dev>')->>'changed',
  'true','the Gmail copy is bound');
select throws_ok($$select public.service_record_resend_mailbox_copy((select email_id from resend_fixture where name='test'),'gmailcopy4','thread3','<copy3@resend.dev>')$$,
  '23514',null,'a different copy cannot overwrite the binding');
select is(jsonb_array_length(public.service_list_resend_copy_checks()),0,'checked and bound messages are not listed again immediately');
reset role;
select is((select copy_gmail_message_id||'/'||rfc_message_id from crm_private.resend_correspondence_attempts
  where outbox_id=(select outbox_id from resend_fixture where name='test')),'gmailcopy3/<copy3@resend.dev>','real Gmail and RFC identifiers stored');

-- Non-service callers are refused.
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select throws_ok($$select public.service_list_resend_copy_checks()$$,'42501',null,'browser JWT cannot list Resend checks');

select set_config('request.jwt.claims','{"role":"service_role"}',true);
set local role service_role;
select is(public.service_record_resend_delivery_event('msg_delivery_one','11111111-1111-4111-8111-111111111111','email.delivered','info@vishartattoo.com',array['resend-client@example.test'],'<copy3@resend.dev>',now()),'recorded','delivery is bound to exact receipt');
select is(public.service_record_resend_delivery_event('msg_delivery_one','11111111-1111-4111-8111-111111111111','email.delivered','info@vishartattoo.com',array['resend-client@example.test'],'<copy3@resend.dev>',now()),'duplicate','signed replay is idempotent');
select is(public.service_record_resend_delivery_event('msg_wrong_sender','11111111-1111-4111-8111-111111111111','email.bounced','stranger@example.test',array['resend-client@example.test'],null,now()),'ignored','wrong sender cannot change delivery');
select is(public.service_record_resend_delivery_event('msg_wrong_rcpt','11111111-1111-4111-8111-111111111111','email.bounced','info@vishartattoo.com',array['resend-other@example.test'],null,now()),'ignored','wrong recipient cannot change delivery');
select is(public.service_record_resend_delivery_event('msg_wrong_rfc','11111111-1111-4111-8111-111111111111','email.bounced','info@vishartattoo.com',array['resend-client@example.test'],'<wrong@resend.dev>',now()),'ignored','wrong RFC id cannot change delivery');
select is(public.service_record_resend_delivery_event('msg_unrelated','99999999-9999-4999-8999-999999999999','email.delivered','info@vishartattoo.com',array['guide@example.test'],null,now()),'ignored','unrelated marketing receipt not retained');
select is(public.service_record_resend_delivery_event('msg_old_sent','11111111-1111-4111-8111-111111111111','email.sent','info@vishartattoo.com',array['resend-client@example.test'],null,now()-interval '1 minute'),'recorded','late sent event is accepted');
reset role;
select is((select provider_delivery_status from public.email_messages where id=(select email_id from resend_fixture where name='test')),'delivered','late sent cannot regress delivery');
set local role service_role;
select is(public.service_record_resend_delivery_event('msg_bounced_one','11111111-1111-4111-8111-111111111111','email.bounced','info@vishartattoo.com',array['resend-client@example.test'],null,now()),'recorded','negative event retained');
reset role;
select is((select provider_delivery_status from public.email_messages where id=(select email_id from resend_fixture where name='test')),'bounced','negative event takes precedence');
select is((select status::text from public.integration_outbox where id=(select outbox_id from resend_fixture where name='test')),'succeeded','webhook never requeues accepted send');
select is((select count(*)::integer from crm_private.resend_correspondence_events),3,'only matching unique events retained');
select ok(not has_function_privilege('authenticated','public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz)','EXECUTE') and not has_function_privilege('anon','public.service_record_resend_delivery_event(text,uuid,text,text,text[],text,timestamptz)','EXECUTE'),'browser and anon cannot write delivery events');

select * from finish();
rollback;
