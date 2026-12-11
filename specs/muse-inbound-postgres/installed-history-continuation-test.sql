\set ON_ERROR_STOP on
-- Installed migrations only. Synthetic fixture; no provider or hosted DB.
begin;
select set_config('request.jwt.claims','{"role":"service_role"}',true);
insert into public.artist_integrations(id,artist_id,integration_type,provider,integration_key,configuration,is_enabled,external_account_label)
values('f1573c00-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','email','google','google_gmail_continuation_synthetic','{}',true,'continuation@example.test');
insert into muse_inbound.accounts values
('f1573c00-0000-4000-8000-000000000002','a1111111-1111-4111-8111-111111111111','gmail','synthetic-continuation');
insert into muse_inbound.bindings(id,account_id,active,cursor,lease_epoch,lease_until)
values('f1573c00-0000-4000-8000-000000000003','f1573c00-0000-4000-8000-000000000002',true,'100',1,clock_timestamp()-interval '1 second');
insert into muse_inbound.gmail_routes values
('f1573c00-0000-4000-8000-000000000003','f1573c00-0000-4000-8000-000000000001','continuation@example.test');
commit;

-- Each invocation claims a fresh lease, and each SELECT is a separate transaction.
create function pg_temp.tick(p_next text,p_expected text,p_outcome text,p_refs jsonb default '[]',p_terminal text default '200')
returns void language plpgsql security invoker as $$
declare r jsonb; actual text;
begin
 r:=public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_continuation_synthetic','continuation@example.test');
 if r->>'state'<>'claimed' or r->'checkpoint'->>'page' is distinct from p_expected then
   raise exception 'claim mismatch: %',r->>'state';
 end if;
 actual:=public.service_finish_muse_gmail_page((r->>'binding_id')::uuid,(r->>'revision')::bigint,(r->>'lease_epoch')::bigint,
   r->'checkpoint'->>'start',p_expected,case when p_next is null then p_terminal else r->'checkpoint'->>'start' end,p_next,p_refs);
 if actual is distinct from p_outcome then raise exception 'expected %, got %',p_outcome,actual; end if;
end;
$$;
grant execute on function pg_temp.tick(text,text,text,jsonb,text) to service_role;

set request.jwt.claims = '{"role":"service_role"}';
set role service_role;
select pg_temp.tick('A',null,'committed','[{"message_id":"msg1","thread_id":"thr1"}]');
select pg_temp.tick('B','A','committed');
select pg_temp.tick('A','B','continuation_held','[{"message_id":"msg2","thread_id":"thr1"}]');
do $$
begin
 if public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_continuation_synthetic','continuation@example.test')->>'state'<>'reconciliation_required'
 then raise exception 'durable hold missing'; end if;
end;
$$;
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and gap and cursor='100' and page='B' and revision=3 and cardinality(history_token_digests)=2)
 or (select count(*) from muse_inbound.messages where account_id='f1573c00-0000-4000-8000-000000000002')<>1
 then raise exception 'cycle wrote references or advanced cursor'; end if;
end;
$$;

-- Reset synthetic fixture only, never a production recovery operation.
update muse_inbound.bindings set gap=false,page='',history_token_digests='{}',lease_until=clock_timestamp()-interval '1 second' where id='f1573c00-0000-4000-8000-000000000003';
set role service_role;
select pg_temp.tick('A',null,'committed');
select pg_temp.tick('B','A','committed');
select pg_temp.tick(null,'B','committed');
select pg_temp.tick('A',null,'committed');
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and not gap and cursor='200' and page='A' and cardinality(history_token_digests)=1)
 then raise exception 'terminal scan did not clear history'; end if;
end;
$$;

-- Seed 255 valid digests solely to exercise the budget boundary cheaply.
update muse_inbound.bindings set page='p255',history_token_digests=(select array_agg(sha256(convert_to('p'||i,'UTF8')) order by i) from generate_series(1,255) i)
where id='f1573c00-0000-4000-8000-000000000003';
set role service_role;
select pg_temp.tick('p256','p255','committed');
select pg_temp.tick('p257','p256','continuation_held','[{"message_id":"msg3","thread_id":"thr1"}]');
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and gap and cursor='200' and page='p256' and cardinality(history_token_digests)=256)
 or exists(select 1 from muse_inbound.messages where account_id='f1573c00-0000-4000-8000-000000000002' and message_id='msg3')
 then raise exception 'budget hold invalid'; end if;
end;
$$;
update muse_inbound.bindings set gap=false,lease_until=clock_timestamp()-interval '1 second' where id='f1573c00-0000-4000-8000-000000000003';
set role service_role;
select pg_temp.tick(null,'p256','committed','[]','300');
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and not gap and cursor='300' and page='' and cardinality(history_token_digests)=0)
 then raise exception 'terminal at cap rejected'; end if;
end;
$$;

-- Unknown legacy cursor must not be accepted, even on a terminal page.
update muse_inbound.bindings set page='legacy' where id='f1573c00-0000-4000-8000-000000000003';
set role service_role;
select pg_temp.tick(null,'legacy','continuation_held','[{"message_id":"msg4","thread_id":"thr1"}]','400');
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and gap and cursor='300' and page='legacy')
 or exists(select 1 from muse_inbound.messages where account_id='f1573c00-0000-4000-8000-000000000002' and message_id='msg4')
 then raise exception 'unverified legacy continuation advanced'; end if;
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(role_name)
 where has_table_privilege(r.role_name,'muse_inbound.bindings','SELECT,INSERT,UPDATE,DELETE')
 or has_function_privilege(r.role_name,'muse_inbound.finish_gmail_page(uuid,bigint,bigint,text,text,text,text,jsonb)','EXECUTE'))
 then raise exception 'private permission leak'; end if;
end;
$$;
-- A stale completion cannot create a gap; a fresh gap RPC can.
update muse_inbound.bindings set gap=false,page='',history_token_digests='{}',lease_until=clock_timestamp()-interval '1 second'
where id='f1573c00-0000-4000-8000-000000000003';
set role service_role;
do $$
declare r jsonb; rejected boolean:=false;
begin
 r:=public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_continuation_synthetic','continuation@example.test');
 if r->>'state'<>'claimed' then raise exception 'missing claim'; end if;
 if public.service_finish_muse_gmail_page((r->>'binding_id')::uuid,(r->>'revision')::bigint,(r->>'lease_epoch')::bigint,'300',null,'300','A','[]')<>'committed'
 then raise exception 'first commit failed'; end if;
 begin
  perform public.service_finish_muse_gmail_page((r->>'binding_id')::uuid,(r->>'revision')::bigint,(r->>'lease_epoch')::bigint,'300',null,'300','A','[]');
 exception when raise_exception then
  if sqlerrm<>'stale_binding' then raise; end if; rejected:=true;
 end;
 if not rejected then raise exception 'stale completion accepted'; end if;
 r:=public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_continuation_synthetic','continuation@example.test');
 if r->>'state'<>'claimed' then raise exception 'stale attempt blocked scan'; end if;
 if public.service_record_muse_gmail_gap((r->>'binding_id')::uuid,(r->>'revision')::bigint,(r->>'lease_epoch')::bigint,'300','A')<>'recorded'
 then raise exception 'immediate repeat gap not recorded'; end if;
end;
$$;
do $$
begin
 if public.service_claim_muse_gmail_page('a1111111-1111-4111-8111-111111111111','google_gmail_continuation_synthetic','continuation@example.test')->>'state'<>'reconciliation_required'
 then raise exception 'fresh gap not durable'; end if;
end;
$$;
reset role;
do $$
begin
 if not exists(select 1 from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003' and gap and cursor='300' and page='A' and cardinality(history_token_digests)=1)
 then raise exception 'stale attempt or immediate gap advanced cursor'; end if;
end;
$$;
begin;
delete from muse_inbound.observations where binding_id='f1573c00-0000-4000-8000-000000000003';
delete from muse_inbound.messages where account_id='f1573c00-0000-4000-8000-000000000002';
delete from muse_inbound.gmail_routes where binding_id='f1573c00-0000-4000-8000-000000000003';
delete from muse_inbound.bindings where id='f1573c00-0000-4000-8000-000000000003';
delete from muse_inbound.accounts where id='f1573c00-0000-4000-8000-000000000002';
delete from public.artist_integrations where id='f1573c00-0000-4000-8000-000000000001';
commit;
\echo Installed history continuation assertions passed
