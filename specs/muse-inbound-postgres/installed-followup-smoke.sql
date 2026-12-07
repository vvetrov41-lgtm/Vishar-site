\set ON_ERROR_STOP on
do $$
begin
 if exists(select 1 from muse_inbound.recovery_inventory)
 or exists(select 1 from muse_inbound.recovery_tokens)
 or exists(select 1 from muse_inbound.meta_capture_policy)
 or exists(select 1 from muse_inbound.accounts)
 or exists(select 1 from muse_inbound.meta_refs) then raise exception 'migration enrolled or captured data'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='muse_inbound' and c.relkind='r' and not c.relrowsecurity)
 then raise exception 'private RLS missing'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 cross join (values('anon'),('authenticated'),('service_role')) r(role_name)
 where n.nspname='muse_inbound' and c.relkind='r'
 and has_table_privilege(r.role_name,c.oid,'SELECT,INSERT,UPDATE,DELETE'))
 then raise exception 'direct queue privilege leak'; end if;
 if has_function_privilege('anon','public.get_muse_inbound_review_snapshot(uuid)','EXECUTE')
 or has_function_privilege('service_role','public.get_muse_inbound_review_snapshot(uuid)','EXECUTE')
 or not has_function_privilege('authenticated','public.get_muse_inbound_review_snapshot(uuid)','EXECUTE')
 or has_function_privilege('anon','public.service_capture_muse_meta_refs(uuid,text,integer)','EXECUTE')
 or has_function_privilege('authenticated','public.service_capture_muse_meta_refs(uuid,text,integer)','EXECUTE')
 or not has_function_privilege('service_role','public.service_capture_muse_meta_refs(uuid,text,integer)','EXECUTE')
 then raise exception 'unexpected public RPC grants'; end if;
 raise notice 'Follow-up migration empty, private and correctly scoped';
end;
$$;
