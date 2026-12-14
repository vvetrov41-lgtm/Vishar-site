\set ON_ERROR_STOP on
do $$
begin
 if not exists(select 1 from pg_namespace where nspname='muse_inbound') then raise exception 'migration missing'; end if;
 if exists(select 1 from muse_inbound.accounts) or exists(select 1 from muse_inbound.bindings)
    or exists(select 1 from muse_inbound.messages) or exists(select 1 from muse_inbound.gmail_routes)
    or exists(select 1 from muse_inbound.meta_refs) then raise exception 'migration must not enroll accounts or capture messages'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='muse_inbound' and c.relkind='r' and not c.relrowsecurity)
 then raise exception 'missing RLS'; end if;
 if exists(select 1 from (values('anon'),('authenticated'),('service_role')) r(role_name)
    cross join (values('accounts'),('bindings'),('messages'),('observations'),('meta_refs'),('gmail_routes')) t(table_name)
    where has_table_privilege(r.role_name,'muse_inbound.'||t.table_name,'SELECT,INSERT,UPDATE,DELETE'))
 then raise exception 'direct queue table privilege leak'; end if;
 if exists(select 1 from (values('anon'),('authenticated')) r(role_name)
    where has_schema_privilege(r.role_name,'muse_inbound','USAGE')
       or has_function_privilege(r.role_name,'public.service_claim_muse_gmail_page(uuid,text,text)','EXECUTE'))
 then raise exception 'browser permission leak'; end if;
 if not has_function_privilege('service_role','public.service_claim_muse_gmail_page(uuid,text,text)','EXECUTE')
 then raise exception 'backend route missing'; end if;
 raise notice 'Installed migration is empty, RLS protected, backend-only';
end;
$$;
