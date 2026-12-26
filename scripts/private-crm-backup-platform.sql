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
