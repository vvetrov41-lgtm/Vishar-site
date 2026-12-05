-- Disposable canonical database only. All fixture data and candidate DDL roll back.
\set ON_ERROR_STOP on
begin;
\ir activity-filtered-candidate.sql
select plan(43);
select ok(has_function_privilege('authenticated', 'public.gpt_list_activity_filtered(timestamptz,timestamptz,integer,uuid,uuid,uuid,uuid,text,timestamptz,uuid)', 'execute'), 'authenticated grant');
select ok(not has_function_privilege('anon', 'public.gpt_list_activity_filtered(timestamptz,timestamptz,integer,uuid,uuid,uuid,uuid,text,timestamptz,uuid)', 'execute'), 'anon denied');
select ok(not has_function_privilege('service_role', 'public.gpt_list_activity_filtered(timestamptz,timestamptz,integer,uuid,uuid,uuid,uuid,text,timestamptz,uuid)', 'execute'), 'service role denied');
select ok(to_regprocedure('public.gpt_list_activity(timestamptz,timestamptz,integer)') is not null, 'legacy signature preserved');
insert into auth.users (id,email) values ('f9311111-1111-4111-8111-111111111111','activity-candidate-owner@example.test');
insert into public.profiles (id,email,display_name,role,is_active) values ('f9311111-1111-4111-8111-111111111111','activity-candidate-owner@example.test','Candidate owner','owner',true);
create function pg_temp.claims(p text) returns void language sql as $$select set_config('request.jwt.claims',p,true)::void$$;
grant execute on function pg_temp.claims(text) to authenticated;
select pg_temp.claims('{"role":"service_role"}');
insert into public.clients (id,full_name,email) values ('f9321111-1111-4111-8111-111111111111','Candidate client','activity-candidate-client@example.test');
insert into public.enquiries (id,client_id,artist_id,reference_number,idempotency_key,intake_fingerprint,status,intake_state,submitted_full_name,submitted_email,privacy_notice_version,privacy_acknowledged_at) values
('f9331111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','PENDING','f9341111-1111-4111-8111-111111111111',repeat('f',64),'accepted','complete','Candidate client','activity-candidate-client@example.test','2026-07-29',now());
insert into public.projects (id,client_id,enquiry_id,artist_id,title,status,currency) values ('f9351111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','f9331111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','Candidate project','active','GBP');
insert into public.sessions (id,project_id,artist_id,status,start_at,end_at) values ('f9361111-1111-4111-8111-111111111111','f9351111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','proposed','2026-09-10T09:00:00Z','2026-09-10T16:00:00Z');
insert into public.activity_log(id,artist_id,client_id,enquiry_id,project_id,session_id,event_type,occurred_at)
select ('f9400000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','f9331111-1111-4111-8111-111111111111','f9351111-1111-4111-8111-111111111111','f9361111-1111-4111-8111-111111111111','test.activity_candidate','2026-09-01T12:00:00Z'::timestamptz from generate_series(1,63) i;
-- Independent workspaces cannot share an already linked client card.
select throws_ok($guard$insert into public.activity_log(id,artist_id,client_id,event_type,occurred_at) values ('f9500000-0000-4000-8000-000000000001','a2222222-2222-4222-8222-222222222222','f9321111-1111-4111-8111-111111111111','test.activity_candidate','2026-09-01T12:00:00Z')$guard$,'23514',null,'database rejects foreign workspace activity link');
insert into public.activity_log(id,artist_id,event_type,occurred_at) values ('f9500000-0000-4000-8000-000000000001','a2222222-2222-4222-8222-222222222222','test.activity_candidate','2026-09-01T12:00:00Z');
insert into public.clients (id,full_name,email,workspace_id) select 'f9322222-2222-4222-8222-222222222222','Other artist candidate client','activity-candidate-client@example.test',workspace_id from public.artists where id='a2222222-2222-4222-8222-222222222222';
insert into public.activity_log(id,artist_id,client_id,event_type,occurred_at) values ('f9500000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','f9322222-2222-4222-8222-222222222222','test.activity_candidate','2026-09-01T12:00:00Z');
insert into public.activity_log(id,artist_id,client_id,event_type,occurred_at) values ('f9500000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','test.activity_candidate_other','2026-09-01T12:00:00Z');
-- Distinct microsecond timestamps, with a tie at the cursor boundary.
insert into public.activity_log(id,artist_id,client_id,event_type,occurred_at)
select ('f9600000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
  'a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111',
  'test.activity_cursor', ts::timestamptz
from (values (1,'2026-09-01T12:00:00.000100Z'),(2,'2026-09-01T12:00:00.000500Z'),
  (3,'2026-09-01T12:00:00.000800Z'),(4,'2026-09-01T12:00:00.000850Z'),
  (5,'2026-09-01T12:00:00.000850Z')) as fixture(i,ts);
set local role authenticated;
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated"}');
select public.configure_gpt_action_client('vishar-unified-gpt','oauth-activity-candidate',true,true);
select public.configure_gpt_enquiry_read_access('vishar-unified-gpt',true);
select public.configure_gpt_full_management('vishar-unified-gpt',true,false,false);
select throws_ok($$select * from public.gpt_list_activity_filtered()$$,'42501',null,'ordinary CRM token cannot call GPT RPC');
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-activity-candidate"}');
select public.gpt_artist_context('a1111111-1111-4111-8111-111111111111');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_before_at=>'2026-09-01T12:00:00Z')$$,'22023',null,'half cursor denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_from=>'2026-09-02',p_to=>'2026-09-01')$$,'22023',null,'reversed range denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_from=>'2024-01-01',p_to=>'2026-01-01')$$,'22023',null,'oversize range denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>' ')$$,'22023',null,'invalid event type denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>'test.activity.more')$$,'22023',null,'three-part event type denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>'Test.activity')$$,'22023',null,'uppercase event type denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>'test/activity')$$,'22023',null,'invalid separator denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>'test.activity'||chr(10))$$,'22023',null,'trailing newline denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_event_type=>'test.'||repeat('a',124))$$,'22023',null,'overlength event type denied');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_event_type=>'test.no_match')),0,'valid unmatched event type returns empty');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_from=>'-infinity')$$,'22023',null,'nonfinite lower bound denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_to=>'infinity')$$,'22023',null,'nonfinite upper bound denied');
select throws_ok($$select * from public.gpt_list_activity_filtered(p_before_at=>'infinity',p_before_id=>'f9400000-0000-4000-8000-000000000001')$$,'22023',null,'nonfinite cursor denied');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>500,p_event_type=>'test.activity_candidate')),50,'limit capped at 50');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>0,p_event_type=>'test.activity_candidate')),1,'limit floored at one');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>50,p_client_id=>'f9321111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),50,'client filter');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>50,p_enquiry_id=>'f9331111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),50,'enquiry filter');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>50,p_project_id=>'f9351111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),50,'project filter');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>50,p_session_id=>'f9361111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),50,'session filter');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_client_id=>'f9321111-1111-4111-8111-111111111111',p_project_id=>'f9551111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),0,'filters intersect');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_from=>'2026-09-01T00:00:00Z',p_to=>'2026-09-01T12:00:00Z',p_event_type=>'test.activity_candidate')),0,'exclusive upper bound');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_client_id=>'f9322222-2222-4222-8222-222222222222',p_event_type=>'test.activity_candidate')),0,'foreign artist client identifier cannot widen scope');
select is((select activity_id from public.gpt_list_activity_filtered(p_limit=>1,p_client_id=>'f9321111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate')),'f9400000-0000-4000-8000-000000000063'::uuid,'client filter excludes foreign workspace copy and event type suffix');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_limit=>50,p_client_id=>'f9321111-1111-4111-8111-111111111111',p_enquiry_id=>'f9331111-1111-4111-8111-111111111111',p_project_id=>'f9351111-1111-4111-8111-111111111111',p_session_id=>'f9361111-1111-4111-8111-111111111111',p_event_type=>'test.activity_candidate',p_from=>'2026-09-01T12:00:00Z',p_to=>'2026-09-02T00:00:00Z')),50,'all filters intersect with inclusive lower bound');
select is((select count(*)::int from public.gpt_list_activity_filtered(p_event_type=>'test.activity_candidate_other')),1,'event type exact match');
create temp table page_one as select * from public.gpt_list_activity_filtered(p_limit=>50,p_event_type=>'test.activity_candidate',p_client_id=>'f9321111-1111-4111-8111-111111111111');
create temp table precision_page_one as select * from public.gpt_list_activity_filtered(p_limit=>2,p_event_type=>'test.activity_cursor');
select is((select array_agg(activity_id order by occurred_at desc,activity_id desc) from precision_page_one),array['f9600000-0000-4000-8000-000000000005'::uuid,'f9600000-0000-4000-8000-000000000004'::uuid],'precise first page ordered by timestamp and id');
select is((select min(occurred_at) from precision_page_one),'2026-09-01T12:00:00.000850Z'::timestamptz,'cursor retains sub-millisecond precision');
-- Insert newer rows between separate page reads. No trigger or ACL is disabled.
reset role;
select pg_temp.claims('{"role":"service_role"}');
insert into public.activity_log(id,artist_id,client_id,event_type,occurred_at) values
  ('f9700000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','test.activity_candidate','2026-09-01T12:00:01Z'),
  ('f9700000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','test.activity_cursor','2026-09-01T12:00:00.000950Z'),
  ('f9700000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','f9321111-1111-4111-8111-111111111111','test.activity_candidate','2026-09-01T12:00:00Z');
set local role authenticated;
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-activity-candidate"}');
select public.gpt_artist_context('a1111111-1111-4111-8111-111111111111');
create temp table precision_page_two as select * from public.gpt_list_activity_filtered(p_limit=>50,p_event_type=>'test.activity_cursor',p_before_at=>(select min(occurred_at) from precision_page_one),p_before_id=>(select activity_id from precision_page_one order by occurred_at asc,activity_id asc limit 1));
select is((select array_agg(activity_id order by occurred_at desc,activity_id desc) from precision_page_two),array['f9600000-0000-4000-8000-000000000003'::uuid,'f9600000-0000-4000-8000-000000000002'::uuid,'f9600000-0000-4000-8000-000000000001'::uuid],'precise second page retains all older rows despite intervening insert');
select is((select activity_id from public.gpt_list_activity_filtered(p_limit=>1,p_event_type=>'test.activity_cursor')),'f9700000-0000-4000-8000-000000000002'::uuid,'fresh first page includes newly inserted row');
create temp table page_two as select * from public.gpt_list_activity_filtered(p_limit=>50,p_event_type=>'test.activity_candidate',p_client_id=>'f9321111-1111-4111-8111-111111111111',p_before_at=>(select min(occurred_at) from page_one),p_before_id=>(select activity_id from page_one order by activity_id asc limit 1));
select is((select count(*)::int from page_two),13,'second page has remaining 13 own events only');
select is((select count(distinct activity_id)::int from (select activity_id from page_one union all select activity_id from page_two) r),63,'all original 63 events exactly once after newer insertion');
select is((select activity_id from page_one limit 1),'f9400000-0000-4000-8000-000000000063'::uuid,'same-timestamp first ID descending');
select ok(not exists(select 1 from page_one where activity_id='f9500000-0000-4000-8000-000000000001') and not exists(select 1 from page_two where activity_id='f9500000-0000-4000-8000-000000000001'),'other artist excluded');
select ok(not (select to_jsonb(page_one) ? 'metadata' from page_one limit 1),'raw metadata absent');
select lives_ok($$select * from public.gpt_list_activity('2026-09-01','2026-09-02',10)$$,'legacy RPC callable');
-- Recheck caller authority with the actual canonical context function, not a mocked role.
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-activity-candidate-unknown"}');
select throws_ok($$select * from public.gpt_list_activity_filtered()$$,'42501',null,'unregistered OAuth client denied');
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated"}');
select public.configure_gpt_full_management('vishar-unified-gpt',false,true,false);
select pg_temp.claims('{"sub":"f9311111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-activity-candidate"}');
select throws_ok($$select * from public.gpt_list_activity_filtered()$$,'42501',null,'finance-only client cannot read CRM activity');
select * from finish();
rollback;
