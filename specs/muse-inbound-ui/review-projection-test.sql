\set ON_ERROR_STOP on
begin;
\ir review-projection.sql
insert into auth.users(id,email) values
 ('39222222-2222-4222-8222-222222222222','triage.manager@example.test');
insert into public.profiles(id,email,role,is_active) values
 ('39222222-2222-4222-8222-222222222222','triage.manager@example.test','booking_manager',true);
insert into public.artist_memberships(profile_id,artist_id,access_level,can_manage_sessions,can_manage_integrations,is_active) values
 ('39222222-2222-4222-8222-222222222222','a1111111-1111-4111-8111-111111111111','manager',true,true,true);
insert into muse_inbound.accounts values
 ('f1563000-0000-4000-8000-000000000001','a1111111-1111-4111-8111-111111111111','gmail','synthetic-a'),
 ('f1563000-0000-4000-8000-000000000002','a2222222-2222-4222-8222-222222222222','gmail','synthetic-b');
insert into muse_inbound.messages(account_id,message_id,thread_id) values
 ('f1563000-0000-4000-8000-000000000001','provider-private-a','thread-private-a'),
 ('f1563000-0000-4000-8000-000000000002','provider-private-b','thread-private-b');
insert into muse_inbound.meta_refs(source_message_id,artist_id,channel) values
 ('f1563000-0000-4000-8000-000000000003','a1111111-1111-4111-8111-111111111111','whatsapp'),
 ('f1563000-0000-4000-8000-000000000004','a2222222-2222-4222-8222-222222222222','instagram');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"39222222-2222-4222-8222-222222222222","role":"authenticated"}',true);
do $$
declare r jsonb; denied boolean:=false;
begin
 r:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111');
 if r->>'complete'<>'false' or jsonb_array_length(r->'rows')<>2
    or r::text like '%provider-private%' or r::text like '%thread-private%'
    or r::text like '%f1563000%' or r::text like '%a2222222%'
 then raise exception 'scope or projection failed'; end if;
 if exists(select 1 from jsonb_array_elements(r->'rows') v where v->>'decision_state'<>'pending_review')
 then raise exception 'candidate classified prematurely'; end if;
 begin perform public.get_muse_inbound_review_snapshot('a2222222-2222-4222-8222-222222222222');
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'cross artist read allowed'; end if;
 if has_schema_privilege('authenticated','muse_inbound','USAGE') or exists(
   select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname='muse_inbound' and c.relname='messages'
     and has_table_privilege('authenticated',c.oid,'SELECT'))
 then raise exception 'direct table bypass'; end if;
end;
$$;
select set_config('request.jwt.claims','{"role":"authenticated"}',true);
do $$
declare denied boolean:=false;
begin
 begin perform public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111');
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'missing identity allowed'; end if;
end;
$$;
reset role;
do $$
begin
 if has_function_privilege('anon','public.get_muse_inbound_review_snapshot(uuid)','EXECUTE')
    or has_function_privilege('anon','crm_private.muse_inbound_review_snapshot(uuid)','EXECUTE')
 then raise exception 'anonymous grant leak'; end if;
 raise notice 'Inbound review projection authorization and privacy assertions passed';
end;
$$;
rollback;
