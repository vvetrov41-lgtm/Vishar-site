-- Metadata and OFF controls for the 20261229090000 receipt custody release. One row, one JSON
-- value, no message content or identifiers. Read by the protected gate on
-- production and by the isolated restore rehearsal, before and after the apply.
with tables as (
  select c.* from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'crm_private' and c.relkind = 'r'
    and c.relname = 'mcp_image_preview_switch_receipt'
), private_funcs as (
  select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'crm_private' and p.proname in ('image_switch_receipt_canonical','image_switch_exact_keys','image_switch_uuid_field','image_switch_annotations','image_switch_validate_on_tuple')
), wrappers as (
  select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('service_store_image_preview_switch_receipt','service_read_image_preview_switch_receipt','service_image_preview_switch_custody_state','service_admit_image_preview_canary_exact')
)
select json_build_object(
  'tables', (select count(*) from tables),
  'rls', (select count(*) from tables where relrowsecurity),
  'table_owners', (select count(*) from tables where relowner = 'postgres'::regrole),
  'table_grants', (select count(*) from tables c where exists (select 1
      from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a where a.grantee <> c.relowner)
    or exists (select 1 from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'authenticator')
      and (has_table_privilege(r.oid, c.oid, 'select,insert,update,delete,truncate,references,trigger')
        or has_any_column_privilege(r.oid, c.oid, 'select,insert,update,references')))),
  'table_policies', (select count(*) from pg_policy where polrelid in (select oid from tables)),
  'private_functions', (select count(*) from private_funcs),
  'private_grants', (select count(*) from private_funcs p where exists (select 1
      from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee <> p.proowner) or exists (select 1 from pg_roles r where r.rolname in ('anon','authenticated','service_role','authenticator') and has_function_privilege(r.oid,p.oid,'execute'))),
  'wrappers', (select count(*) from wrappers),
  'service_only_wrappers', (select count(*) from wrappers p where p.prosecdef and p.proowner = 'postgres'::regrole
    and has_function_privilege('service_role', p.oid, 'execute')
    and not has_function_privilege('anon', p.oid, 'execute')
    and not has_function_privilege('authenticated', p.oid, 'execute')
    and not has_function_privilege('authenticator', p.oid, 'execute')
    and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where a.grantee not in (p.proowner, 'service_role'::regrole))),
  'triggers', (select count(*) from pg_trigger t where not t.tgisinternal and t.tgenabled='O'
    and t.tgrelid=to_regclass('crm_private.mcp_image_preview_switch_receipt')
    and t.tgfoid=to_regprocedure('crm_private.guard_image_preview_canary()')
    and t.tgqual is null and t.tgattr::text='' and t.tgnargs=0
    and ((t.tgname='guard_row' and t.tgtype=27) or (t.tgname='guard_truncate' and t.tgtype=34))),
  'all_triggers', (select count(*) from pg_trigger t where not t.tgisinternal
    and t.tgrelid=to_regclass('crm_private.mcp_image_preview_switch_receipt')),
  'photo_closed', (select count(*)=1 and coalesce(bool_and(state='CLOSED' and active_slot is null),false) from crm_private.mcp_image_preview_canary_gate),
  'photo_permits', (select count(*) from crm_private.mcp_image_preview_canary_permit),
  'photo_events', (select count(*) from crm_private.mcp_image_preview_canary_event),
  'owner_members', (select count(*) from pg_roles r where r.rolname in ('anon', 'authenticated', 'service_role', 'authenticator')
    and pg_has_role(r.oid, 'postgres', 'member')),
  -- The consumed pilot stays disabled and its six calls stay spent.
  'pilot_off', (select count(*) = 1 and coalesce(bool_and(not enabled), false)
    from crm_private.clef_reply_shadow_residual_admission),
  'reservations', (select count(*) from crm_private.clef_reply_shadow_budget_ledger),
  -- Compared before and after: the release changes no admission or switch.
  'controls_sha256', encode(sha256(convert_to(concat_ws('|',
    (select jsonb_agg(to_jsonb(a) order by to_jsonb(a)::text) from crm_private.conversation_reply_evidence_admission a),
    (select jsonb_agg(to_jsonb(a) order by to_jsonb(a)::text) from crm_private.clef_reply_shadow_admission a),
    (select jsonb_agg(to_jsonb(a) order by to_jsonb(a)::text) from crm_private.clef_reply_shadow_residual_admission a),
    (select jsonb_agg(to_jsonb(a) order by to_jsonb(a)::text) from crm_private.mcp_image_preview_canary_gate a)
  ), 'UTF8')), 'hex')
)::text as state;
