-- #1589: establish the existing pre-enqueue cancellation primitive.
-- Synthetic/rollback only. No provider calls. This is not an operator RPC test.
begin;
select no_plan();

insert into public.workspaces (id, slug, display_name, workspace_type, is_active)
values ('c1589000-0000-4000-8000-000000000001','cancel-baseline-ws','Cancellation baseline','studio',true);
insert into public.artists (id, workspace_id, slug, display_name, timezone, default_currency, is_active)
values ('c1589000-0000-4000-8000-000000000002','c1589000-0000-4000-8000-000000000001',
 'cancel-baseline-artist','Cancellation baseline','Europe/London','GBP',true);
insert into public.clients (id,full_name,email)
values ('c1589000-0000-4000-8000-000000000003','Cancellation baseline','cancel-baseline@example.test');
insert into public.projects (id,client_id,artist_id,title,status)
values ('c1589000-0000-4000-8000-000000000004','c1589000-0000-4000-8000-000000000003',
 'c1589000-0000-4000-8000-000000000002','Cancellation baseline','active');
insert into public.sessions (id,artist_id,client_id,project_id,appointment_type,start_at,end_at,status)
values
 ('c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000002',
  'c1589000-0000-4000-8000-000000000003','c1589000-0000-4000-8000-000000000004',
  'tattoo_session',date_trunc('hour',now())-interval '29 hours',date_trunc('hour',now())-interval '25 hours','completed'),
 ('c1589000-0000-4000-8000-000000000006','c1589000-0000-4000-8000-000000000002',
  'c1589000-0000-4000-8000-000000000003','c1589000-0000-4000-8000-000000000004',
  'tattoo_session',date_trunc('hour',now())+interval '10 days',date_trunc('hour',now())+interval '10 days 4 hours','confirmed');

insert into public.automation_rules (id,artist_id,name,trigger_event_type,action_type,action_title,action_priority,
 schedule_anchor,anchor_offset_minutes,condition_appointment_type,message_purpose,message_channel,message_locale,is_enabled)
values ('c1589000-0000-4000-8000-000000000007','c1589000-0000-4000-8000-000000000002',
 'Cancellation baseline','appointment.scheduled','send_client_message','Cancellation baseline','normal',
 'session_end',1440,'tattoo_session','post_session_checkin','email','en',true);
insert into public.automation_events (id,activity_id,artist_id,event_type,entity_kind,entity_id,occurred_at)
values
 ('c1589000-0000-4000-8000-000000000008','c1589000-0000-4000-8000-000000000018','c1589000-0000-4000-8000-000000000002',
 'appointment.scheduled','session','c1589000-0000-4000-8000-000000000005',now()-interval '5 days'),
 ('c1589000-0000-4000-8000-000000000009','c1589000-0000-4000-8000-000000000019','c1589000-0000-4000-8000-000000000002',
 'appointment.scheduled','session','c1589000-0000-4000-8000-000000000006',now());

insert into public.automation_jobs (id,rule_id,rule_version,event_id,artist_id,action_type,action_title,action_priority,
 scheduled_at,status,attempt_count,schedule_anchor,anchor_offset_minutes,condition_appointment_type,
 message_purpose,message_channel,message_locale,session_id)
select v.id,'c1589000-0000-4000-8000-000000000007',r.version,v.event_id,r.artist_id,
 'send_client_message','Cancellation baseline','normal',s.end_at+interval '24 hours',
 'pending',0,'session_end',1440,'tattoo_session','post_session_checkin','email','en',s.id
from (values
 ('c1589000-0000-4000-8000-000000000010'::uuid,'c1589000-0000-4000-8000-000000000008'::uuid,'c1589000-0000-4000-8000-000000000005'::uuid),
 ('c1589000-0000-4000-8000-000000000011'::uuid,'c1589000-0000-4000-8000-000000000009'::uuid,'c1589000-0000-4000-8000-000000000006'::uuid)
) v(id,event_id,session_id)
join public.sessions s on s.id=v.session_id
join public.automation_rules r on r.id='c1589000-0000-4000-8000-000000000007';

-- Deliberately use the existing state primitive, not a proposed new API.
update public.automation_jobs set status='cancelled',cancelled_at=now()
where id='c1589000-0000-4000-8000-000000000010' and status='pending' and attempt_count=0;

-- Preserve the backend-only guard; emulate the scheduler's JWT in this rollback-only test.
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select lives_ok($select crm_private.execute_client_lifecycle_job('c1589000-0000-4000-8000-000000000010')$$,
 'executor can safely observe an already-cancelled due job');
set local role service_role;
select lives_ok($$select * from public.service_run_automation_tick(500)$$,'first scheduler tick');
select lives_ok($$select * from public.service_run_automation_tick(500)$$,'repeated scheduler tick');
reset role;
select results_eq(
 $$select status::text,attempt_count,cancelled_at is not null from public.automation_jobs where id='c1589000-0000-4000-8000-000000000010'$$,
 $$values ('cancelled'::text,0,true)$$,'cancelled job remains terminal and unattempted');
select is((select count(*)::int from public.automation_jobs where rule_id='c1589000-0000-4000-8000-000000000007' and session_id='c1589000-0000-4000-8000-000000000005'),1,'no additional revision for the cancelled occurrence');
select is((select count(*)::int from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000010'),0,'no email artifact');
select is((select count(*)::int from crm_private.lifecycle_whatsapp_payloads where automation_job_id='c1589000-0000-4000-8000-000000000010'),0,'no WhatsApp artifact');
select is((select count(*)::int from crm_private.lifecycle_instagram_payloads where automation_job_id='c1589000-0000-4000-8000-000000000010'),0,'no Instagram artifact');
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'pending','future session stays pending');
select ok((select is_enabled from public.automation_rules where id='c1589000-0000-4000-8000-000000000007'),'rule remains enabled');
select * from finish();
rollback;
