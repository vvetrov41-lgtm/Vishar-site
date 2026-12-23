-- Append after synthetic fixtures in a rollback-only disposable database.
select ok((select not enabled and epoch=0 from crm_private.checkin_browser_activation where singleton),
 'default-off server gate');
select is((select count(*)::int from pg_trigger where tgname in
 ('lifecycle_cancel_checkin_v1_fence','lifecycle_schedule_generation_checkin_v1',
  'lifecycle_timezone_generation_checkin_v1','zz_lifecycle_job_witness_checkin_v1',
  'zz_lifecycle_rule_witness_checkin_v1') and tgenabled='D'),5,'all writer triggers dormant');
select ok(not exists(select 1 from crm_private.lifecycle_schedule_generation_checkin_v1
 where artist_id='c1589000-0000-4000-8000-000000000002')
 and (select lifecycle_witness_checkin_v1=0 from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),
 'ordinary synthetic writes do not activate dormant fences');
select ok(not has_table_privilege('authenticated','crm_private.checkin_browser_activation','update')
 and not has_table_privilege('service_role','crm_private.checkin_browser_activation','update')
 and not has_function_privilege('authenticated','crm_private.lifecycle_cancel_admitted_core_checkin_v1(uuid,uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')
 and not has_function_privilege('anon','public.manage_scheduled_checkin_cancellation(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute')
 and not has_function_privilege('service_role','public.manage_scheduled_checkin_cancellation(uuid,uuid,uuid,text,bigint,uuid,text,uuid,bigint,uuid,text,uuid)','execute'),
 'activation and private core are not accessible to API roles');
select ok(to_regclass('crm_private.lifecycle_checkin_plugin_grant_checkin_v1') is null
 and to_regprocedure('crm_private.lifecycle_checkin_plugin_checkin_v1(uuid,uuid,text,bigint,uuid,text,uuid)') is null,
 'no installed plugin grant or RPC');

create function pg_temp.checkin_browser(p_action text,p_gen bigint default null,p_challenge uuid default null,
 p_revision text default null,p_attempt uuid default null,p_session uuid default 'c1589000-0000-4000-8000-000000000006',
 p_job uuid default 'c1589000-0000-4000-8000-000000000011') returns jsonb
language sql set search_path=pg_catalog,public as $$
 select public.manage_scheduled_checkin_cancellation('c1589000-0000-4000-8000-000000000002',
 p_session,p_job,p_action,p_gen,p_challenge,p_revision,p_attempt)
$$;
grant execute on function pg_temp.checkin_browser(text,bigint,uuid,text,uuid,uuid,uuid) to authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated')::text,true);
set local role authenticated;
select ok((select bool_and(pg_temp.checkin_browser(action)='{"outcome":"unavailable"}'::jsonb)
 from unnest(array['discover','observe','recover','prepare','cancel','reconcile','discover_due']) a(action)),
 'direct authenticated calls all fail closed when disabled');
select throws_ok($$update crm_private.checkin_browser_activation set enabled=true$$,'42501',null,'browser cannot enable');
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated','client_id','synthetic-oauth')::text,true);
select throws_ok($$select pg_temp.checkin_browser('observe')$$,'42501',null,'OAuth browser call denied even when gate off');
reset role;
select ok(not exists(select 1 from crm_private.lifecycle_cancel_admission_checkin_v1)
 and not exists(select 1 from crm_private.lifecycle_cancel_operation_checkin_v1)
 and not exists(select 1 from crm_private.lifecycle_manual_cancel_checkin_v1),'disabled calls leave no admission, operation or decision');
select throws_ok($$update crm_private.checkin_browser_activation set enabled=true$$,'55000',null,'gate cannot activate without writer fences');

-- Deliberate activation ONLY inside this isolated rollback test. Not a runtime
-- route and not part of the generated migration.
-- Flush synthetic fixture deferred FK events before ALTER TABLE.
set constraints all immediate;
alter table public.automation_jobs enable trigger lifecycle_cancel_checkin_v1_fence;
alter table public.sessions enable trigger lifecycle_schedule_generation_checkin_v1;
alter table public.artists enable trigger lifecycle_timezone_generation_checkin_v1;
alter table public.automation_jobs enable trigger zz_lifecycle_job_witness_checkin_v1;
alter table public.automation_rules enable trigger zz_lifecycle_rule_witness_checkin_v1;
insert into crm_private.lifecycle_schedule_generation_checkin_v1(artist_id,generation)
select id,1 from public.artists on conflict(artist_id) do nothing;
update crm_private.checkin_browser_activation set enabled=true;
select set_config('request.jwt.claims',jsonb_build_object('sub','c1589000-0000-4000-8000-000000000021','role','authenticated')::text,true);
set local role authenticated;
select set_config('test.checkin_rev',pg_temp.checkin_browser('observe')->>'currentRevision',true);
select is(pg_temp.checkin_browser('recover',0,'c1589000-0000-4000-8000-000000000081',current_setting('test.checkin_rev'))->>'outcome','admitted','first active exact admission');
reset role;
update crm_private.checkin_browser_activation set enabled=false;
set local role authenticated;
select is(pg_temp.checkin_browser('prepare',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.checkin_rev'),'c1589000-0000-4000-8000-000000000091')->>'outcome','unavailable','kill switch refuses old prepare');
reset role;
update crm_private.checkin_browser_activation set enabled=true;
select is((select epoch from crm_private.checkin_browser_activation where singleton),3::bigint,'every transition advances epoch');
set local role authenticated;
select set_config('test.checkin_rev2',pg_temp.checkin_browser('observe')->>'currentRevision',true);
select isnt(current_setting('test.checkin_rev2'),current_setting('test.checkin_rev'),'off/on invalidates old revision');
select is(pg_temp.checkin_browser('prepare',1,'c1589000-0000-4000-8000-000000000081',current_setting('test.checkin_rev'),'c1589000-0000-4000-8000-000000000091')->>'outcome','unavailable','old admission cannot be revived');
select is(pg_temp.checkin_browser('recover',1,'c1589000-0000-4000-8000-000000000082',current_setting('test.checkin_rev2'))->>'generation','2','fresh admission advances retained high-water mark');
select is(pg_temp.checkin_browser('prepare',2,'c1589000-0000-4000-8000-000000000082',current_setting('test.checkin_rev2'),'c1589000-0000-4000-8000-000000000092')->>'outcome','prepared','exact browser prepares');
select is(pg_temp.checkin_browser('cancel',2,'c1589000-0000-4000-8000-000000000082',current_setting('test.checkin_rev2'),'c1589000-0000-4000-8000-000000000092')->>'outcome','cancelled','exact browser cancels one synthetic message');
reset role;
update crm_private.checkin_browser_activation set enabled=false;
update public.automation_jobs set status='pending' where id='c1589000-0000-4000-8000-000000000011';
select is((select status::text from public.automation_jobs where id='c1589000-0000-4000-8000-000000000011'),'cancelled','kill switch retains occurrence tombstone and writer fence');
select is((select count(*)::int from public.activity_log where event_type='automation.job_cancelled' and metadata->>'job_id'='c1589000-0000-4000-8000-000000000011'),1,'one audit despite replay fence');
select ok(not exists(select 1 from public.email_messages where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_whatsapp_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011')
 and not exists(select 1 from crm_private.lifecycle_instagram_payloads where automation_job_id='c1589000-0000-4000-8000-000000000011'),'no provider artifacts');

-- Test cap on the other synthetic occurrence: deliberately seed high-water
-- instead of creating 256 redundant confirmations.
update crm_private.checkin_browser_activation set enabled=true;
set local role authenticated;
select set_config('test.checkin_cap_rev',pg_temp.checkin_browser('observe',null,null,null,null,
 'c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010')->>'currentRevision',true);
reset role;
insert into crm_private.lifecycle_cancel_admission_checkin_v1(actor_id,artist_id,session_id,generation,job_id,revision,challenge,valid_until)
values ('c1589000-0000-4000-8000-000000000021','c1589000-0000-4000-8000-000000000002',
 'c1589000-0000-4000-8000-000000000005',256,'c1589000-0000-4000-8000-000000000010',
 current_setting('test.checkin_cap_rev'),'c1589000-0000-4000-8000-000000000083',0);
set local role authenticated;
select is(pg_temp.checkin_browser('recover',256,'c1589000-0000-4000-8000-000000000084',current_setting('test.checkin_cap_rev'),null,
 'c1589000-0000-4000-8000-000000000005','c1589000-0000-4000-8000-000000000010')->>'outcome','unavailable','retention cap fails closed without recycling');
reset role;
select is((select max(generation) from crm_private.lifecycle_cancel_admission_checkin_v1 where session_id='c1589000-0000-4000-8000-000000000005'),256::bigint,'high-water retained');
select * from finish();
