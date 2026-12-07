\set ON_ERROR_STOP on
do $$
begin
 if exists(select 1 from muse_inbound.classification_delivery) or exists(select 1 from muse_inbound.gmail_enrollment)
 or exists(select 1 from muse_inbound.accounts) then raise exception 'migration created live data'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='muse_inbound' and c.relkind='r' and not c.relrowsecurity) then raise exception 'RLS missing'; end if;
 if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join (values('anon'),('authenticated'),('service_role')) v(role_name)
 where n.nspname='muse_inbound' and c.relkind='r' and has_table_privilege(v.role_name,c.oid,'SELECT,INSERT,UPDATE,DELETE')) then raise exception 'direct table privilege leak'; end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join (values('anon'),('authenticated'),('service_role')) v(role_name)
 where n.nspname='muse_inbound' and p.proname in ('enroll_gmail_initial','register_delivery','record_delivery_admission','persist_delivery_result','confirm_delivery_receipt') and has_function_privilege(v.role_name,p.oid,'EXECUTE')) then raise exception 'private execute grant'; end if;
 raise notice 'Delivery enrollment migration empty and private';
end;
$$;
