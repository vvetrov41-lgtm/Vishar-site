-- #1644: unverified Gmail transport events must not hijack a real channel.
begin;
select no_plan();

insert into public.clients(id,workspace_id,full_name,email)
select 'f1644200-0000-4000-8000-000000000001',workspace_id,'Routing fixture','routing@example.test'
from public.artists where id='a1111111-1111-4111-8111-111111111111';

insert into public.communication_conversations(
  id,artist_id,channel,integration_key,external_contact_id,client_id,link_state,state,
  last_message_at,last_inbound_at
) values (
  'f1644300-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111',
  'whatsapp','whatsapp_main','447700900644','f1644200-0000-4000-8000-000000000001',
  'linked','open',now()-interval '10 days',now()-interval '10 days'
);
insert into public.communication_messages(
  conversation_id,artist_id,channel,direction,origin,status,body,created_at
) values (
  'f1644300-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111',
  'whatsapp','inbound','contact','received','Synthetic client reply',now()-interval '10 days'
);

create function pg_temp.route() returns text language sql as $$
 select crm_private.lifecycle_selected_channel(
  'f1644200-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111')
$$;
select is(pg_temp.route(),'whatsapp','linked genuine conversation selects WhatsApp');

select crm_private.note_gmail_client_email_activity(
 'a1111111-1111-4111-8111-111111111111','f1644200-0000-4000-8000-000000000001',
 now()-interval '5 days','outbound',false);
select is(pg_temp.route(),'whatsapp','unverified outbound broadcast cannot supersede genuine WhatsApp');

select crm_private.note_gmail_client_email_activity(
 'a1111111-1111-4111-8111-111111111111','f1644200-0000-4000-8000-000000000001',
 now()-interval '3 days','inbound',false);
select is(pg_temp.route(),'email','newer genuine incoming email changes inferred channel');

select crm_private.note_gmail_client_email_activity(
 'a1111111-1111-4111-8111-111111111111','f1644200-0000-4000-8000-000000000001',
 now()-interval '1 day','outbound',false);
insert into public.communication_messages(
 conversation_id,artist_id,channel,direction,origin,status,body,created_at
) values (
 'f1644300-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111',
 'whatsapp','inbound','contact','received','Synthetic newer reply',now()-interval '2 days'
);
select is(pg_temp.route(),'whatsapp','later automated email must not hide a newer genuine WhatsApp reply');

-- An older inbound Gmail event can arrive late; it is still genuine evidence
-- and must not be discarded because an outbound transport event was newer.
select crm_private.note_gmail_client_email_activity(
 'a1111111-1111-4111-8111-111111111111','f1644200-0000-4000-8000-000000000001',
 now()-interval '36 hours','inbound',true);
select is(pg_temp.route(),'email','out-of-order inbound Gmail wins over older WhatsApp');

update public.clients set preferred_contact='WhatsApp' where id='f1644200-0000-4000-8000-000000000001';
select is(pg_temp.route(),'whatsapp','explicit WhatsApp still overrides inferred channel');
update public.clients set preferred_contact='Email' where id='f1644200-0000-4000-8000-000000000001';
select is(pg_temp.route(),'email','explicit Email still overrides inferred channel');
update public.clients set preferred_contact='Instagram' where id='f1644200-0000-4000-8000-000000000001';
select is(pg_temp.route(),'instagram','explicit Instagram still overrides inferred channel');
update public.clients set preferred_contact=null where id='f1644200-0000-4000-8000-000000000001';

select is(crm_private.lifecycle_selected_channel(
 'f1644200-0000-4000-8000-000000000001','a2222222-2222-4222-8222-222222222222'),
 'email','another artist cannot infer this artist WhatsApp conversation');

-- The Worker may see both directions in one page. Preserve the incoming
-- timestamp even though the operator snapshot still shows the newest outbound.
insert into public.gmail_client_metadata_snapshots (
 artist_id,client_id,subject,last_message_at,direction,last_inbound_at
) values (
 'a1111111-1111-4111-8111-111111111111','f1644200-0000-4000-8000-000000000001',
 'Synthetic outbound',now()-interval '5 hours','outbound',now()-interval '6 hours'
);
select is((select last_inbound_at from crm_private.gmail_client_email_activity
 where client_id='f1644200-0000-4000-8000-000000000001'
 and artist_id='a1111111-1111-4111-8111-111111111111'),
 now()-interval '6 hours','snapshot records independent inbound chronology');
select is((select last_direction from crm_private.gmail_client_email_activity
 where client_id='f1644200-0000-4000-8000-000000000001'
 and artist_id='a1111111-1111-4111-8111-111111111111'),
 'outbound','raw activity remains the newest transport event');
delete from public.gmail_client_metadata_snapshots
where client_id='f1644200-0000-4000-8000-000000000001';
select is(pg_temp.route(),'email','trusted incoming evidence survives snapshot pruning');

select * from finish();
rollback;
