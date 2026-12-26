-- Metadata only; execute in the same exported snapshot as pg_dump.
-- Count every ordinary/partitioned table in the CRM and auth/storage/ledger
-- schemas. A permission error aborts the backup, never hides a table.
SELECT format('SELECT %L || E''\\t'' || count(*) FROM %I.%I;', 
              n.nspname || '.' || c.relname, n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','crm_private','auth','storage','supabase_migrations')
  AND c.relkind IN ('r','p')
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
