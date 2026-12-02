-- Run only against the disposable local CI database after canonical tests.
-- The candidate schema is installed separately; this transaction rolls back fixtures.
begin;
set local search_path=pg_catalog,public,crm_private,extensions;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
create function pg_temp.require_true(p_ok boolean,p_label text) returns void language plpgsql as $test$
begin
  if p_ok is distinct from true then raise exception 'Diagnostic test failed: %',p_label; end if;
end;
$test$;
grant execute on function pg_temp.require_true(boolean,text) to authenticated,service_role;

insert into auth.users(id,email) values
 ('11111111-1111-4111-8111-111111111111','owner@example.test'),
 ('22222222-2222-4222-8222-222222222222','manager@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values
 ('11111111-1111-4111-8111-111111111111','owner@example.test','Diagnostic owner','owner',true),
 ('22222222-2222-4222-8222-222222222222','manager@example.test','Diagnostic manager','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
select '22222222-2222-4222-8222-222222222222',id,'manager',false,false,true,true,true
from public.artists where slug='vladimir';

-- Use only the local seeded artist and synthetic provider mapping.
-- Canonical CI resets with --no-seed, so explicitly supply the production-
-- shaped booking source in this rollback-only fixture, not in the migration.
insert into public.booking_sources(artist_id,source_key,allowed_origin,form_version,is_active,display_label,source_kind)
select id,'vladimir-website','https://vishartattoo.com','booking-v1',true,'Diagnostic fixture','external'
from public.artists where slug='vladimir'
on conflict(source_key) do update set allowed_origin=excluded.allowed_origin,
 form_version=excluded.form_version,is_active=true,source_kind='external';
select pg_temp.require_true((select count(*)=1 from public.booking_sources b
 join public.artists a on a.id=b.artist_id where a.slug='vladimir' and a.is_active
 and b.source_key='vladimir-website' and b.allowed_origin='https://vishartattoo.com'
 and b.is_active and b.form_version='booking-v1'),'exact active booking source fixture');

update public.artist_integrations set is_enabled=true,
 configuration=configuration || '{"dataset_id":"2163876287819749","graph_api_version":"v26.0"}'::jsonb
where integration_key='meta_ads_vladimir';
select pg_temp.require_true((select count(*)=1 from public.artist_integrations where integration_key='meta_ads_vladimir'),
 'local provider fixture exists');
select pg_temp.require_true((select count(*)=1 from public.artist_integrations i
 join public.artists a on a.id=i.artist_id where a.slug='vladimir' and a.is_active
 and i.integration_type='meta_ads' and i.provider='meta' and i.is_enabled
 and i.integration_key='meta_ads_vladimir' and i.configuration->>'dataset_id'='2163876287819749'
 and i.configuration->>'graph_api_version'='v26.0'),'exact enabled provider mapping fixture');


create temp table diagnostic_fixture(key text primary key,value jsonb);
grant select,insert,update on diagnostic_fixture to authenticated,service_role;
insert into diagnostic_fixture values ('artist',to_jsonb((select id from public.artists where slug='vladimir')));
create temp table business_counts as select
 (select count(*) from public.enquiries) as enquiries,
 (select count(*) from public.clients) as clients,
 (select count(*) from public.integration_outbox) as outbox;

select pg_temp.require_true(not has_function_privilege('anon','public.issue_meta_booking_diagnostic(uuid,text)','execute'),'anonymous cannot issue');
select pg_temp.require_true(not has_function_privilege('authenticated','public.service_claim_meta_booking_diagnostic(text,uuid,text)','execute'),'operator cannot claim service token');
select pg_temp.require_true(not has_table_privilege('service_role','crm_private.meta_booking_diagnostic_runs','select'),'private runs inaccessible');
select pg_temp.require_true(not has_table_privilege('authenticated','crm_private.meta_booking_diagnostic_delivery','select'),'private delivery inaccessible');
select pg_temp.require_true((select bool_and(relrowsecurity and relforcerowsecurity) from pg_class where oid in
 ('crm_private.meta_booking_diagnostic_settings'::regclass,'crm_private.meta_booking_diagnostic_runs'::regclass,
 'crm_private.meta_booking_diagnostic_evidence'::regclass,'crm_private.meta_booking_diagnostic_delivery'::regclass)),'all four private tables force RLS');

set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111","aal":"aal2"}',true);
do $test$
begin
  begin
    perform public.issue_meta_booking_diagnostic((select (value#>>'{}')::uuid from diagnostic_fixture where key='artist'),'TEST12345');
    raise exception 'disabled issuance succeeded';
  exception when insufficient_privilege then null; end;
end;
$test$;
reset role;
-- Neither known live Pixel may be selected as the isolated dataset.
do $test$
begin
  begin
    insert into crm_private.meta_booking_diagnostic_settings(artist_id,enabled,isolated_dataset_id)
      select id,true,'2163876287819749' from public.artists where slug='vladimir';
    raise exception 'live dataset was accepted';
  exception when check_violation then null; end;
end;
$test$;
insert into crm_private.meta_booking_diagnostic_settings(artist_id,enabled,isolated_dataset_id)
select id,true,'9999999999999999' from public.artists where slug='vladimir';

set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"22222222-2222-4222-8222-222222222222","aal":"aal2"}',true);
do $test$
begin
  begin
    perform public.issue_meta_booking_diagnostic((select (value#>>'{}')::uuid from diagnostic_fixture where key='artist'),'TEST12345');
    raise exception 'nonowner issuance succeeded';
  exception when insufficient_privilege then null; end;
end;
$test$;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111","aal":"aal2"}',true);
insert into diagnostic_fixture values ('run',public.issue_meta_booking_diagnostic(
 (select (value#>>'{}')::uuid from diagnostic_fixture where key='artist'),'TEST12345'));
select pg_temp.require_true((select (value->>'token')~'^[0-9a-f]{64}$' from diagnostic_fixture where key='run'),'random token returned once');
select pg_temp.require_true((select value->>'datasetId'='9999999999999999' from diagnostic_fixture where key='run'),'test dataset is separate from live route');
select pg_temp.require_true((select not (public.get_meta_booking_diagnostic((value->>'eventId')::uuid) ?| array['token','testEventCode','tokenHash']) from diagnostic_fixture where key='run'),'status redacted');
reset role;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare r jsonb := (select value from diagnostic_fixture where key='run');
begin
  begin
    perform public.service_claim_meta_booking_diagnostic(repeat('0',64),(r->>'eventId')::uuid,'https://vishartattoo.com');
    raise exception 'forged token accepted';
  exception when insufficient_privilege then null; end;
  begin
    perform public.service_claim_meta_booking_diagnostic(r->>'token',(r->>'eventId')::uuid,'https://wrong.example.test');
    raise exception 'mismatched origin accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.require_true((public.service_claim_meta_booking_diagnostic(r->>'token',(r->>'eventId')::uuid,'https://vishartattoo.com')->>'eventId')=r->>'eventId','valid one-use claim');
  begin
    perform public.service_claim_meta_booking_diagnostic(r->>'token',(r->>'eventId')::uuid,'https://vishartattoo.com');
    raise exception 'replayed token accepted';
  exception when insufficient_privilege then null; end;
  perform pg_temp.require_true((public.service_persist_meta_booking_diagnostic((r->>'eventId')::uuid,'enquiry-v2',true,1)->>'intakeState')='complete','durable diagnostic evidence');
  perform public.service_persist_meta_booking_diagnostic((r->>'eventId')::uuid,'enquiry-v2',true,1);
  begin
    perform public.service_persist_meta_booking_diagnostic((r->>'eventId')::uuid,'enquiry-v2',false,1);
    raise exception 'changed evidence accepted';
  exception when invalid_parameter_value then null; end;
end;
$test$;
insert into diagnostic_fixture values ('lease',public.service_claim_meta_booking_diagnostic_delivery(
 (select (value->>'eventId')::uuid from diagnostic_fixture where key='run')));
select pg_temp.require_true((select value->'run'->>'testEventCode'='TEST12345' and value->>'attempt'='1' from diagnostic_fixture where key='lease'),'lease binds test code');
select pg_temp.require_true((select value->'run'->>'sourceUrl'='https://vishartattoo.com/booking/' and value->'route'->>'sourceUrl'=value->'run'->>'sourceUrl' from diagnostic_fixture where key='lease'),'delivery binds issued source origin');
select pg_temp.require_true(public.service_claim_meta_booking_diagnostic_delivery((select (value->>'eventId')::uuid from diagnostic_fixture where key='run')) is null,'concurrent lease blocked');
select pg_temp.require_true(not public.service_ack_meta_booking_diagnostic_delivery(
 (select (value->>'eventId')::uuid from diagnostic_fixture where key='run'),'77777777-7777-4777-8777-777777777777',true,false,null),'wrong acknowledgement refused');
select pg_temp.require_true(public.service_ack_meta_booking_diagnostic_delivery(
 (select (value->>'eventId')::uuid from diagnostic_fixture where key='run'),
 (select (value->>'leaseId')::uuid from diagnostic_fixture where key='lease'),false,true,'meta_provider_unavailable'),'retryable failure acknowledged');
reset role;
select pg_temp.require_true((select state='pending' and attempts=1 from crm_private.meta_booking_diagnostic_delivery),'retry stored separately');
update crm_private.meta_booking_diagnostic_delivery set next_attempt_at=clock_timestamp()-interval '1 second';

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into diagnostic_fixture values ('retry',public.service_claim_meta_booking_diagnostic_delivery(
 (select (value->>'eventId')::uuid from diagnostic_fixture where key='run')));
select pg_temp.require_true((select value->>'attempt'='2' and value->'run'->>'eventId'=(select value->>'eventId' from diagnostic_fixture where key='run') from diagnostic_fixture where key='retry'),'retry preserves event id');
select pg_temp.require_true(public.service_ack_meta_booking_diagnostic_delivery(
 (select (value->>'eventId')::uuid from diagnostic_fixture where key='run'),
 (select (value->>'leaseId')::uuid from diagnostic_fixture where key='retry'),true,false,null),'provider receipt recorded');
reset role;

set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated","sub":"11111111-1111-4111-8111-111111111111","aal":"aal2"}',true);
select pg_temp.require_true((select public.get_meta_booking_diagnostic((value->>'eventId')::uuid)->>'deliveryState'='succeeded'
 and public.get_meta_booking_diagnostic((value->>'eventId')::uuid)->>'deduplicationVerified'='false'
 from diagnostic_fixture where key='run'),'receipt is not deduplication');
insert into diagnostic_fixture values ('denied',public.issue_meta_booking_diagnostic(
 (select (value#>>'{}')::uuid from diagnostic_fixture where key='artist'),'TEST12345'));
select pg_temp.require_true(public.cancel_meta_booking_diagnostic((select (value->>'eventId')::uuid from diagnostic_fixture where key='run')),'completed run did not block the next scenario; remains inspectable');
reset role;

set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
do $test$
declare r jsonb := (select value from diagnostic_fixture where key='denied');
begin
  perform public.service_claim_meta_booking_diagnostic(r->>'token',(r->>'eventId')::uuid,'https://vishartattoo.com');
  perform public.service_persist_meta_booking_diagnostic((r->>'eventId')::uuid,'enquiry-v2',false,1);
  perform pg_temp.require_true(public.service_claim_meta_booking_diagnostic_delivery((r->>'eventId')::uuid) is null,'denied consent never queues Lead');
end;
$test$;
reset role;
select pg_temp.require_true((select count(*)=1 from crm_private.meta_booking_diagnostic_delivery),'only one diagnostic delivery');
-- Maintenance verification: this file runs only in the disposable CI database.
-- Create two extra synthetic registry fixtures rather than changing any
-- existing business record. The surrounding test transaction rolls back.
select pg_temp.require_true(not has_function_privilege('authenticated',
 'crm_private.maintain_meta_booking_diagnostics()','execute'),'maintenance is not an operator tool');
select pg_temp.require_true(not has_function_privilege('anon',
 'crm_private.maintain_meta_booking_diagnostics()','execute'),'anonymous cannot maintain');
select pg_temp.require_true(not has_function_privilege('service_role',
 'crm_private.maintain_meta_booking_diagnostics()','execute'),'backend role cannot maintain');

with fixture as (
 insert into crm_private.meta_booking_diagnostic_runs(
 token_hash,issuer_id,artist_id,booking_source_id,source_origin,integration_id,dataset_id,
 live_dataset_id,graph_api_version,test_event_code,issued_at,expires_at)
 select extensions.digest('retention-ci-fixture','sha256'),issuer_id,artist_id,
 booking_source_id,source_origin,integration_id,dataset_id,live_dataset_id,graph_api_version,
 test_event_code,clock_timestamp()-interval '32 days',
 clock_timestamp()-interval '32 days'+interval '10 minutes'
 from crm_private.meta_booking_diagnostic_runs
 where event_id=(select (value->>'eventId')::uuid from diagnostic_fixture where key='run')
 returning event_id
)
insert into diagnostic_fixture select 'old_fixture',to_jsonb(event_id) from fixture;

with fixture as (
 insert into crm_private.meta_booking_diagnostic_runs(
 token_hash,issuer_id,artist_id,booking_source_id,source_origin,integration_id,dataset_id,
 live_dataset_id,graph_api_version,test_event_code,issued_at,expires_at,claimed_at)
 select extensions.digest('expiry-ci-fixture','sha256'),issuer_id,artist_id,
 booking_source_id,source_origin,integration_id,dataset_id,live_dataset_id,graph_api_version,
 test_event_code,clock_timestamp()-interval '1 day',
 clock_timestamp()-interval '1 day'+interval '10 minutes',
 clock_timestamp()-interval '1 day'+interval '1 minute'
 from crm_private.meta_booking_diagnostic_runs
 where event_id=(select (value->>'eventId')::uuid from diagnostic_fixture where key='run')
 returning event_id
)
insert into diagnostic_fixture select 'expired_fixture',to_jsonb(event_id) from fixture;
insert into crm_private.meta_booking_diagnostic_evidence(event_id,recorded_at,form_schema,consent_granted,reference_count)
select (value#>>'{}')::uuid,clock_timestamp()-interval '1 day'+interval '2 minutes','enquiry-v2',true,1
from diagnostic_fixture where key='expired_fixture';
insert into crm_private.meta_booking_diagnostic_delivery(event_id,state,attempts,next_attempt_at)
select (value#>>'{}')::uuid,'pending',1,clock_timestamp()-interval '1 day'
from diagnostic_fixture where key='expired_fixture';
insert into diagnostic_fixture values ('maintenance_result',crm_private.maintain_meta_booking_diagnostics());
select pg_temp.require_true((select value->>'expiredDeliveries'='1' and value->>'purgedRuns'='1'
 from diagnostic_fixture where key='maintenance_result'),'bounded maintenance affected only due fixture records');
select pg_temp.require_true(not exists(select 1 from crm_private.meta_booking_diagnostic_runs
 where event_id=(select (value#>>'{}')::uuid from diagnostic_fixture where key='old_fixture')),'expired retention fixture absent');
select pg_temp.require_true((select state='expired' from crm_private.meta_booking_diagnostic_delivery
 where event_id=(select (value#>>'{}')::uuid from diagnostic_fixture where key='expired_fixture')),'recent expired fixture becomes terminal');
select pg_temp.require_true((select count(*)=3 from crm_private.meta_booking_diagnostic_runs),'recent diagnostic evidence retained');
select pg_temp.require_true(crm_private.maintain_meta_booking_diagnostics()=jsonb_build_object('expiredDeliveries',0,'purgedRuns',0),'repeat maintenance has no additional effect');

select pg_temp.require_true((select enquiries=(select count(*) from public.enquiries)
 and clients=(select count(*) from public.clients)
 and outbox=(select count(*) from public.integration_outbox) from business_counts),'normal business records and outbox unchanged');
rollback;
