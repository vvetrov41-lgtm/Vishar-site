-- FR-003 (#1429): the single-statement reader behind the deposit evidence panel (#1689).
--
-- Read-only and dormant: nothing calls it until the frontend flag
-- VITE_PAYMENT_EVIDENCE_READER_ENABLED is on. SECURITY INVOKER, so the caller's existing RLS
-- decides which payment_requests and payment_transactions are visible (0018), and projects (0019).
-- No new capability, no table grant, nothing for anon or service_role. It returns raw ledger rows;
-- how a succeeded or failed adjustment counts is decided by the reader's consumer.
--
-- `access.finance_view` is false for no right, a project the caller cannot see and a project that
-- does not exist, and the three are not distinguishable. Rows are returned only when it is true.
--
-- The frontend pins md5(prosrc) of this body (f6782dc1e9e43337382dd05a751ddab9). Changing anything
-- between the dollar quotes, whitespace included, needs that pin changed with it.
create or replace function public.payment_evidence_snapshot_v1(p_project_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $$
  with access as (
    select exists (
      select 1
      from public.projects p
      where p.id = p_project_id
        and public.can_view_artist_finance(p.artist_id)
    ) as finance_view
  ),
  req as (
    select r.id, r.purpose, r.amount, r.currency, r.status
    from public.payment_requests r
    where r.project_id = p_project_id
      and (select finance_view from access)
  ),
  led as (
    select t.id, t.payment_request_id, t.transaction_type, t.direction, t.amount, t.currency, t.status
    from public.payment_transactions t
    where t.payment_request_id in (select id from req)
  ),
  me as (
    select p.proname, md5(p.prosrc) as body_md5, p.prosecdef, p.provolatile, p.proconfig
    from pg_catalog.pg_proc p
    where p.oid = 'public.payment_evidence_snapshot_v1(uuid)'::regprocedure
  )
  select jsonb_build_object(
    'contract', 'r23-evidence-reader-v1',
    'reader', (select jsonb_build_object(
        'name', me.proname,
        'body_md5', me.body_md5,
        'security_definer', me.prosecdef,
        'volatility', me.provolatile::text,
        'config', to_jsonb(me.proconfig)) from me),
    'project_id', p_project_id,
    'access', jsonb_build_object('finance_view', (select finance_view from access)),
    'snapshot', pg_current_snapshot()::text,
    'requests', coalesce((select jsonb_agg(to_jsonb(req) order by req.id) from req), '[]'::jsonb),
    'request_count', (select count(*) from req),
    'ledger', coalesce((select jsonb_agg(to_jsonb(led) order by led.id) from led), '[]'::jsonb),
    'ledger_count', (select count(*) from led)
  )
$$;

revoke all on function public.payment_evidence_snapshot_v1(uuid) from public, anon, authenticated, service_role;
grant execute on function public.payment_evidence_snapshot_v1(uuid) to authenticated;
