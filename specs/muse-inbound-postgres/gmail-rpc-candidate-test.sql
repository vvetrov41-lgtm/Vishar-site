\set ON_ERROR_STOP on
begin;
\ir queue-candidate.sql
\ir gmail-lease-candidate.sql
\ir gmail-rpc-candidate.sql
-- Use a synthetic integration for an existing local seeded artist. No hosted data.
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label)
values('f1555000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_triage_synthetic','{}',true,'triage@example.test');
insert into muse_inbound_candidate.accounts values
('f1555000-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','gmail','synthetic-account');
insert into muse_inbound_candidate.bindings(id,account_id,active,cursor,lease_epoch,lease_until)
values('f1555000-0000-4000-8000-000000000003','f1555000-0000-4000-8000-000000000002',true,'100',1,clock_timestamp()-interval '1 second');
set local role service_role;
do $$
declare r jsonb;
begin
 r:=public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_triage_synthetic','triage@example.test');
 if r->>'state'<>'reconciliation_required' then raise exception 'unregistered route auto initialized'; end if;
end;
$$;
reset role;
insert into muse_inbound_candidate.gmail_routes values
('f1555000-0000-4000-8000-000000000003','f1555000-0000-4000-8000-000000000001','triage@example.test');
set local role service_role;
do $$
declare r jsonb; rejected boolean:=false;
begin
 begin
  perform public.service_claim_muse_gmail_page('a2222222-2222-4222-8222-222222222222','google_gmail_triage_synthetic','triage@example.test');
 exception when insufficient_privilege then rejected:=true; end;
 if not rejected then raise exception 'cross artist allowed'; end if;
 r:=public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_triage_synthetic','triage@example.test');
 if r->>'state'<>'claimed' or r->>'mailbox_email'<>'triage@example.test' or r->>'lease_epoch'<>'2'
 then raise exception 'claim wrong scope or epoch'; end if;
 if has_table_privilege('service_role','muse_inbound_candidate.messages','SELECT')
    or has_function_privilege('service_role','muse_inbound_candidate.commit_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','EXECUTE')
 then raise exception 'internal table or commit bypass'; end if;
end;
$$;
reset role;
update public.artist_integrations set is_enabled=false where id='f1555000-0000-4000-8000-000000000001';
set local role service_role;
do $$
declare rejected boolean:=false;
begin
 begin
  perform public.service_finish_muse_gmail_page('f1555000-0000-4000-8000-000000000003',0,2,'100',null,'200',null,'[]');
 exception when insufficient_privilege then rejected:=true; end;
 if not rejected then raise exception 'disabled account committed'; end if;
end;
$$;
reset role;
do $$
begin
 if (select cursor from muse_inbound_candidate.bindings where id='f1555000-0000-4000-8000-000000000003')<>'100' then raise exception 'disabled account cursor advanced'; end if;
 if exists(select 1 from (values('anon'),('authenticated')) x(role_name)
   where has_schema_privilege(x.role_name,'muse_inbound_candidate','USAGE')
      or has_function_privilege(x.role_name,'public.service_claim_muse_gmail_page(uuid,text,text)','EXECUTE')
      or has_function_privilege(x.role_name,'public.service_finish_muse_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','EXECUTE')
      or has_function_privilege(x.role_name,'public.service_record_muse_gmail_gap(uuid,bigint,bigint,text,text)','EXECUTE'))
 then raise exception 'browser grant leak'; end if;
 raise notice 'Gmail RPC authorization assertions passed';
end;
$$;
rollback;
