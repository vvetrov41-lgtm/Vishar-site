-- Disposable database only: all migrations, then this file from the repository root
-- of a copy that has both files side by side. Synthetic messages.
\set ON_ERROR_STOP on
begin;
\ir history-continuation-candidate.sql
select no_plan();
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled)
values ('a1111111-1111-4111-8111-111111111111','whatsapp','meta_cloud_api','vladimir-production','{}',true),
('a2222222-2222-4222-8222-222222222222','whatsapp','meta_cloud_api','kristina-production','{}',true);
select public.record_whatsapp_inbound_message('a2222222-2222-4222-8222-222222222222','kristina-production','447700910081','wamid.SYNTHETICREADER003','2026-08-15 07:00:00+00','text',repeat('k',8192));
select conversation_id as foreign_conversation from public.communication_messages where provider_message_id='wamid.SYNTHETICREADER003' \gset
insert into auth.users(id,email) values ('f6011111-1111-4111-8111-111111111111','synthetic-long-reader@example.test');
insert into public.profiles(id,email,display_name,role,is_active) values ('f6011111-1111-4111-8111-111111111111','synthetic-long-reader@example.test','Synthetic Long Reader','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_view_finance,can_manage_finance,can_manage_sessions,can_manage_integrations,is_active)
values ('f6011111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','manager',false,false,true,false,true),
('f6011111-1111-4111-8111-111111111111','a2222222-2222-4222-8222-222222222222','manager',false,false,true,false,true);
update crm_private.gpt_action_clients set oauth_client_id='oauth-gpt-inbox-test',can_manage_communications=true,can_manage_crm=true,is_active=true where integration_key='vishar-unified-gpt';
select set_config('request.jwt.claims','{"role":"service_role"}',true);
-- Oldest to newest: two short, the 65536-character brief, a short reply.
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICPAGE0001','2026-08-15 06:00:00+00','text','oldest');
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICPAGE0002','2026-08-15 06:00:00+00','text','oldest twin');
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICPAGE0003','2026-08-15 07:01:00+00','text',repeat('x',65536));
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910080','wamid.SYNTHETICPAGE0004','2026-08-15 07:02:00+00','text','newer short reply');
select public.record_whatsapp_inbound_message('a1111111-1111-4111-8111-111111111111','vladimir-production','447700910082','wamid.SYNTHETICOTHER001','2026-08-15 07:03:00+00','text','other client, same artist');
update public.communication_messages set created_at=case provider_message_id
  when 'wamid.SYNTHETICPAGE0003' then '2026-08-15 07:01:00+00'::timestamptz
  when 'wamid.SYNTHETICPAGE0004' then '2026-08-15 07:02:00+00'
  else '2026-08-15 06:00:00+00' end
where provider_message_id like 'wamid.SYNTHETICPAGE%';
select conversation_id as convo from public.communication_messages where provider_message_id='wamid.SYNTHETICPAGE0004' \gset
select id as other_conversation_message from public.communication_messages where provider_message_id='wamid.SYNTHETICOTHER001' \gset
select id as foreign_message from public.communication_messages where provider_message_id='wamid.SYNTHETICREADER003' \gset
select conversation_id as foreign_conversation from public.communication_messages where provider_message_id='wamid.SYNTHETICREADER003' \gset
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"f6011111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-gpt-inbox-test"}',true);
select public.gpt_artist_context('a1111111-1111-4111-8111-111111111111');

select is((select count(*) from public.gpt_list_communication_messages(:'convo'::uuid,30)),1::bigint,'the old reader stops before the long message');

create temp table seen(page int, message_id uuid, body text, has_more boolean);
select set_config('test.convo', :'convo', true);
do $walk$
declare v_cursor uuid; v_page int := 0; v_convo uuid := current_setting('test.convo')::uuid;
begin
  loop
    v_page := v_page + 1;
    insert into seen select v_page, p.message_id, p.body, p.has_more
      from public.gpt_list_communication_messages_page(v_convo,1,v_cursor) p;
    exit when not coalesce((select bool_or(s.has_more) from seen s where s.page = v_page), false) or v_page > 9;
    -- The last row returned, in the server's own order.
    select p.message_id into v_cursor from public.gpt_list_communication_messages_page(v_convo,1,v_cursor) p
      order by p.created_at, p.message_id limit 1;
  end loop;
end $walk$;

select is((select count(*) from seen),4::bigint,'every message is reached');
select is((select count(distinct message_id) from seen),4::bigint,'none twice, equal timestamps included');
select is((select body from seen where page=2),repeat('x',65536),'the long message arrives whole, on its own page');
select is((select max(page) from seen),4,'one row a page, the twins on separate pages');
select ok((select not bool_or(has_more) from seen where page=4),'the last page says so');
select is((select count(*) from public.gpt_list_communication_messages_page(:'convo'::uuid,1)),1::bigint,'limit is honoured');
select ok((select has_more from public.gpt_list_communication_messages_page(:'convo'::uuid,1)),'and reports more');
select throws_ok(format('select * from public.gpt_list_communication_messages_page(%L::uuid,30,%L::uuid)',:'convo',:'foreign_message'),'22023',null,'another conversation''s message is not a cursor');
select throws_ok(format('select * from public.gpt_list_communication_messages_page(%L::uuid,30,%L::uuid)',:'convo',:'other_conversation_message'),'22023',null,'nor is one from the same artist''s other conversation');
select throws_ok(format('select * from public.gpt_list_communication_messages_page(%L::uuid,30,%L::uuid)',:'convo',gen_random_uuid()),'22023',null,'an unknown id answers the same way');
select throws_ok(format('select * from public.gpt_list_communication_messages_page(%L::uuid,30)',:'foreign_conversation'),'42501',null,'foreign artist remains inaccessible');
reset role;
select ok(not has_function_privilege('anon','public.gpt_list_communication_messages_page(uuid,integer,uuid)','execute'),'anon cannot execute');
select ok(not has_function_privilege('service_role','public.gpt_list_communication_messages_page(uuid,integer,uuid)','execute'),'service role cannot execute');
select * from finish();
rollback;
