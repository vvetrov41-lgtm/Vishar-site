-- Test-only owner wrapper invokes the private candidate with the caller JWT.
-- The transaction is rolled back, and no direct EXECUTE grants are changed.
create function pg_temp.assert_source(p_label text,p_artist uuid,p_client uuid,p_message uuid,p_expected integer) returns void
language plpgsql security definer set search_path=pg_catalog,public,crm_private as $$
declare n integer;
begin
 select count(*) into n from crm_private.client_reference_message_source_candidate(p_artist,p_client,p_message);
 if n<>p_expected then raise exception '% expected % got %',p_label,p_expected,n; end if;
 raise notice 'PASS %',p_label;
end $$;
grant execute on function pg_temp.assert_source(text,uuid,uuid,uuid,integer) to authenticated;
do $$
begin
 if has_function_privilege('anon','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE')
 or has_function_privilege('authenticated','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE')
 or has_function_privilege('service_role','crm_private.client_reference_message_source_candidate(uuid,uuid,uuid)','EXECUTE') then
 raise exception 'unexpected direct execute'; end if;
 raise notice 'PASS actual API roles cannot call private helper';
end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select pg_temp.assert_source('actual linked WhatsApp','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000001',1);
select pg_temp.assert_source('actual linked Instagram','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000002',1);
select pg_temp.assert_source('dual manager cannot cross artist','a2222222-2222-4222-8222-222222222222',(select id from probe_ids where k='client3'),'e1591000-0000-4000-8000-000000000001',0);
select pg_temp.assert_source('same artist different client denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client2'),'e1591000-0000-4000-8000-000000000001',0);
select pg_temp.assert_source('unlinked conversation denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000003',0);
select pg_temp.assert_source('unavailable media denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000004',0);
select pg_temp.assert_source('missing storage row denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000005',0);
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select pg_temp.assert_source('actual read-only member denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000001',0);
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000003","role":"authenticated"}',true);
select pg_temp.assert_source('other artist manager denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000001',0);
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
select pg_temp.assert_source('missing subject denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000001',0);
reset role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update public.artist_memberships set is_active=false where profile_id='f1591000-0000-4000-8000-000000000001' and artist_id='a1111111-1111-4111-8111-111111111111';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f1591000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select pg_temp.assert_source('revoked actual membership denied','a1111111-1111-4111-8111-111111111111',(select id from probe_ids where k='client1'),'e1591000-0000-4000-8000-000000000001',0);
reset role;
select 'INSTALLED_SOURCE_SCOPE_PASS 12/12';
rollback;
