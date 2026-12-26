-- Metadata only, stored encrypted. Needed to reproduce role/extension runtime.
SELECT 'extension' || E'\t' || e.extname || E'\t' || e.extversion || E'\t' || n.nspname
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
ORDER BY e.extname COLLATE "C";
SELECT 'role' || E'\t' || rolname
FROM pg_roles WHERE rolname !~ '^pg_'
ORDER BY rolname COLLATE "C";
