-- Metadata only, stored encrypted. Compare role attributes, memberships and
-- extension identity from the same exported snapshot after the full restore.
SELECT 'extension' || E'\t' || e.extname || E'\t' || e.extversion || E'\t' || n.nspname
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
ORDER BY e.extname COLLATE "C";
SELECT 'role' || E'\t' || rolname || E'\t' ||
 jsonb_build_array(rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
                   rolreplication, rolbypassrls, rolconnlimit,
                   coalesce((rolvaliduntil AT TIME ZONE 'UTC')::text,''))::text
FROM pg_roles WHERE rolname !~ '^pg_'
ORDER BY rolname COLLATE "C";
SELECT 'membership' || E'\t' || jsonb_build_array(granted.rolname, member.rolname,
 grantor.rolname, m.admin_option, m.inherit_option, m.set_option)::text
FROM pg_auth_members m
JOIN pg_roles granted ON granted.oid=m.roleid
JOIN pg_roles member ON member.oid=m.member
JOIN pg_roles grantor ON grantor.oid=m.grantor
WHERE granted.rolname !~ '^pg_' OR member.rolname !~ '^pg_'
ORDER BY granted.rolname COLLATE "C", member.rolname COLLATE "C", grantor.rolname COLLATE "C",
 m.admin_option,m.inherit_option,m.set_option;

-- The database owner confers implicit pg_database_owner rights. A logical
-- pg_restore into an existing bootstrap database does not restore this owner.
-- Capture it and the public schema ACL so the disposable restore can reproduce
-- the actual permission boundary rather than grant the migrator extra access.
SELECT 'database_owner' || E'\t' ||
 jsonb_build_array(d.datname, pg_get_userbyid(d.datdba))::text
FROM pg_database d WHERE d.datname=current_database();
SELECT 'public_schema_owner_acl' || E'\t' ||
 jsonb_build_array(n.nspname, pg_get_userbyid(n.nspowner), n.nspacl IS NULL,
  coalesce((SELECT jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),
   CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
   a.privilege_type,a.is_grantable)
   ORDER BY pg_get_userbyid(a.grantor) COLLATE "C",
   (CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END) COLLATE "C",
   a.privilege_type COLLATE "C",a.is_grantable)
   FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a),'[]'::jsonb))::text
FROM pg_namespace n WHERE n.nspname='public';
