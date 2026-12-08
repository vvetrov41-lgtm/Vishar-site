\set ON_ERROR_STOP on
begin;
-- Test the installed overloads after a canonical local reset.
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

insert into muse_inbound.messages(account_id,message_id,thread_id)
select 'f1563000-0000-4000-8000-000000000001','synthetic-message-'||i,'synthetic-thread-'||i from generate_series(1,132) i;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"39222222-2222-4222-8222-222222222222","role":"authenticated"}',true);
do $$
declare first_page jsonb; second_page jsonb; last_page jsonb; r jsonb; c text; denied boolean:=false;
begin
 first_page:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',null);
 c:=first_page->>'next_cursor';
 if jsonb_array_length(first_page->'rows')<>66 or c is null or c<>first_page->'rows'->65->>'id' then raise exception 'first page failed'; end if;
 second_page:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',c);
 c:=second_page->>'next_cursor';
 if jsonb_array_length(second_page->'rows')<>66 or c is null then raise exception 'second page failed'; end if;
 last_page:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',c);
 if jsonb_array_length(last_page->'rows')<>1 or last_page->'next_cursor' is distinct from 'null'::jsonb then raise exception 'last page failed'; end if;
 if (select count(distinct v->>'id') from jsonb_array_elements((first_page->'rows')||(second_page->'rows')||(last_page->'rows')) v)<>133 then raise exception 'duplicate or lost candidate'; end if;
 if first_page->>'complete'<>'false' or last_page->>'complete'<>'false' or (first_page::text||second_page::text||last_page::text) ~ 'provider-private|synthetic-message|synthetic-thread|f1563000|a2222222' then raise exception 'coverage or privacy leak'; end if;
 r:=public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','whatsapp',null);
 if jsonb_array_length(r->'rows')<>1 or r->'next_cursor' is distinct from 'null'::jsonb then raise exception 'channel scope failure'; end if;
 begin perform public.get_muse_inbound_review_snapshot('a2222222-2222-4222-8222-222222222222','gmail',null);
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'cross artist allowed'; end if;
 denied:=false;
 begin perform public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail','invalid');
 exception when invalid_parameter_value then denied:=true; end;
 if not denied then raise exception 'bad cursor accepted'; end if;
end;
$$;
reset role;
update public.artist_memberships set is_active=false where profile_id='39222222-2222-4222-8222-222222222222';
set local role authenticated;
do $$
declare denied boolean:=false;
begin
 begin perform public.get_muse_inbound_review_snapshot('a1111111-1111-4111-8111-111111111111','gmail',null);
 exception when insufficient_privilege then denied:=true; end;
 if not denied then raise exception 'revoked membership allowed'; end if;
end;
$$;
reset role;
do $$
begin
 if has_function_privilege('anon','public.get_muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 or has_function_privilege('service_role','public.get_muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 or has_function_privilege('anon','crm_private.muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 or has_function_privilege('service_role','crm_private.muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 or not has_function_privilege('authenticated','public.get_muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 or not has_function_privilege('authenticated','crm_private.muse_inbound_review_snapshot(uuid,text,text)','EXECUTE')
 then raise exception 'grant leak or missing intended grant'; end if;
 if to_regprocedure('public.get_muse_inbound_review_snapshot(uuid)') is null
 or to_regprocedure('crm_private.muse_inbound_review_snapshot(uuid)') is null
 then raise exception 'legacy overload removed'; end if;
 raise notice 'All 133 Gmail references traversed, artist and channel scope enforced';
end;
$$;
rollback;
