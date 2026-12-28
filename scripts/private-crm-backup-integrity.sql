-- Metadata only; execute in the same exported snapshot as pg_dump.
-- Count every ordinary/partitioned table outside PostgreSQL system schemas.
-- Any permission error aborts the backup rather than concealing incomplete scope.
SELECT format('SELECT %L || E''\\t'' || count(*) FROM %I.%I;',
              n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema')
  AND n.nspname !~ '^pg_(toast|temp)'
  AND c.relkind IN ('r','p')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
