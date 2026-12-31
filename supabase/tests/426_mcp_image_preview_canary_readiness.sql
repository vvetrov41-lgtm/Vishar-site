-- Runs the photo-canary-dormant admission query itself. The text between the
-- predicate markers is readinessSql() verbatim; the guard test compares them.
begin;
select plan(7);

create function pg_temp.ready() returns boolean language sql as $predicate$
select count(distinct version) = 4 and (select count(*) = 7 and bool_and(encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\n-- owner: '||pg_get_userbyid(p.proowner)||E'\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') = x.hash)
      from (values ('crm_private.guard_image_preview_canary', '209859d96cf644c903c7d6c8b5f50a7cdf0d70f4f9e8665da4874f1c33dfbbd2'), ('public.gpt_consume_image_preview_permit', 'f4c1ae588c297c5f48d496d7bd98a50efc2d9611230651785a75313decb7f446'), ('public.service_admit_image_preview_canary', '7a74852a3f6f79c7c018b0c8a398d06282998e609fb74e5969e778a7ae87fe1b'), ('public.service_admit_image_preview_canary_exact', 'fc3183333f729061b06613dd993aacf46550a47b2fdcf5321376b07248d29871'), ('public.service_read_image_preview_canary', 'e766f78ddfbbce3291460f3c8ef803c3c7af493cf66f391b9c779ac7a95dab73'), ('public.service_stop_image_preview_canary', 'bf217c11c030873e2053aaeeb746f3335e652320893e12a2d951b8faceafff0d'), ('public.service_verify_image_preview_canary', 'b0f419b1b9588d8ae698e46d662ec9399a42cd40bc7c4bcdb17af53ef64a6a0a')) x(name, hash)
      join pg_proc p on p.pronamespace::regnamespace::text || '.' || p.proname = x.name)
    and (select count(*) = 3 and bool_and(c.relrowsecurity and pg_get_userbyid(c.relowner) = 'postgres'
        and not exists (select 1 from unnest(array['anon','authenticated','service_role','authenticator']) r
          where has_table_privilege(r, c.oid, 'select,insert,update,delete,truncate,references,trigger')
            or has_any_column_privilege(r, c.oid, 'select,insert,update,references')))
      from pg_class c where c.relnamespace = 'crm_private'::regnamespace and c.relname in ('mcp_image_preview_canary_gate','mcp_image_preview_canary_permit','mcp_image_preview_canary_event'))
    and (select count(*) = 6 and count(t.oid) = 6
      from unnest(array['mcp_image_preview_canary_gate','mcp_image_preview_canary_permit','mcp_image_preview_canary_event']) as x(tbl)
      cross join (values ('guard_row', 27), ('guard_truncate', 34)) as y(name, type)
      left join pg_trigger t on t.tgrelid = to_regclass('crm_private.' || x.tbl) and t.tgname = y.name
        and t.tgtype = y.type and t.tgenabled = 'O' and not t.tgisinternal
        and t.tgfoid = to_regprocedure('crm_private.guard_image_preview_canary()')
        and t.tgqual is null and t.tgattr::text = '' and t.tgnargs = 0)
    and (select count(*) = 6 from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and c.relnamespace = 'crm_private'::regnamespace and c.relname in ('mcp_image_preview_canary_gate','mcp_image_preview_canary_permit','mcp_image_preview_canary_event'))
    and (select count(*) = 1 and bool_and(state = 'CLOSED' and active_slot is null) from crm_private.mcp_image_preview_canary_gate)
    and not exists (select 1 from crm_private.mcp_image_preview_canary_permit)
    and not exists (select 1 from crm_private.mcp_image_preview_canary_event) as available from supabase_migrations.schema_migrations where version in ('20261223084100', '20261225120000', '20261227100500', '20261228230000')
$predicate$;

select ok(pg_temp.ready(), 'the migrated database is admitted');

grant select (actor_profile_id) on crm_private.mcp_image_preview_canary_permit to authenticated;
select ok(not pg_temp.ready(), 'a column grant is refused');
revoke select (actor_profile_id) on crm_private.mcp_image_preview_canary_permit from authenticated;

grant update (state) on crm_private.mcp_image_preview_canary_gate to public;
select ok(not pg_temp.ready(), 'a column grant inherited from PUBLIC is refused');
revoke update (state) on crm_private.mcp_image_preview_canary_gate from public;

drop trigger guard_row on crm_private.mcp_image_preview_canary_permit;
create trigger guard_row before update on crm_private.mcp_image_preview_canary_permit
  for each row execute function crm_private.guard_image_preview_canary();
select ok(not pg_temp.ready(), 'a row guard that no longer covers DELETE is refused');
drop trigger guard_row on crm_private.mcp_image_preview_canary_permit;
create trigger guard_row before update or delete on crm_private.mcp_image_preview_canary_permit
  for each row execute function crm_private.guard_image_preview_canary();

-- Six triggers in total, but one table lost its own guard.
drop trigger guard_truncate on crm_private.mcp_image_preview_canary_gate;
create trigger guard_extra before truncate on crm_private.mcp_image_preview_canary_event
  for each statement execute function crm_private.guard_image_preview_canary();
select ok(not pg_temp.ready(), 'a table without its truncate guard is refused');
drop trigger guard_extra on crm_private.mcp_image_preview_canary_event;
select ok(not pg_temp.ready(), 'a missing truncate guard is refused');
create trigger guard_truncate before truncate on crm_private.mcp_image_preview_canary_gate
  for each statement execute function crm_private.guard_image_preview_canary();

select ok(pg_temp.ready(), 'the restored contract is admitted again');

select * from finish(true);
rollback;
