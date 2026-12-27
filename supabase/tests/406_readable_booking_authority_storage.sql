-- Synthetic rollback-only storage checks. No provider access or activation.
begin;
select no_plan();
select is((select count(*)::int from crm_private.readable_booking_route_authority),0,'route authority initially empty');
select is((select count(*)::int from crm_private.readable_booking_template_authority),0,'template authority initially empty');
select ok((select bool_and(relrowsecurity) from pg_class where oid in
 ('crm_private.readable_booking_route_authority'::regclass,'crm_private.readable_booking_template_authority'::regclass)),
 'both private tables have RLS');
select ok(not exists(select 1 from pg_policies where schemaname='crm_private'
 and tablename in ('readable_booking_route_authority','readable_booking_template_authority')),
 'no API-role policies');
select ok(not exists(
 select 1 from unnest(array['anon','authenticated','service_role']) r(role_name)
 cross join unnest(array['crm_private.readable_booking_route_authority','crm_private.readable_booking_template_authority']) t(table_name)
 cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(privilege_name)
 where has_table_privilege(r.role_name,t.table_name,p.privilege_name)),
 'all three API roles denied all seven table privileges');
-- Use the exact artist staging selector inside the rollback-only local fixture.
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,is_enabled)
values('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-staging',false)
on conflict (artist_id,integration_type,integration_key) do nothing;
insert into crm_private.readable_booking_route_authority(artist_id,integration_key,waba_id,phone_number_id,credential_generation)
values('a1111111-1111-4111-8111-111111111111','vladimir-staging','10001','10002','11111111-1111-4111-8111-111111111111');
select ok((select not enabled and authority_epoch=1 from crm_private.readable_booking_route_authority),'route defaults off');
insert into crm_private.readable_booking_template_authority
 (artist_id,template_name,integration_key,waba_id,phone_number_id,credential_generation,authority_epoch)
values('a1111111-1111-4111-8111-111111111111','booking_card_tattoo_cash_pair_v5','vladimir-staging','10001','10002','11111111-1111-4111-8111-111111111111',1);
select ok((select not enabled and approval_status='UNKNOWN' and verified_at is null and readback_claim_id is null
 from crm_private.readable_booking_template_authority),'template defaults off without evidence or claim');
select throws_ok($q$update crm_private.readable_booking_template_authority set enabled=true$q$,'23514',null,'cannot opt in without pinned provider ID');
select throws_ok($q$update crm_private.readable_booking_template_authority set approval_status='APPROVED'$q$,'23514',null,'cannot store approved without evidence');
select throws_ok($q$update crm_private.readable_booking_template_authority set readback_claim_id=gen_random_uuid()$q$,'23514',null,'claim requires expiry');
select throws_ok($q$update crm_private.readable_booking_template_authority set template_name='booking_card_tattoo_cash_group_13_v5'$q$,'23514',null,'unknown template rejected');
select throws_ok($q$update crm_private.readable_booking_template_authority set template_language='en_US'$q$,'23514',null,'wrong language rejected');
select throws_ok($q$update crm_private.readable_booking_route_authority set credential_generation='00000000-0000-0000-0000-000000000000'$q$,'23514',null,'non-v4 generation rejected');
select throws_ok($q$update crm_private.readable_booking_route_authority set integration_key='missing-synthetic-route'$q$,'23503',null,'foreign route rejected');
update crm_private.readable_booking_route_authority
set credential_generation='22222222-2222-4222-8222-222222222222',authority_epoch=2;
select ok((select t.credential_generation<>r.credential_generation and t.authority_epoch<>r.authority_epoch
 and not t.enabled and not r.enabled
 from crm_private.readable_booking_template_authority t join crm_private.readable_booking_route_authority r using(artist_id)),
 'rotation does not silently rewrite old evidence or enable delivery');
delete from public.artist_integrations where artist_id='a1111111-1111-4111-8111-111111111111'
 and integration_type='whatsapp' and integration_key='vladimir-staging';
select is((select count(*)::int from crm_private.readable_booking_route_authority),0,
 'integration deletion removes its private route authority without blocking account lifecycle');
select is((select count(*)::int from crm_private.readable_booking_template_authority),0,
 'integration deletion removes its private template authority');
select * from finish();
rollback;
