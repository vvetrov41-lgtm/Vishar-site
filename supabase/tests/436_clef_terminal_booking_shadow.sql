-- Mounted 504 disposable canonical PostgreSQL fixture. Synthetic data only.
begin;
select plan(1);
select set_config('request.jwt.claims','{"role":"service_role"}',true);

do $$
begin
  assert crm_private.clef_terminal_booking_text_matches('Brilliant! Happy New Year to you too. See you then 👍',
    'Yes, we’re still all set for the 14th. See you at 10:30am!', '2030-01-02T12:00:00Z','2030-01-14T10:30:00Z','Europe/London');
  assert crm_private.clef_terminal_booking_text_matches('Thanks, see you then.',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-06-14T09:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('Thanks, see you then.',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-06-14T10:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('Thanks, see you then.',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-07-14T09:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('Thanks, see you then.',
    'We are all set for the 14th.', '2030-06-02T12:00:00Z','2030-06-14T09:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('Thanks, see you then. Can you send the address?',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-06-14T09:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('I just wanted to make sure it healed well.',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-06-14T09:00:00Z','Europe/London');
  assert not crm_private.clef_terminal_booking_text_matches('Thanks, see you then.',
    'We are all set for the 14th. See you at 10am!', '2030-06-02T12:00:00Z','2030-06-14T09:00:00Z','America/New_York');
end $$;

insert into public.clients(id,full_name,email) values('f4381111-1111-4111-8111-111111111111','Synthetic terminal booking','terminal-fixture@example.test');
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}',true) on conflict do nothing;
insert into public.communication_conversations(id,artist_id,channel,client_id,link_state,integration_key,external_contact_id)
values('f4386111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','f4381111-1111-4111-8111-111111111111','linked','vladimir-production','447700900438');
insert into public.projects(id,client_id,artist_id,status,title)
values('f4382000-1111-4111-8111-111111111111','f4381111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','active','Synthetic terminal project');
insert into public.sessions(id,project_id,client_id,artist_id,appointment_type,status,start_at,end_at)
select 'f4383000-1111-4111-8111-111111111111','f4382000-1111-4111-8111-111111111111','f4381111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','tattoo_session','confirmed',slot,slot+interval '2 hours'
from (select ((now() at time zone 'Europe/London')::date+7+time '10:30') at time zone 'Europe/London' as slot) s;
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,body,provider_timestamp,provider_message_id)
values('f4387001-1111-4111-8111-111111111111','f4386111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','Older unproven synthetic turn',now()-interval '5 minutes','wamid.TERMINAL438-1'),
('f4387003-1111-4111-8111-111111111111','f4386111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','Brilliant! Happy New Year to you too. See you then 👍',now()-interval '1 minute','wamid.TERMINAL438-3');
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,body,provider_timestamp,provider_message_id)
select 'f4387002-1111-4111-8111-111111111111','f4386111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','outbound','provider_app','sent',
  'Yes, we are still all set for the '||to_char(start_at at time zone 'Europe/London','FMDDth')||'. See you at 10:30am!', now()-interval '2 minutes','wamid.TERMINAL438-2'
from public.sessions where id='f4383000-1111-4111-8111-111111111111';
insert into crm_private.communication_account_evidence(message_id,artist_id,client_id,conversation_id,channel,integration_key,provider_message_id,account_fingerprint)
select id,artist_id,'f4381111-1111-4111-8111-111111111111',conversation_id,channel::text,'vladimir-production',provider_message_id,repeat('a',64)
from public.communication_messages where id in ('f4387002-1111-4111-8111-111111111111','f4387003-1111-4111-8111-111111111111');
create function pg_temp.proven() returns boolean language sql as $$
  select crm_private.clef_terminal_booking_closure_proven('f4387003-1111-4111-8111-111111111111',now()-interval '1 minute',
    'f4381111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','f4386111-1111-4111-8111-111111111111','whatsapp','vladimir-production');
$$;
do $$ begin assert pg_temp.proven(); end $$;
-- The booked session's own active project is allowed; an unrelated active
-- project or any unclosed enquiry is an unresolved commitment.
insert into public.projects(id,client_id,artist_id,status,title)
values('f4382001-1111-4111-8111-111111111111','f4381111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','active','Synthetic unrelated active project');
do $$ begin assert not pg_temp.proven(); end $$;
update public.projects set status='completed' where id='f4382001-1111-4111-8111-111111111111';
do $$ begin assert pg_temp.proven(); end $$;
insert into public.enquiries(id,client_id,idempotency_key,intake_fingerprint,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at,artist_id)
values('f4389001-1111-4111-8111-111111111111','f4381111-1111-4111-8111-111111111111','f4389002-1111-4111-8111-111111111111',repeat('b',64),'complete','Synthetic only','terminal-open@example.test','2026-07-29',now(),'a1111111-1111-4111-8111-111111111111');
do $$ begin assert not pg_temp.proven(); end $$;
-- Archive the synthetic enquiry instead of mutating its workflow state.
update public.enquiries set archived_at=now() where id='f4389001-1111-4111-8111-111111111111';
do $$ begin assert pg_temp.proven(); end $$;
-- One active project deposit is sufficient to hold attention.
update public.projects set deposit_status='requested',deposit_amount=100 where id='f4382000-1111-4111-8111-111111111111';
do $$ begin assert not pg_temp.proven(); end $$;
update public.projects set deposit_status='not_required',deposit_amount=null where id='f4382000-1111-4111-8111-111111111111';
-- A second future confirmed session invalidates uniqueness.
insert into public.sessions(id,project_id,client_id,artist_id,appointment_type,status,start_at,end_at)
select 'f4383001-1111-4111-8111-111111111111',project_id,client_id,artist_id,appointment_type,status,start_at+interval '2 days',end_at+interval '2 days' from public.sessions where id='f4383000-1111-4111-8111-111111111111';
do $$ begin assert not pg_temp.proven(); end $$;
update public.sessions set status='cancelled',cancelled_at=now() where id='f4383001-1111-4111-8111-111111111111';
do $$ begin assert pg_temp.proven(); end $$;
-- An intervening raw reaction is never skipped for terminal adjacency.
insert into public.communication_messages(id,conversation_id,artist_id,channel,direction,origin,status,message_type,body,provider_timestamp,provider_message_id)
values('f4387004-1111-4111-8111-111111111111','f4386111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','whatsapp','inbound','contact','received','reaction',null,now()-interval '90 seconds','wamid.TERMINAL438-4');
do $$ begin assert not pg_temp.proven(); end $$;
-- Private helper cannot be executed by any API role.
do $$ begin
  assert not exists(select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role') and has_function_privilege(r.oid,'crm_private.clef_terminal_booking_closure_proven(uuid,timestamptz,uuid,uuid,uuid,text,text)','EXECUTE'));
end $$;
select pass('strict terminal booking, exact local time, unresolved commitment and adjacency guards');
select * from finish();
rollback;
