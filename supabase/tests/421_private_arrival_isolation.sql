-- A transaction cannot change its isolation level after its first query, so this case
-- has its own file. Synthetic rows only.
begin isolation level repeatable read;
select plan(1);

insert into public.clients(id,full_name,email,preferred_contact)
values ('f4280001-0000-4000-8000-000000000001','Synthetic Isolation','arrival-isolation@example.test','Email');
insert into public.projects(id,client_id,artist_id,title)
values ('f4280002-0000-4000-8000-000000000001','f4280001-0000-4000-8000-000000000001',
  'a1111111-1111-4111-8111-111111111111','Synthetic isolation');
insert into public.sessions(id,artist_id,client_id,project_id,appointment_type,status,start_at,end_at)
values ('f4280003-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111',
  'f4280001-0000-4000-8000-000000000001','f4280002-0000-4000-8000-000000000001','tattoo_session','confirmed',
  date_trunc('day',now())+interval '40 days 11 hours',date_trunc('day',now())+interval '40 days 12 hours');
insert into crm_private.private_arrival_settings(artist_id,link_base_url,enabled)
values ('a1111111-1111-4111-8111-111111111111','https://booking.example.test/appointments/arrival/',true);
update crm_private.private_arrival_settings set content_version=config_version
where artist_id='a1111111-1111-4111-8111-111111111111';

create temporary table issued as select crm_private.issue_private_arrival_link(
  'a1111111-1111-4111-8111-111111111111',array['f4280003-0000-4000-8000-000000000001']::uuid[]) as link;
select is(
  (select count(link) from issued)||'/'||(select count(*) from crm_private.private_arrival_capabilities)
    ||'/'||(select count(*) from crm_private.private_arrival_capability_sessions),
  '0/0/0','a fixed snapshot gets no link and stores nothing for an otherwise eligible visit');

select * from finish();
rollback;
