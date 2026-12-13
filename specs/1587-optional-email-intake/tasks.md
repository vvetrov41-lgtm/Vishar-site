# Tasks

- [x] T01 Capture owner-approved requirements and acceptance scenarios (spec.md; #1587).
- [x] T02 Record bounded implementation plan and safety constraints (plan.md).
- [x] T03 Verify exact checkout and stacked parent; trace all callers and effective migrations, grants, policies, matching and downstream contact assumptions (R1–R5).
- [x] T04 Reconcile spec with traced implementation and record exact affected files, compatibility and rollback strategy before code edits.
- [x] T05 Add regression tests for A1–A6, including idempotency and artist isolation.
- [x] T06 Implement authenticated intake changes and any required ordered migration; preserve public validation.
- [x] T07 Update CRM form and GPT/plugin contract, generated schemas and operator parity inventory.
- [x] T08 Verify no-email conversion and delivery handling; preserve all known contact details and linked history.
- [ ] T09 Run tests, exact-head CI, independent review and spec convergence. No production mutation without explicit release authorization.

Node Worker/GPT/MCP tests passed locally; pgTAP (`supabase test db`), `admin` vitest, `supabase/function-manifest.tsv` DB verification, and independent non-Antigravity review remain for CI/review. No production mutation or release performed.
