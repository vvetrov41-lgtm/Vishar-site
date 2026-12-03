# Implementation Plan: Unified CRM Interface 1.0

## Baseline and boundaries
Spec: spec.md. Target: private CRM trunk agent/platform-telegram-self-service, verified baseline 4f4bd5e6bf70223c47c8715c490c8ca8978ee97b on 2026-12-03. Public main is a separate lineage (e8bfbff9771e0d8a7c564712d5ada46a3bdb03bd at audit). Recheck heads, open PRs and deployed SHA before each increment. Existing marketing, calculator and messaging work must not be overwritten. Do not release from public main.

Constitution: server authority, authorization first, ordered immutable migrations, exact-head CI, secret custody, separate release evidence and reversible scope. Existing approvals remain mandatory.

## Source evidence at baseline
- admin/src/App.tsx: separate capability-gated routes; preserve these boundaries.
- admin/src/pages/ClientDetailPage.tsx calls summariseClientWorkspace; admin/src/lib/client-workspace.ts derives next action from native conversation rows, appointment draft/proposed, selected project deposit. Does not account for email in those facts; only flags operator-side booking confirmation.
- admin/src/pages/EnquiryDetailPage.tsx groups enquiry email, fetches client conversations and linked appointments, but passes only status/intake/hasUpcomingAppointment to admin/src/lib/enquiry-next-action.ts; any upcoming appointment returns awaitAppointment regardless of confirmation state. Hypothesis confirmed in source, exact production lineage still unverified.
- admin/src/pages/EnquiriesPage.tsx: list uses assigned_to for unassigned badge, whereas DetailHeader resolves artist_id. These are distinct fields; do not rewrite assignments to make labels match.
- admin/src/pages/ClientsPage.tsx already batches artist links. Preserve bounded reads.
- admin/src/components/DetailContext.tsx already owns back navigation and artist context; extend/reuse rather than duplicate. ClientMobileTabs, StateViews, BookingPanel and BookingDisclosure already exist.
- admin/src/pages/InboxPage.tsx and lib/email-threads.ts provide channel-aware read and reply helpers; inspect existing contracts and delivery semantics before reusing.
- admin/src/styles.css already defines dark theme tokens, 44px tap, safe areas, card/list styles. No design-system package needed.
- admin/package.json provides vitest, typecheck, build and mobile layout check.
- docs/gpt-actions/operator-parity.mjs is the parity inventory. Presentation-only reuse does not create a new operator action; reconcile actual action changes before completion.

## Implementation slices
1. Reproduce with synthetic fixtures and trace exact deployed version. Normalize appointment confirmation and email/reply evidence; preserve unknown states. Keep artist-side and client-side confirmation distinct. Use existing display status helpers and provider truth; no inferred payment mutation. Resolve finance discrepancy by read-only reconciliation of actual project/payment records, then bounded correction only with verified authority.
2. Reuse existing UI primitives and tokens. Common record header/action section/status semantics with English/Russian labels. Distinguish artist ownership from staff assignment. Introduce bounded shared facts/adapters with explicit scope; same facts produce same action at equal scope. Keep booking, messaging, finance permissions and server checks.
3. Apply shared layout and batched list summaries to enquiry/client; keep existing route identifiers, filters, board and back/scroll behavior. Preserve actions and multiple-project context.
4. Shared project, estimate, placement, original brief and reference gallery; preserve storage paths and authorized signed-image reads. Do not rewrite originals or silently turn estimates into quotes.
5. Reuse canonical inbox evidence for messages and activity; distinguish unavailable from empty, provider identity and delivery. Common follow-ups/notes with audit trace.
6. Roll primitives out to remaining sections incrementally, avoid unrelated feature changes. Mobile checks with actual browser images and interaction; preserve existing themes.

## Data and server
Start with UI-only/read-only derivation. For any new batched RPC, inspect final ordered migrations, RLS, grants, artist/workspace scope, authorization and query performance; use additive migrations and backward-compatible consumers. No raw client data in repo, no real client test writes, no provider sends or changes in the initial slice. No finance data repair until source-of-truth and discrepancy are proven.

## Tests, release and rollback
Targeted failing regression then minimal fix; synthetic appointment, email, deposit, scope, denial and unavailable-state fixtures; EN/RU component tests; no N+1; npm test/typecheck/build and check:mobile-layout; actual viewport screenshots 375/390/430/440 plus desktop and keyboard. Required exact-head static-validation, Public site and Worker, Private CRM, Supabase migrations and pgTAP as applicable to protected trunk. Reconcile parity. Staging and production release via existing guarded immutable SHA lineage, readback Cloudflare deployment/configuration and Supabase migration head when applicable; smoke real existing records read-only. Prior immutable artifact/compatible database state is rollback path; never bypass release gates.

## Open verification
Current production SHA, effective finance/messaging RPCs and migrations, concurrent PR exact diffs, real viewport screenshot delivery, and theme behavior remain unverified. Initial diagnosis is source-based, not proof of production data corruption. No unresolved product ambiguity blocks synthetic regression work.
