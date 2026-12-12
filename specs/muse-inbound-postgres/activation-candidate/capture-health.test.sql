\set ON_ERROR_STOP on
begin;
\ir capture-health.sql
-- Fixtures are wholly synthetic and rolled back, including candidate objects.
insert into auth.users(id,email) values ('a1573a00-0000-4000-8000-000000000001','health-synthetic@example.test');
insert into public.profiles(id,email,role,is_active) values ('a1573a00-0000-4000-8000-000000000001','health-synthetic@example.test','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,is_active) values ('a1573a00-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','manager',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label) values ('a1573a00-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_health_synthetic','{}',true,'health-synthetic@example.test');
insert into muse_inbound.accounts values ('a1573a00-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','gmail','synthetic-health');
insert into muse_inbound.bindings(id,account_id,active,cursor,lease_epoch,lease_until) values ('a1573a00-0000-4000-8000-000000000004','a1573a00-0000-4000-8000-000000000003',true,'100',1,clock_timestamp()-interval '1 second');
insert into muse_inbound.gmail_routes values ('a1573a00-0000-4000-8000-000000000004','a1573a00-0000-4000-8000-000000000002','health-synthetic@example.test');
create function pg_temp.expect(p_status text) returns void language plpgsql as $$
declare got text;
begin
 perform set_config('request.jwt.claims','{"sub":"a1573a00-0000-4000-8000-000000000001","role":"authenticated"}',true);
 select status into strict got from muse_inbound.capture_health_candidate_read('a1111111-1111-4111-8111-111111111111');
 if got is distinct from p_status then raise exception 'expected %, got %',p_status,got;end if;
 raise notice 'HEALTH_PROOF %',p_status;
end;$$;
create function pg_temp.claim() returns jsonb language plpgsql as $$
begin
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 return public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_health_synthetic','health-synthetic@example.test');
end;$$;
create function pg_temp.finish(r jsonb,p_next text,p_terminal text default '200') returns text language plpgsql as $$
begin
 perform set_config('request.jwt.claims','{"role":"service_role"}',true);
 return public.service_finish_muse_gmail_page((r->>'binding_id')::uuid,(r->>'revision')::bigint,(r->>'lease_epoch')::bigint,r->'checkpoint'->>'start',r->'checkpoint'->>'page',case when p_next is null then p_terminal else r->'checkpoint'->>'start' end,p_next,'[]');
end;$$;
select pg_temp.expect('unverified');
select pg_temp.claim() as claim \gset
select pg_temp.expect('running');
-- Simulate the passage of the 60-second lease in synthetic state only.
update muse_inbound.bindings set lease_until=clock_timestamp()-interval '1 second' where id='a1573a00-0000-4000-8000-000000000004';
select pg_temp.expect('unconfirmed');
select pg_temp.claim() as newer \gset
select pg_temp.expect('running');
-- Older lease cannot be recorded as success.
select set_config('test.stale', :'claim',true);
do $$begin
 begin perform pg_temp.finish(current_setting('test.stale')::jsonb,'old'); raise exception 'stale accepted';
 exception when raise_exception then if sqlerrm<>'stale_binding' then raise;end if;end;
end;$$;
select pg_temp.expect('running');
select pg_temp.finish(:'newer'::jsonb,'A');
select pg_temp.expect('progress');
select pg_temp.claim() as second \gset
savepoint lost;
select pg_temp.finish(:'second'::jsonb,'B');
select pg_temp.expect('progress');
rollback to lost;
select pg_temp.expect('running');
select pg_temp.finish(:'second'::jsonb,null);
select pg_temp.expect('complete');
select pg_temp.claim() as third \gset
select pg_temp.expect('running');
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select public.service_record_muse_gmail_gap(((:'third')::jsonb->>'binding_id')::uuid,((:'third')::jsonb->>'revision')::bigint,((:'third')::jsonb->>'lease_epoch')::bigint,(:'third')::jsonb->'checkpoint'->>'start',(:'third')::jsonb->'checkpoint'->>'page');
select pg_temp.expect('held');
update public.artist_integrations set is_enabled=false where id='a1573a00-0000-4000-8000-000000000002';
select pg_temp.expect('disabled');
update public.artist_integrations set is_enabled=true where id='a1573a00-0000-4000-8000-000000000002';
select pg_temp.expect('held');
update public.artist_integrations set external_account_label='changed@example.test' where id='a1573a00-0000-4000-8000-000000000002';
select pg_temp.expect('unverified');
-- Ambiguous active route must fail closed; do not select an arbitrary healthy one.
update public.artist_integrations set external_account_label='health-synthetic@example.test' where id='a1573a00-0000-4000-8000-000000000002';
insert into muse_inbound.accounts values ('a1573a00-0000-4000-8000-000000000005','a1111111-1111-4111-8111-111111111111','gmail','synthetic-second-route');
insert into muse_inbound.bindings(id,account_id,active,cursor,lease_epoch,lease_until) values ('a1573a00-0000-4000-8000-000000000006','a1573a00-0000-4000-8000-000000000005',true,'100',1,clock_timestamp()-interval '1 second');
insert into muse_inbound.gmail_routes values ('a1573a00-0000-4000-8000-000000000006','a1573a00-0000-4000-8000-000000000002','health-synthetic@example.test');
select pg_temp.expect('unverified');
do $$begin
 if exists(select 1 from muse_inbound.capture_health_candidate_read('a1111111-1111-4111-8111-111111111111') where last_attempt_at is not null or last_confirmed_at is not null) then raise exception 'ambiguous route timestamps leaked'; end if;
 raise notice 'HEALTH_PROOF AMBIGUOUS_NO_TIMESTAMPS';
end;$$;
update muse_inbound.bindings set active=false where id='a1573a00-0000-4000-8000-000000000006';
select pg_temp.expect('held');
-- A reset is a synthetic fixture operation only, not a supported recovery action.
update muse_inbound.bindings set gap=false,page='',history_token_digests='{}',lease_until=clock_timestamp()-interval '1 second' where id='a1573a00-0000-4000-8000-000000000004';
select pg_temp.expect('unverified');
select pg_temp.claim() as fresh \gset
select pg_temp.finish(:'fresh'::jsonb,null,'300');
select pg_temp.expect('complete');
update muse_inbound.bindings set active=false where id='a1573a00-0000-4000-8000-000000000004';
select pg_temp.expect('unverified');
update muse_inbound.bindings set active=true where id='a1573a00-0000-4000-8000-000000000004';
select pg_temp.expect('unverified');
-- Auth and no grants (prototype does not expose a public RPC).
do $$begin
 begin perform muse_inbound.capture_health_candidate_read('a2222222-2222-4222-8222-222222222222');raise exception 'cross artist accepted';exception when insufficient_privilege then null;end;
 if has_table_privilege('service_role','muse_inbound.capture_health_candidate','SELECT,INSERT,UPDATE,DELETE') or has_function_privilege('authenticated','muse_inbound.capture_health_candidate_read(uuid)','execute') or has_function_privilege('anon','muse_inbound.capture_health_candidate_read(uuid)','execute') then raise exception 'prototype grants leaked'; end if;
 raise notice 'HEALTH_PROOF ACL_AND_SCOPE_PASS';
end;$$;
rollback;
