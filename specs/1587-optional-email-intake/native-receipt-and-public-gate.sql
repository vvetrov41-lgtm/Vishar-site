-- Rollback-only rehearsal. Run via the disposable local Supabase job.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if to_regprocedure('crm_private.create_manual_enquiry_core(uuid,uuid,jsonb,jsonb,boolean,uuid,public.communication_channel,text,text,uuid)') is not null
  then raise exception 'expected exact pre-migration schema'; end if;
end $$;

insert into auth.users(id,email) values ('d4811111-1111-4111-8111-111111111111','dot1588-owner@example.test');
insert into public.profiles(id,email,display_name,role,is_active)
values ('d4811111-1111-4111-8111-111111111111','dot1588-owner@example.test','Isolated 1588 owner','owner',true);
insert into auth.users(id,email) values ('d4811111-1111-4111-8111-111111111120','dot1588-other-owner@example.test');
insert into public.profiles(id,email,display_name,role,is_active)
values ('d4811111-1111-4111-8111-111111111120','dot1588-other-owner@example.test','Isolated alternate owner','owner',true);
create temporary table fixture(kind text primary key,op uuid,client jsonb,enquiry jsonb,issued jsonb,replayed jsonb);
insert into fixture(kind,op,client,enquiry) values
 ('manual','d4811111-1111-4111-8111-111111111112','{"full_name":"Synthetic Operator","email":"dot1588-operator@example.test","instagram":"https://www.instagram.com/synthetic_old_handle/"}','{"project_type":"Realism","placement":"Forearm","idea":"Synthetic operator receipt"}'),
 ('gpt',   'd4811111-1111-4111-8111-111111111113','{"full_name":"Synthetic GPT","email":"dot1588-gpt@example.test"}','{"project_type":"Realism","placement":"Calf","idea":"Synthetic GPT receipt"}');
grant select,update on fixture to authenticated;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"d4811111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.configure_gpt_action_client('vladimir-gpt-actions','oauth-dot1588-fixture',true,true);
select public.configure_gpt_enquiry_read_access('vladimir-gpt-actions',true);
select public.configure_gpt_full_management('vladimir-gpt-actions',true,true,true);
update fixture set issued=public.create_manual_enquiry(op,'a1111111-1111-4111-8111-111111111111',client,enquiry,true) where kind='manual';
select set_config('request.jwt.claims','{"sub":"d4811111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-dot1588-fixture"}',true);
update fixture set issued=public.gpt_create_manual_enquiry(op,client,enquiry,true) where kind='gpt';
reset role;
do $$ begin
 if (select count(*) from fixture where issued->>'replayed'='false' and issued ? 'enquiry_id' and issued ? 'client_id')<>2 then
   raise exception 'previous implementations did not create both test receipts';
 end if;
end $$;

insert into public.booking_sources(id,public_source_id,artist_id,source_key,source_kind,display_label,allowed_origin,form_version,is_active) values
 ('d4811111-1111-4111-8111-111111111114','d4811111-1111-4111-8111-111111111115','a1111111-1111-4111-8111-111111111111','dot-1588-trusted-fixture','external','Isolated external fixture','https://dot1588.example.test','v2',true),
 ('d4811111-1111-4111-8111-111111111116','d4811111-1111-4111-8111-111111111117','a1111111-1111-4111-8111-111111111111','dot-1588-hosted-fixture','hosted','Isolated hosted fixture',null,'v2',true);
create temporary table old_counts as select
 (select count(*) from public.enquiries) enquiries,
 (select count(*) from public.clients) clients,
 (select count(*) from public.activity_log) activity,
 (select count(*) from public.enquiry_files) files,
 (select count(*) from public.client_privacy_acknowledgements) consents;
create temporary table old_rows as select e.id,to_jsonb(e) row_value from public.enquiries e
where e.id in(select (issued->>'enquiry_id')::uuid from fixture);
\ir ../../supabase/migrations/20261209220000_optional_email_operator_intake.sql
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"d4811111-1111-4111-8111-111111111111","role":"authenticated"}',true);
update fixture set replayed=public.create_manual_enquiry(op,'a1111111-1111-4111-8111-111111111111',client,enquiry,true) where kind='manual';
select set_config('request.jwt.claims','{"sub":"d4811111-1111-4111-8111-111111111111","role":"authenticated","client_id":"oauth-dot1588-fixture"}',true);
update fixture set replayed=public.gpt_create_manual_enquiry(op,client,enquiry,true) where kind='gpt';
reset role;

do $$ begin
 if (select count(*) from fixture where replayed->>'replayed'='true'
     and issued->>'enquiry_id'=replayed->>'enquiry_id'
     and issued->>'client_id'=replayed->>'client_id'
     and issued->>'reference_number'=replayed->>'reference_number')<>2
 then raise exception 'manual/GPT durable replay changed or missing'; end if;
end $$;
set local role authenticated;
do $legacy_url_negative$
declare
  f record;
  actor constant uuid := 'd4811111-1111-4111-8111-111111111111';
  other_actor constant uuid := 'd4811111-1111-4111-8111-111111111120';
  artist constant uuid := 'a1111111-1111-4111-8111-111111111111';
  attempt integer;
  err text;
begin
  select * into strict f from fixture where kind = 'manual';
  for attempt in 1..3 loop
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub',case when attempt=3 then other_actor else actor end,'role','authenticated'
    )::text,true);
    begin
      perform public.create_manual_enquiry(
        case when attempt=1 then 'd4811111-1111-4111-8111-111111111121'::uuid else f.op end,
        artist,
        case when attempt=2 then jsonb_set(f.client,'{instagram}','"https://www.instagram.com/different_handle/"') else f.client end,
        f.enquiry,true
      );
      raise exception 'unexpected historical URL acceptance in negative case %', attempt;
    exception when invalid_parameter_value then
      get stacked diagnostics err = message_text;
      if attempt=2 then
        if err <> 'idempotency key was reused with a different manual intake payload' then raise; end if;
      elsif err <> 'a valid instagram handle is required' then raise;
      end if;
    end;
  end loop;
end;
$legacy_url_negative$;
reset role;
set local role service_role;
select set_config('request.jwt.claims','{"role":"service_role"}',true);

do $public$
declare
  no_email jsonb := '{"full_name":"Synthetic No Email","phone":"+447700950143","preferred_contact":"WhatsApp"}';
  enquiry jsonb := '{"project_type":"Realism","placement":"Forearm","privacy_acknowledged":true,"privacy_notice_version":"2026-09-09","idea":"Synthetic public boundary rehearsal"}';
  files jsonb := jsonb_build_array(jsonb_build_object('mime_type','image/jpeg','safe_extension','jpg','byte_size',1024,'checksum',repeat('a',64),'original_filename','ref.jpg','intake_role','design_reference'));
  i int; message text;
begin
  for i in 1..2 loop
    begin
      if i=1 then
        perform public.create_trusted_enquiry_intake('dot-1588-trusted-fixture','https://dot1588.example.test','v2','d4811111-1111-4111-8111-111111111118',no_email,enquiry,files);
      else
        perform public.create_hosted_enquiry_intake('d4811111-1111-4111-8111-111111111117','d4811111-1111-4111-8111-111111111119',no_email,enquiry,files);
      end if;
      raise exception 'expected fresh missing-email rejection from wrapper %',i;
    exception when invalid_parameter_value then
      get stacked diagnostics message=message_text;
      if message <> 'a valid client email is required' then raise; end if;
    end;
  end loop;
end;
$public$;
reset role;
do $$ declare previous record; begin
 select * into previous from old_counts;
 if previous.enquiries<>(select count(*) from public.enquiries)
    or previous.clients<>(select count(*) from public.clients)
    or previous.activity<>(select count(*) from public.activity_log)
    or previous.files<>(select count(*) from public.enquiry_files)
    or previous.consents<>(select count(*) from public.client_privacy_acknowledgements)
 then raise exception 'unexpected durable write after replay/public guard'; end if;
 if exists(select 1 from old_rows p left join public.enquiries e using(id) where e.id is null or to_jsonb(e) is distinct from p.row_value)
 then raise exception 'saved manual/GPT enquiry payload changed'; end if;
end $$;
select 'VISHAR_1588_NATIVE_SQL_PASS: manual,GPT trusted,hosted, no write';
rollback;
