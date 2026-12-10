# Intake preflight evidence — 2026-12-08

PR #1588; inspected integration base 096eba1da94eaec95a28ec4e80e8fdaef60a1b19. GitHub recursive tree returned 3135 entries, not truncated. Read pinned files through connector; full checkout still unavailable (local GitHub DNS failed). This is partial T03 evidence, not complete source tracing or implementation approval.

## Confirmed layers

- `workers/lib/gpt-full-actions.js:139–156,525–540`: both manual and conversation enquiry POSTs reject missing email before RPC. Retain name, privacy and idempotency checks.
- `docs/gpt-actions/unified/openapi.crm-core.yaml:338–347` and `openapi.communications.yaml:345–354`: required array includes email. Reconcile all production/generated schemas and actual plugin contract.
- `admin/src/lib/manual-intake-api.ts:3–9,53–62`: request type requires string email and calls trim unconditionally. UI callers must be traced; `admin/src/test/manual-intake-page.test.tsx` currently has role visibility coverage.
- `supabase/migrations/0038_manual_crm_enquiry_intake.sql:84–88` and `20260908002000_workspace_client_intake.sql:92–96`: older manual definitions require email. Later changes must be traced, not replaced from these historical definitions.
- Read-only production catalog confirms nullable text columns clients.email, clients.email_normalized, enquiries.submitted_email. No need to relax NOT NULL on these columns; check remaining constraints/triggers.
- Live `public.create_manual_enquiry(uuid,uuid,jsonb,jsonb,boolean)` explicitly rejects absent email, then uses email/phone for workspace match and advisory locks. It currently normalizes absence to empty string before validation; use NULL in persisted fields without breaking existing valid-email fingerprint/replay semantics.
- Live `create_enquiry_from_communication` locks conversation, checks active artist and manage access, calls manual intake, then rejects a different resolved client. It does not use linked client as authoritative input to matching. Current matching is email/phone only, so Instagram-only support needs a verified identity strategy, not merely removal of required checks.
- Live GPT wrapper functions derive active CRM artist and validate conversation scope. Catalog confirms anonymous EXECUTE denied for both wrappers and both operator RPCs; authenticated EXECUTE allowed. Public trusted intake RPC denies both anon and authenticated EXECUTE. Public form validation and full grant/RLS/role/trigger audit remain open.

## Required next implementation decisions
1. Preserve existing valid-email replay compatibility and enforce server-owned linked-client identity within authorized workspace/artist, including conflict/ambiguity rejection. Define Instagram normalization/matching only after inspecting provider contact provenance and existing matching contracts.
2. Audit no-email downstream delivery, client/contact dedupe, constraints, public intake Worker and effective migration ordering. Keep public validation unchanged.
3. Exact checkout and source tracing remain mandatory before runtime code edits; generate ordered migration using approved tooling, then test negative/positive cases and publish plugin schema only after server compatibility. No direct production DDL.
4. Existing client privacy acknowledgement remains a separate requirement; missing email is not permission to fabricate it.

No data or runtime changes; no tests claimed. Resume T03, then T04. No customer identifiers in evidence.

## Further verified preflight — 2026-12-08 10:17 UTC

- `admin/src/pages/EnquiriesPage.tsx:183–199,456–463`: manual submission explicitly requires name + email; English copy claims valid email mandatory. Remove only the operator-only requirement, retain email input and update all locales.
- `admin/src/pages/ConversationPage.tsx:82–87,1259–1261,1286–1290`: conversation promotion has mandatory email help text, HTML required attribute and disabled-submit predicate. Server-owned linked conversation identity must be resolved before imposing manual contact requirements.
- `admin/src/lib/communications-api.ts:488–492`: calls `create_enquiry_from_communication`. No change to this shared API file is assumed necessary.
- Existing regression targets: `supabase/tests/193_manual_crm_intake.sql` (grants, replay, denied artist, privacy and role), `221_communications_inbox.sql` (promotion and different-client conflict), `265_gpt_communications_inbox.sql`, `278_workspace_client_isolation.sql`, `340_standalone_client_cards.sql`, `030_intake.sql` (public regression); `scripts/test-gpt-full-actions.mjs:94–110,417–448` (actual routing and no caller-selected artist); `admin/src/test/manual-intake-api.test.ts`, `manual-intake-page.test.tsx`, `inbox.test.tsx`. Extend the current suites instead of replacing old coverage.
- Parity inventory `docs/gpt-actions/operator-parity.mjs:107,194` already lists both bounded operations. Preserve those operation IDs and authorization; check current/generated inventory and actual deployment schema rather than introducing a parallel API.
- Fresh GitHub check: PR #1588 still draft, base 096eba1da94eaec95a28ec4e80e8fdaef60a1b19. Open PR #1573 exact head aea60c2fc17690cfa62f37a1aa1830884e0cd21f changes communications-api.ts and operator-parity.current.mjs (visible first 100 files, list may be incomplete). Coordinate before changing shared files and migration order; do not copy #1573 into this PR or claim conflict-free status. #1574, #1563 and #1429 checked on returned file lists, no listed direct target overlap. Full claims checker not runnable here.
- Fresh local environment check: git ls-remote fails DNS for github.com; no full checkout or Supabase CLI. Source-level implementation and migration generation must run in an environment with verified checkout. Do not use production SQL for DDL or tests.

Next: handoff to Dot via existing PR workflow, no new schedule or paid routing. Start with checkout verification and full write-claim comparison, then T03/T04. Preserve #1573 work. Dot acceptance/execution not yet observed.

### Mixed-version rollout gate (before changing any production setting)

The previous Worker can classify a database missing-email refusal as a generic enquiry rejection and invoke emergency email. The new Worker must not ask the previous database to reconcile a blank-email request, because the old RPC can create a fresh row before returning `replayed: false`. Do not rely on a schema-first rollout with the old Worker still active.

1. Independently review and release the new Worker with `BOOKING_GUARDED_LEGACY_EMAIL_REPLAY` absent/false. It rejects blank email before any persistence RPC or emergency dispatch. Valid-email fallback retains its existing behavior. Read back the exact production Worker version and default-off policy using the protected release checks.
2. Apply and verify the ordered database migration through the protected release. Confirm the exact schema version and blank-email guard without client mutations. Keep nullable fields and existing records on any app rollback; do not roll back to the previous Worker while the new schema is active.
3. Release the matching verified Admin/plugin after the schema is confirmed. Enable historical blank-email receipt lookup only as a separate, verified subsequent flag step once the guarded database is active. Missing confirmation leaves it disabled. Test the staged policy and rollback in a disposable environment; do not send synthetic enquiries or emergency email to production.
