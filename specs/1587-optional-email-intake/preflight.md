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
