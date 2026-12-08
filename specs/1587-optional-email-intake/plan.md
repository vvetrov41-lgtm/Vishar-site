# Implementation plan

Planning baseline: integration branch agent/platform-telegram-self-service at 096eba1da94eaec95a28ec4e80e8fda60a1b19 as resolved by GitHub on 2026-12-08. Full checkout unavailable in planning session; no source-level conclusions or implementation claimed. Re-resolve current target and verify checkout before implementation.

1. Trace public intake separately from operator intake: current UI validation, Worker routes, server contracts, DB constraints, final effective RPCs, ordered migrations, grants, RLS, identity matching and notifications. Inspect both public producers where applicable. Record exact file/line evidence and affected scope; do not assume DB schema is the source of the observed requirement.
2. Implement the smallest compatible authenticated intake contract. Preserve public validation and trusted source resolution; derive artist scope server-side. Where DB evolution is required, use a new ordered migration, not edits to applied migrations. Handle null/blank normalization, supplied-email validation, match conflicts and idempotency.
3. Update manual CRM UI and plugin schemas/handlers (including crm_create_manual_enquiry and crm_create_enquiry_from_communication); reconcile docs/gpt-actions/operator-parity.mjs and generated schema operation limits. Retain optional field at entry and later edit. Coordinate with #1554 and #1586 without editing unrelated branches.
4. Trace downstream email assumptions, conversion and delivery; explicitly handle absent recipient. Preserve existing consent and provider routing; no automatic fallback send.
5. Run synthetic positive/negative SQL, API, UI and plugin tests, public intake regression, exact-head CI and independent review; follow existing release gates. Staging/production changes need separate approval and exact-environment readback.

Security checkpoints: public Origin/source checks and privileged RPC allow-list; server-derived artist and identity; grants/RLS/role checks; no fake addresses; no PII in fixtures/logs. Rollout order to be chosen after verified migration/schema compatibility analysis.
