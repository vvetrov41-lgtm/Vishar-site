# Implementation Plan: WhatsApp-linked Google Contact sync

## Specification

- Spec: `specs/whatsapp-google-contact-sync/spec.md`
- Target repository: `vvetrov41-lgtm/Vishar-site`
- Target branch/PR: `agent/whatsapp-google-contact-sync`, PR to `agent/platform-telegram-self-service`
- Original implementation base: `de181914ed5ad46c8303709748881f314bff6284`.
- 2026-09-20 extension base: `agent/platform-telegram-self-service@2ab4e7f42c4ae99b88c46e820e81f547abb4341e`; extension branch `agent/google-contacts-whatsapp-preferred-intake`. Head is reverified before each write stage.

## Constitution check

- Server authority -> WhatsApp webhook/browser values never select artist, client, Google account, or credentials. Trigger starts only after authoritative conversation linkage and the worker re-resolves database state.
- Authorization before capability -> the existing per-artist Google route/account pin remains authoritative; new service RPCs are backend-only.
- Ordered database evolution -> add the outbox enum value in a separate migration before any migration uses it; never alter production-applied migrations.
- Exact-head evidence -> implementation and completion claims use the exact feature head and exact-head GitHub Actions.
- Durable external delivery -> reuse `integration_outbox` leasing/retry semantics; Google failure cannot roll back communication state.
- Secret custody -> reuse encrypted Calendar OAuth token KV; no token enters Postgres/browser/logs.
- Deployment separate evidence -> code/CI do not prove People API availability, Google consent, Cloudflare deployment, or production behavior.
- Bounded/reversible rollout -> capability is disabled until the Google OAuth callback records Contacts permission; disconnect disables it.
- Specification traceability -> tests and rollout tasks map back to FR/SR/AC identifiers.

## Current-state evidence

- Entry points:
  - Production trigger `communication_conversations_auto_link_whatsapp` runs `crm_private.auto_link_whatsapp_conversation_client()` before insert/update and sets `client_id` + `link_state='linked'` only after a unique authoritative WhatsApp client match.
  - Existing after-link trigger `communication_conversations_enqueue_client_ai` proves a non-blocking post-link side-effect pattern.
  - Google OAuth is served by `workers/calendar-public-oauth.js` / `workers/calendar-oauth.js`; scheduled Google projection runs through the same Worker.
- Database objects/migrations:
  - `public.integration_outbox` already provides dedupe key, client/artist ownership, claim lease, retry count, backoff and terminal states.
  - `public.outbox_kind` currently ends with `meta_conversion`; no Contacts kind exists.
  - `public.resolve_outbox_route` maps Calendar kinds to the artist's enabled `calendar/google` integration.
  - Production migration head observed 2026-09-17: `20260915211500_crm_ai_multi_enquiry_operator_ack`.
  - Retained staging migration head observed 2026-09-17: `0044_monzo_payment_url_validator`, materially behind production.
- Authorization boundary:
  - Conversation/client workspace links are guarded server-side.
  - Google OAuth start requires Supabase actor session + manage-integrations capability; callback re-resolves capability and pins the Google account.
  - `resolve_outbox_route` is backend-only.
- Durable state boundary:
  - WhatsApp communication and client linkage commit independently from provider projections.
- Provider/integration path:
  - OAuth tokens live encrypted in `CALENDAR_OAUTH_TOKENS` KV under per-artist keys.
  - Current requested scopes are `openid email calendar.events calendar.calendars.readonly`; Contacts write scope is not yet requested.
  - Production Google Worker is `vishar-calendar-production` at `calendar.vishartattoo.com`. Repository production config is inert by default; fail-closed release workflow generates the enabled cron config.
- Existing tests:
  - Calendar worker/OAuth/rate-limit/production-config tests are part of `npm run test:worker`.
  - CRM admin tests/typecheck/build and Supabase pgTAP run in `CRM and booking validation`.
- Relevant ADR/docs:
  - `docs/ai/security-boundaries.md`, Calendar boundary.
  - `docs/ai/branch-workflow.md`.
  - `docs/gpt-actions/operator-parity.mjs`.
- Unknown or externally unverifiable state:
  - No Cloudflare connector is available in this ChatGPT environment. Actual Worker bindings/triggers must therefore be read back through the protected GitHub production workflow before/after deployment.
  - Whether Google People API is enabled in the current Google Cloud project is not yet proven. Provider acceptance will determine this without exposing credentials.
  - Device-level Google Contacts sync on the artist's iPhone cannot be server-controlled.

## Proposed design

Use the existing per-artist Google OAuth account as the credential authority, while adding an explicit Contacts-sync capability flag and a dedicated Contacts outbox kind. Do not create a second Google login or token store.

A post-link database trigger performs only a durable enqueue. The Google Worker later claims the job, re-reads current trusted client/conversation state, resolves the artist's existing Google integration, verifies Contacts permission in the encrypted token record, checks Google Contacts for an exact canonical E.164 match, and creates a contact only when none exists.

### Data model and migrations

- New/changed objects:
  - Add `google_contact_create` to `public.outbox_kind` in its own migration.
  - Add backend-only helper/trigger functions to enqueue a create job when a WhatsApp conversation becomes linked.
  - Add backend-only reconciliation function so granting Contacts permission can enqueue existing linked WhatsApp clients without fake traffic.
  - Add backend-only `claim_google_contact_outbox` and `record_google_contact_outbox_result` RPCs.
  - Extend `resolve_outbox_route` so `google_contact_create` resolves to the owning artist's existing Google Calendar integration.
  - Extend Calendar integration configuration with a boolean `google_contacts_sync` capability flag while preserving `oauth_scope='calendar.events'` compatibility expected by the existing Calendar route validator.
- Migration ordering/compatibility:
  - Migration A adds enum value only.
  - Migration B creates functions/index/trigger and replaces only the final effective `resolve_outbox_route` definition.
  - Both are additive; old Workers ignore the new kind.
- RLS/grants/RPC implications:
  - Claim/ack/capability RPCs are `SECURITY DEFINER`, service-backend-only, revoked from public/anon/authenticated and executable only by service role.
  - No generic table or arbitrary RPC proxy is added.
- Backfill or rollout needs:
  - No unconditional backfill during migration.
  - Successful OAuth consent for Contacts enables the capability and performs a bounded reconciliation of currently linked WhatsApp clients for that artist.

### Server/Worker layer

- Routes/handlers:
  - Existing Google OAuth start/callback/disconnect routes remain the only provider-consent surface.
  - Scheduled Worker adds a third drain beside appointment and availability drains.
- Validation:
  - Job must resolve to an active artist, non-archived client, valid E.164 `phone_normalized`, bounded non-empty name, and an existing linked WhatsApp conversation for the same artist/client.
  - Provider route must be Google, existing integration must be enabled, account pin must match encrypted token, and `google_contacts_sync` must be true.
  - Encrypted token scope must include `https://www.googleapis.com/auth/contacts`.
- Trusted routing/ownership resolution:
  - Outbox stores IDs only. Claim RPC returns the minimal current contact projection after authoritative joins.
- Idempotency/concurrency:
  - Stable dedupe key per artist/client prevents duplicate CRM jobs.
  - `FOR UPDATE ... SKIP LOCKED` leasing prevents concurrent processing.
  - People API `searchContacts` is warmed before exact E.164 comparison; exact canonical phone match is success-equivalent and never mutated.
  - Mutations for one Google account remain sequential.
  - Ambiguous/transient provider failures retry only through the outbox; every retry performs duplicate detection before create.

### CRM/UI layer

- User interactions:
  - Rename/copy the Calendar connection explanation so it truthfully states that the same Google authorization is also used to add linked WhatsApp clients to Google Contacts.
  - Reconnect action is used to grant the new Contacts permission.
- Authorization assumptions that MUST be enforced server-side:
  - UI copy does not enable capability; only successful OAuth callback + backend metadata update can do so.
- Loading/error states:
  - Existing connection status remains; Contacts permission/configuration errors use safe machine error codes and reconnect-required semantics where appropriate.

### External integrations

- Provider: Google People API v1.
- Credential custody: existing encrypted per-artist Google refresh-token envelope in Cloudflare KV.
- Retry/acknowledgement:
  - Search uses `people:searchContacts` with `readMask=phoneNumbers`; creation uses `people:createContact`.
  - Same-user People API mutations are sequential, as required by Google.
- Failure handling:
  - 429/5xx/timeouts -> retryable.
  - expired/revoked OAuth, missing Contacts scope, account mismatch, provider-route mismatch, invalid job -> terminal/reconnect as appropriate.
  - pre-existing exact phone -> success with `existing` result, no write.

### Observability and audit

- Durable activity/audit evidence:
  - Record safe result code and attempt count against outbox/client IDs through existing activity logging.
  - No names, phone numbers, emails, message bodies or provider tokens in logs.
- Logs/metrics:
  - Scheduled drain logs aggregate claimed/created/existing/failed/unrecorded counts only.

## Security review

- Browser-controlled values: not authoritative; OAuth start requires CRM session and the DB resolves artist.
- Artist/workspace authorization: claim RPC verifies owning artist/client/link; provider route resolves from outbox artist.
- Privileged RPC/service-role paths: new RPCs are narrowly scoped to one outbox kind and one capability flag.
- RLS and grants: no browser writes to outbox/provider routing are introduced.
- Secrets/tokens: remain encrypted KV/Worker-only.
- Cross-tenant leakage risk: route/account/client relation is revalidated before every provider write.
- Denial-path tests: cross-artist job, unlinked conversation, archived client, missing scope, disabled capability, account mismatch, invalid phone and stale lease.

## Test strategy

- Unit/contract tests:
  - New `scripts/test-google-contacts-worker.mjs` covers scope validation, exact-phone existing skip, create payload minimization, transient/fatal errors, token/account routing and drain acknowledgement.
  - Extend Calendar OAuth tests for Contacts scope and capability enable/disable calls.
  - Extend Calendar production config tests so the Google worker's new drain remains within the existing secret/KV boundary.
- pgTAP/database tests:
  - New focused test file for enqueue conditions, dedupe, cross-artist denial, claim leasing, acknowledgement retry/dead behavior and reconciliation.
- CRM/typecheck/build tests:
  - Update Calendar connection copy/tests; run admin test/typecheck/build.
- denial/security tests:
  - Ensure unmatched WhatsApp never enqueues; browser/authenticated role cannot call backend claim/ack/capability RPCs.
- integration/smoke tests:
  - Provider calls mocked in CI.
  - Production acceptance uses legitimate linked client data or a non-fabricated controlled path.
- exact-head CI required:
  - Static Validation.
  - CRM and booking validation.
  - Other release-required workflows named by the production release gate for the exact canonical/release SHA.

## Rollout plan

1. Implement on bounded feature branch and open PR to current canonical CRM branch.
2. Run exact-head CI. Because retained staging is schema-stale, do not apply only the tail migrations there; rely on fresh local Supabase reset/pgTAP and Worker contract tests until a production-compatible staging path is available.
3. Merge only after current canonical base is rechecked and exact-head validation is green.
4. Use the existing fail-closed private production release/migration path for the additive DB migrations and Google Worker deployment; perform dry-run/readback before mutation.
5. Reconnect the artist's Google account once to grant Contacts scope if the existing refresh token lacks it. This provider consent is the only expected human action.
6. Verify capability flag, outbox reconciliation, Worker drain, safe provider result and actual Google contact creation using legitimate client data; then verify device/WhatsApp display separately if Google Contacts sync is enabled on the phone.

## Rollback/reference plan

- Before OAuth reconnect/capability enable, the new trigger produces no Contacts jobs.
- Disable `google_contacts_sync` for the artist to stop new provider writes without disabling CRM/WhatsApp.
- Disable the scheduled Google drain/roll back Worker to the previous exact deployment if provider behavior is unsafe; already durable CRM state remains intact.
- Additive enum values are not removed in rollback. New kind can remain inert.
- No automatic Google-contact deletion occurs during rollback.

## Risks

| Risk | Consequence | Mitigation |
| --- | --- | --- |
| Google search cache lags a just-created contact after an ambiguous network result | duplicate contact on retry | warm search, exact canonical E.164 check on every attempt, sequential mutations, bounded retry/backoff; treat only verified no-match as create |
| Existing Google OAuth consent lacks Contacts scope | jobs cannot write | capability stays disabled until successful reconnect with scope |
| People API not enabled in Google Cloud project | provider returns configuration/permission failure | fail closed; verify during release before enabling reconciliation |
| Retained staging schema is far behind production | tail migration could be unsafe in staging | do not mutate stale staging; require local full migration/pgTAP plus production release dry-run and readback |
| Device does not sync the authorised Google Contacts account | contact exists in Google but WhatsApp still shows number | server acceptance separates provider creation from device-level sync; final device setting is explicit |
| Contacts permission is broader than Calendar permission | unexpected consent surprise | truthful CRM copy and explicit Google consent; no hidden scope escalation |

## Plan completion gate

- Current target/base SHA recorded and will be rechecked before implementation writes.
- Every material requirement maps to database, Worker, UI, tests or rollout.
- Trust boundaries and service-only RPCs are explicit.
- Enum migration ordering and stale-staging constraint are explicit.
- Code/CI, provider consent, deployment and device acceptance are separate evidence stages.


## 2026-09-20 extension: enquiry-selected WhatsApp

### Patch plan

The existing linked-conversation path remains intact. Add a second authoritative eligibility proof from durable enquiry intake without widening provider routing or credential authority.

1. Add one forward-only migration after production head `20260920160027`.
2. Centralize Google Contact eligibility in a private predicate that requires an active same-workspace client with valid E.164 phone plus either:
   - an authoritative linked WhatsApp conversation for that artist/client; or
   - a durable enquiry for that artist/client with `submitted_preferred_contact='WhatsApp'`, `client_identifier_conflict=false`, and submitted phone normalizing to the client's current canonical phone.
3. Replace the effective enqueue, claim and reconciliation functions to use that predicate.
4. Add an `AFTER INSERT` enquiry trigger that only attempts enqueue for explicit WhatsApp preference and swallows enqueue failures so intake remains durable.
5. Extend pgTAP coverage for an enquiry-only happy path, non-WhatsApp denial, identifier-conflict denial, phone-mismatch denial, trigger existence, dedupe and claim validity.
6. Run exact-head CI, recheck canonical drift, merge, then use the existing fail-closed database rollout/readback path. No Worker/provider code change is required for this extension.

### Trust-boundary analysis

The public form still does not select artist, workspace, Google account, credential, or provider route. Artist ownership is server-derived by the existing trusted booking-source/intake path. The new signal is only the user's explicit communication preference, and it is accepted as contact eligibility only after matching the immutable enquiry snapshot to the attached client's canonical phone and rejecting identifier conflicts.

Raw WhatsApp webhook senders remain ineligible until linked. Existing Contacts capability, Google account pinning, encrypted OAuth token custody, exact-phone provider dedupe and outbox retry/dead-letter behavior remain unchanged.

### Rollback

Dropping the new enquiry trigger stops future enquiry-originated enqueue. Replacing the three database functions with the preceding canonical definitions restores linked-conversation-only eligibility. The additive outbox rows remain safe because the claim predicate fails closed if eligibility is removed. No provider contact deletion is attempted.


## #1594 bounded recovery patch (2026-12-09)

1. Preserve the current eligibility, account pin and service-only authorization. The provider/Worker patch handles explicit temporary rate-limit errors and timeout ambiguity, and fences duplicate same-phone creates within one batch.
2. Introduce an explicit service-only recovery RPC, with a durable one-use binding receipt, in a forward-only migration. The SQL candidate in this directory is not an installed migration. Before promotion, generate the migration with the repository-pinned Supabase CLI, compare exact base/migration head, and execute the transaction regression against disposable PostgreSQL. The future OAuth caller must capture the current binding after metadata enablement, prove fresh Contacts provider read with the newly stored refresh credential and pinned account, then submit that exact binding and verification time. Metadata enablement alone must not call the RPC. A changed/unproven historical account binding, late failure from an old lease, competing cross-drain writes and unknown POST/ack need explicit safe reconciliation before release.
3. Use the existing #1572 health work for Contacts authorization/backlog; do not clear warning on reconnect alone. No actual UI change in this first candidate.
4. Exact-head CI and independent review; no deployment or replay before gates. No live provider writes or actual client PII in tests.


The disposable pgTAP harness `supabase/tests/google_contacts_oauth_recovery_candidate.sql` embeds the candidate SQL and fixture within a rollback transaction; ordinary Worker tests assert exact source equality. This executes candidate DDL only in the existing test database; remove the temporary harness once the migration is promoted and retain its regression cases against the installed functions. No release workflow is changed.

### Lost provider acknowledgement (#1594)
After a successful People create, the Worker retries only its identical success acknowledgement once (the existing SQL acknowledgement is idempotent on succeeded rows). If both acknowledgements fail, use the existing five-minute unknown-create-result path, rather than the ordinary short retry. If the eventual SQL response confirms succeeded, report that disposition rather than failed. This does not establish cross-drain exactly-once delivery. Before release, persist an artist/pinned-account/canonical-phone send intent before POST and fence overlapping or expired leases. Unknown POST/ack states may search for an exact match but must not issue another POST on cached absence alone; retain an actionable unresolved state until positive provider evidence or explicitly verified safe reconciliation. Avoid storing any credentials or adding PII to logs.

### Durable send fence candidate
The isolated SQL candidate reserves a private artist/phone and pinned-account/phone intent before external POST. A fresh lease, canonical phone, eligibility and exact integration binding are checked in the transaction. Replayed reservation requests cannot recover a write permit; a competing job and expired worker cannot create a second contact. Only an explicitly definitive rejection may release the original live permit. Positive exact-phone observation settles uncertainty; negative search never removes a reservation. The persisted hashes are pseudonymous private data and require retention/erasure and account-reassignment review before promotion. The fixture simulates independent leases sequentially; it is not a concurrent-process stress test. Runtime wiring, real overlapping transactions, stale binding/late POST and release gates remain open.

### Trusted OAuth proof adapter
Added an isolated Worker adapter that requires an exact server-owned generation in both the encrypted KV credential and database binding. It refreshes the credential, checks verified Google account identity, performs one read-only People connections probe, checks response structure, rechecks the encrypted envelope and authoritative binding, then hands only binding metadata to an injected service recovery RPC. Thirteen synthetic cases cover success and denial. The production callback is deliberately not yet wired: current candidate SQL uses a timestamp receipt, not a durable OAuth generation. Implement the generation-aware SQL binding/receipt contract and atomic comparison before connecting this adapter. Do not treat a mocked recovery callback as production recovery.

### Generation-aware recovery candidate
The rollback-only SQL now registers immutable generations with compare-and-swap, rejects reused/retired generations, exposes an exact server-only binding read, and consumes recovery receipts per generation in the same locked transaction as the requeue. Ten additional pgTAP assertions cover role denial, registration replay, CAS, and stale/retired proof. The existing adapter can consume the binding shape, but production callback wiring, generation-aware acknowledgements for late old leases, first-generation historical account proof, lifecycle invalidation and migration promotion remain open. Registration itself is not proof of provider authorization. No production operations.

### Gated runtime fence integration
The existing drain now has a disabled-by-default fenced path (GOOGLE_CONTACTS_DURABLE_FENCE_ENABLED=true only after protected rollout). Uses fresh credential and exact generation read, atomic generation-aware permit, bounded no-redirect provider requests, definitive-rejection-only release and positive search reconciliation. Uses a narrow Contacts RPC adapter reusing readSupabaseConfig because #1573/#1562 touch the shared RPC client. No generic RPC exposure. Six actual-drain synthetic cases include two overlapping workers, lost reservation/finish and 429 versus 503. SQL now includes recovery generation registry in the disposable send fixture, and 19 assertions. Explicit design tradeoff: no automatic minimal fallback POST in fenced path after HTTP 400; maintain legacy behavior when disabled, require guarded fallback redesign before activation if necessary. Actual concurrent PostgreSQL sessions, late credential/lease rotation race, atomic acknowledgement and privacy lifecycle still require proof. No config flag or production changes.

### Atomic callback connection and historical scope
Service-only inspect + connect RPCs compare the complete prior integration identity, timestamp and generation under an artist lock. Existing Calendar and Contacts metadata routines and generation registration run in one transaction. Recovery is restricted to jobs created and failed after the previous same-account binding timestamp; a new/unpinned account gets no automatic historical replay. Earlier synthetic recovery tests explicitly supply historical lineage; six new assertions cover callback CAS and bounded history. This is intentionally conservative: jobs before the verified floor need separate manual reconciliation. Callback KV lifecycle and old-lease completion still require integration/acceptance.

### Gated callback wiring
The existing authenticated OAuth callback uses a service-only pre-consent snapshot, a unique encrypted generation-specific KV key, atomic connection CAS, and a fresh verified Contacts read before recovery when the rollout flag is explicitly true. Failed CAS cannot overwrite the current mutable Calendar token; failed People proof leaves Calendar connected and reports Contacts recovery pending. The fenced drain now selects the authoritative DB generation rather than the mutable Calendar token. Added three actual-callback synthetic tests. Calendar still uses the legacy mutable token for compatibility; concurrent Calendar writes/disconnect, orphan generation-key retention/revocation, automatic recovery retry after a temporary proof error, and late old-lease proof must be addressed before activation. No flag/config changes or production mutation.

### Bounded scheduled proof retry
Current unverified generations become due after one minute. Claim consumes one of eight attempts transactionally, assigns an attempt UUID and backs off 120 seconds to one hour. Claim skips locked/currently not-due/retired/disabled/already-receipted bindings. A stale attempt or completed receipt cannot be overwritten. Explicit authorization failure stops retries until new consent; other errors use the bounded budget. Only five safe error categories are persisted. Twelve new SQL assertions cover this contract. No live provider or migration changes.

The retry worker is integrated with the existing scheduled Calendar drain, behind the same disabled gate. It checks current generation again before provider proof; at most four claimed checks, no People writes, safe aggregate counters and categories only. Four synthetic tests exercise disabled state, retry success, revoked grant, stale receipt. Scheduler proof of retry does not settle other release blockers.

### Atomic fenced acknowledgement
Success now calls a service-only completion RPC that revalidates current OAuth generation, lease, canonical phone and positive intent under the same lock as the outbox success. The fenced path cannot subsequently invoke legacy success acknowledgement. Seven SQL assertions and two actual-drain cases cover stale/expired completion and receipt. Ambiguous errors still follow the legacy bounded failure path; lifecycle and late failure fencing require separate proof. No activation.

### Real two-session concurrency proof
A dedicated PR #1595-only GitHub hosted job follows the existing isolated candidate SQL workflow pattern; it does not edit the shared CRM workflow owned by #1581. It checks out exact head, resets local Supabase with pinned CLI, installs candidate DDL and synthetic fixtures on that disposable stack only. Two actual psql sessions must be observed waiting on a PostgreSQL lock, and verify rollback lets the other reserve while commit blocks the other. Stack destroyed even on failure. This is a candidate-only proof job, not new runtime infrastructure or release permission. Remove the temporary PR-only workflow or integrate its test into the canonical suite with CI owner coordination before merge. Execution evidence pending.

### Late failure fencing
Exact 5370ca4 hosted PostgreSQL concurrency job passed both real overlapping session scenarios (run 48444800978). New service-only failure RPC validates generation, phone and live lease before invoking bounded legacy result logic. Already-succeeded readback is non-mutating. Fenced jobs without verified binding retain the lease for safe reclaim, rather than attributing old authorization failure to new grant. Six SQL assertions and one added Worker test, with strengthened stale cases. Missing generation needs rollout admission/health warning to avoid indefinite reclaim; lifecycle still blocks activation.

### Production callback parity
Exact local checkout revealed that production enters through calendar-public-oauth.js, not the protected staging callback. Both now use the same persistence/recovery helper behind the unchanged disabled flag, retaining their distinct authentication and state handling. Four production-entrypoint regressions cover current grant, stale CAS, disabled flag and revoked artist capability. No deployment; mutable Calendar token/disconnect lifecycle remains a separate blocker.

### Post-release activation increment: consent-start binding (#1594)

The dormant schema from merged #1595 is already deployed; do not edit its migration. Both authenticated OAuth start routes capture the server-resolved artist/route, integration ID, binding timestamp and current generation before redirecting to Google. The short-lived server-side state stores only this version tuple, no provider account email or token. Callback reauthorizes the artist, requires the same mode and version before exchanging the authorization code, and passes that verified version to the existing atomic connection CAS. A legacy in-flight state cannot enter fenced mode, and a fenced state cannot fall back to legacy. A changed or malformed version is rejected without staging a credential or calling Google. The flag-off path keeps its existing behavior. This closes the delayed-consent admission gap, not the entire credential lifecycle; an integration mutation during exchange is still handled by CAS. Atomic disconnect, safe grant revocation, immutable-key reconciliation/retention, all-route credential readiness, Today health and controlled provider acceptance remain separate activation gates.

### Disconnect and retired credential cleanup candidate

Candidate SQL is deliberately outside supabase/migrations until the shared manifest/ACL queue admits the next migration. The existing protected disconnect GET stores the exact version; POST re-authorizes and compares the same snapshot before invoking a service-only transactional RPC. The RPC takes the existing artist/integration locks, verifies non-null generation CAS, disables both capabilities through existing metadata functions, retires exactly the expected generation and invalidates its outstanding recovery attempt. The pinned account and CRM appointments remain. Missing generation, stale state, cross-mode state and ambiguous mutation response fail closed. No Google revocation or KV mutation is attempted from disconnect: revoke may affect a newer grant. The confirmation page accurately describes local disable, not provider revoke. The legacy path remains unchanged when the flag is off.

Registered, retired generations are terminal evidence for immutable generation keys only. After a candidate grace period of 24 hours, the existing scheduler may claim at most four records (default two), with a ten-minute retry interval. It deletes only the exact scoped immutable KV key and acknowledges that deletion in the registry; missing/ambiguous deletion or receipt remains retryable. It neither deletes generation/fence rows nor enumerates KV or deletes the mutable legacy key. The candidate intervals are operational defaults for review, not token expiry. Unregistered staged credentials and integration deletion that erases registry history are not positively proven retired: preserve them until a durable staged-write/erasure reconciliation contract can establish terminal ownership. This increment does not solve the orphan case, rollback of legacy projection, strict provider revocation ordering, retention of phone hashes or flag activation.

Candidate verification: native PostgreSQL 17, no network, exact canonical inspect/connect/register/read and Calendar/Contacts metadata function bodies with minimal synthetic tables and stubs for unrelated audit/presentation/reconciliation dependencies; 10/10 grouped assertions. Hosted installed-schema validation is separate and required. Worker fixture tests cover current/stale/rotated/malformed/mode-changed disconnect, missing generation, CAS refusal and lost/mismatched receipts, plus bounded cleanup, malformed claims, KV/ack failures and preserving active/legacy keys. No live data, KV, provider or schema writes.

### Real overlapping reconnect/disconnect proof and staged-key boundary

The existing hosted disposable Contacts workflow runs four pairs of independent PostgreSQL sessions on the canonical installed database. Session A executes the real mutation and holds its transaction open via psql stdin; only after observing A idle in transaction after the mutation does B attempt the conflicting CAS. Observe B waiting on a real database lock before committing or rolling back A. Reconnect commit rejects stale disconnect, disconnect commit rejects stale reconnect, and either rollback admits its rival. Verify authoritative generation, sync enablement, retirement and SQLSTATE 55000, not merely returned status. The fixture is synthetic and the workflow destroys the entire local stack. Local Docker was unavailable through the current Commander session; local native execution is not claimed for these new races.

For uncertain staged credentials, require a durable pre-write generation reservation before any KV put, using the exact authorized snapshot. A successful put can be positively recorded; the existing connection CAS and reservation finalization must share one DB transaction. A failed/ambiguous commit must inspect the reservation under lock: committed generation is retained, definitive abandoned generation is permanently excluded from activation before any key cleanup. No inference of abandonment from a missing registry row or an HTTP timeout. A write whose acknowledgement was lost needs positive reconciliation, not deletion based on time alone. Account erasure needs a bounded cleanup tombstone independent of cascading generation history; no credential material or provider email in the tombstone. Late writers must be unable to make an abandoned generation current. Legacy projection and provider revoke are separate rollout blockers. This is the next implementation contract, not a completed feature.

### Staged credential candidate

Before any immutable KV put, reserve a unique generation with the authenticated start-time binding snapshot. Record a positive completion receipt only after the single KV put returns success; unknown writes stay reserved and are never selected for deletion by age alone. Finalize through the existing connection CAS inside the same transaction as the stage terminal commit. Registry insert guard serializes on the generation and rejects use of a reserved, written or abandoned stage through the old direct path; unreserved legacy registrations remain possible until promotion and old-writer exclusion. A lost commit reply leaves the registered generation and its committed stage intact.

After 24 hours an acknowledged but uncommitted stage can be atomically abandoned and claimed for immutable key cleanup, with a 10-minute retry interval and bounded claims. The stage cannot subsequently be finalized. A positive deletion of a registered staged generation (including integration cascade) leaves a terminal cleanup tombstone independent of the cascading history. No account email or token material in the journal; clear account hash and previous binding fields on terminal transition. Keep opaque tombstones until a reviewed retention/non-reuse contract exists. Unknown KV puts, old unregistered keys, pre-journal erasure, legacy mutable projection, provider grant revocation, and actual account-deletion/retention policy remain explicit holds. No automatic cleanup of uncertain keys. Candidate SQL is uninstalled, behind the existing disabled feature. Native installed-schema and independent concurrency/erasure review remain required. The prior 84240aee installed disconnect proof passed 10/10 and real row-lock overlaps 4/4; full pgTAP 8010/8010; shared Vite audit failed.

### Dormant staged lifecycle reconciliation increment

The staged reservation now pins SHA-256 of the exact encrypted envelope before the single immutable put. An explicit bounded read-only reconciliation seam admits up to four old reserved keys, reads only the exact immutable key, and records positive matching ciphertext through a service-only RPC. Missing, stale, mismatched, refused or ambiguous read never establishes absence, never retries put, never finalizes a connection or authorizes revoke/delete. This seam is not connected to the scheduler. A late original write acknowledgement after exact integration erasure can only abandon, not finalize.

Before an actual integration row deletion, capture positively registered pre-journal generations before FK cascade; mark its existing staged reservations as erased/abandoned and clear account/binding metadata. After an acknowledged cleanup and 30 days, a bounded explicit compaction strips identifying fields, preserving the opaque generation-only non-reuse fence permanently. No age-based cleanup of unknown writes or unacknowledged tombstones. Full artist deletion when no integration row exists, legacy mutable key reconciliation, provider revocation and exact concurrent erasure proof remain activation holds.

Fenced callback no longer overwrites the mutable legacy key after its DB CAS. Delayed callbacks cannot replace a newer legacy projection. Before any activation all consumers must use versioned authority; before any flag-off rollback, stop both writers and all legacy readers, reconcile the current authoritative generation under exclusive maintenance, then verify rollback readiness. No automatic legacy fallback or provider actions are admitted by this candidate. Existing flag-off source behavior is unchanged; flipping it with live fenced generations is explicitly unsupported. Do not deploy or enable.

### Whole-artist erasure and shared grant rejection

A BEFORE DELETE trigger on the artist row now fences exact owned staged reservations even if no integration exists. It shares the artist-row serialization point already used by authoritative inspect/reserve/finalize. Integration erasure still captures registered pre-journal generations before cascade. A known-written stage becomes abandoned, an unknown stage becomes erased_reserved without account or binding metadata, and a later positive write observation can only abandon it. Add four real two-session lock overlaps in the existing disposable canonical proof: whole-artist DELETE versus first reservation, both winning orders; integration DELETE versus written-stage finalize, both winning orders. Verify terminal state, no generation, exact late receipt and rejection, not only return values. No trigger on archive/deactivation and no external delete/revoke.

Both fenced OAuth callbacks now reject scope/account/event-label validation errors after code exchange without revoking the unproven shared Google grant. Legacy flag-off behavior remains unchanged. This is not proof that provider revocation is safe; a separate exact grant ownership/revocation protocol is still required.

**Exclusive rollback gate remains operational, not a flag:** inventory both OAuth starts and callbacks, authenticated disconnect, Calendar drain and availability drain (versioned selector), Contacts drain (direct legacy reader when off), recovery adapter (versioned key), and the shared Calendar helpers. The old deployment and flag-off code can still access the mutable legacy key (including disconnect/delete/revoke), so absence of a current fenced generation alone is not a proof that a legacy writer is quiesced. Before activation or rollback, demonstrate that every deployed route is on the same admitted generation authority, all old workers/queued jobs and in-flight OAuth states are fenced and stopped, and the exclusive maintenance path reconciles the one authoritative generation before any legacy access. No DB transaction can atomically span Cloudflare KV and Google HTTP. Do not add a read-check-then-put or environment bit and call it atomic. The currently deployed baseline remains untouched and disabled.
