# Tasks: WhatsApp-linked Google Contact sync

## Rules

- Every implementation task traces to requirements/plan sections.
- Environment mutation is separate from code/CI.
- Deployment is never considered complete from code or CI evidence alone.

## Phase 0: Preflight

- [x] T001 Resolve current canonical branch/base and exact head SHA. Base observed: `agent/platform-telegram-self-service@de181914ed5ad46c8303709748881f314bff6284`.
- [x] T002 Create bounded feature branch from the exact observed head: `agent/whatsapp-google-contact-sync`.
- [x] T003 Reconcile spec/plan with production schema, current Google OAuth Worker, WhatsApp auto-link trigger, current production/staging migration heads, and People API contract.
- [ ] T004 Recheck canonical head immediately before implementation writes and record any drift.

## Phase 1: Foundation

- [ ] T010 Add a dedicated `google_contact_create` outbox enum migration, separate from migrations that use the new value. [FR-008]
- [ ] T011 Add backend-only enqueue/reconciliation/claim/ack database contracts, partial queue index and non-blocking post-link trigger. [FR-001, FR-002, FR-003, FR-004, FR-008, FR-009]
- [ ] T012 Extend backend-only outbox routing so Contacts jobs resolve only through the owning artist's enabled pinned Google integration. [FR-009, SR-001, SR-002, SR-004]
- [ ] T013 Add capability metadata enable/disable contract and reconciliation on successful Contacts-authorised connection. [FR-010, FR-011]

## Phase 2: Core implementation

- [ ] T020 Add Google People API provider module with scope validation, search warmup, exact canonical E.164 matching, minimal create payload and provider error classification. [FR-004, FR-005, FR-006, FR-007, FR-010]
- [ ] T021 Add dedicated Google Contacts outbox drain and integrate it into the existing scheduled Google Worker without making WhatsApp ingestion dependent on it. [FR-002, FR-007, FR-008]
- [ ] T022 Extend Google OAuth requested scopes to Contacts, persist granted scope in the encrypted token envelope, enable capability only after successful consent, and disable it on disconnect. [FR-010, FR-011]
- [ ] T023 Update Calendar/Google connection UI copy and reconnect error handling to disclose Contacts access and automatic WhatsApp-client contact sync. [AC-010]
- [ ] T024 Update operator parity inventory: Google provider consent remains `ui_only`; automatic background contact projection introduces no manual GPT operation. [AC-011]

## Phase 3: Authorization and failure paths

- [ ] T030 Prove unmatched/unlinked WhatsApp, archived/invalid clients, cross-artist rows, disabled integration and malformed jobs cannot produce a Google write. [SR-001, SR-002, SR-005, AC-004, AC-005]
- [ ] T031 Prove existing exact phone is never overwritten and duplicate create is suppressed on retries. [FR-005, FR-007, SR-006, AC-002, AC-003]
- [ ] T032 Prove missing scope/token/account pin/provider failures never roll back or block WhatsApp/client linkage and use bounded retry/dead states. [FR-002, FR-008, AC-006]
- [ ] T033 Prove logs/audit/provider body contain no unapproved client/enquiry/message/project data. [FR-006, SR-003, SR-007, AC-007]

## Phase 4: Tests and validation

- [ ] T040 Add Worker provider/drain/OAuth unit-contract tests and wire them into `npm run test:worker`. [AC-002, AC-003, AC-005, AC-006, AC-007]
- [ ] T041 Add pgTAP/database tests for trigger, dedupe, claim/lease, route denial, ack retry/dead and reconciliation. [AC-001, AC-004, AC-005, AC-006]
- [ ] T042 Update CRM tests and run admin test/typecheck/build plus Calendar production bundle validation. [AC-010]
- [ ] T043 Run required exact-head GitHub Actions and record run/SHA evidence. [AC-008]

## Phase 5: Convergence

- [ ] T050 Re-run consistency/security review after implementation and update artifacts for any legitimate design drift.
- [ ] T051 Compare spec, plan, tasks, implementation and exact-head CI.
- [ ] T052 Resolve or explicitly defer every convergence gap.

## Phase 6: Environment rollout

- [ ] T060 Fresh-check canonical head, release lineage, production migration head, exact-head required CI, production Worker target, routes/bindings/secret-name presence and staging drift before any mutation.
- [ ] T061 Apply additive production migrations through the approved fail-closed release path and independently read back functions/triggers/enum/grants.
- [ ] T062 Deploy the Google Worker through its approved production gate with dry-run and independent route/binding/trigger readback.
- [ ] T063 If the existing Google token lacks Contacts permission, complete one human Google OAuth reconnect/consent; then verify the server-side capability flag and token-scope behavior without exposing token material.
- [ ] T064 Verify reconciliation/drain against legitimate existing/newly linked client state and confirm exactly one Google contact is created or safely skipped as existing. [AC-009]
- [ ] T065 If required for WhatsApp display acceptance, verify the phone is configured to sync that Google Contacts account; no server-side workaround is claimed for device-local settings.
- [ ] T066 Record rollback/reference deployment state and final production evidence.

## Deferred work

- [ ] D001 Automatic update/delete of CRM-created Google contacts after later CRM client edits/archive. Reason: initial requested capability is safe create-once contact addition; modifying/deleting address-book data materially increases blast radius.


## Phase 7: 2026-09-20 enquiry-preference extension

Active bounded continuation. Earlier task checkboxes above are historical artifacts from the original workstream; the original capability is already present in canonical production code. These tasks track only the newly requested enquiry-origin path.

- [x] T070 Fresh-check canonical CRM branch and production migration head. Canonical base: `2ab4e7f42c4ae99b88c46e820e81f547abb4341e`; production migration head: `20260920160027_google_contacts_terminal_provider_diagnostics`. [Constitution IV, VII]
- [x] T071 Verify current provider path can complete an outbox job and inspect the effective enquiry intake path. Wayne Arcibald's production Google Contact outbox row is now `succeeded`; direct Google Contacts name search did not independently prove the contact, so provider acceptance remains separately tracked. [AC-009]
- [x] T072 Update spec/plan/tasks before implementation to define trusted enquiry-preference eligibility and denial guards. [FR-001, FR-013, FR-014, AC-012, AC-013]
- [x] T073 Add one forward-only migration with private shared eligibility predicate, enquiry trigger, enqueue/claim/reconciliation replacements and unchanged service-only/provider boundaries. Implemented in `20260920185000_google_contacts_whatsapp_preferred_enquiry.sql`. [FR-001, FR-004, FR-008, FR-009, FR-013, FR-014]
- [x] T074 Extend pgTAP regression coverage for enquiry-only eligibility, non-WhatsApp/conflict/phone-mismatch denial, trigger non-blocking behavior, dedupe and claim validity. `google_contacts_sync.sql` now has 37 passing assertions on a clean migration reset. [AC-001, AC-004, AC-012, AC-013]
- [x] T075 Run local/static database validation available in CI and exact-head GitHub Actions on the extension SHA. PR #835 head `a440458d09b71c5d563c2674cad9ffd7ffda9035`: Static Validation and CRM and booking validation passed, including migration reset, pgTAP and SQL lint. [AC-008]
- [x] T076 Fresh-check canonical drift and merge only if the extension remains bounded and exact-head CI is green. PR #835 merged to canonical as `7712e81d2c194f68b017026fd386350b6e8b8b1a`.
- [ ] T077 Roll out the additive migration through the existing production database release guard, then read back exact function definitions, trigger and migration head. [Constitution VII]
- [ ] T078 Verify production behavior without fabricating customer data: inspect a legitimate new/existing WhatsApp-preferred enquiry path and resulting outbox/provider state; if no legitimate event is available, leave this acceptance criterion explicitly open rather than creating a fake production client. [AC-009, AC-012]


## Phase 8: OAuth recovery (#1594)

- [x] Diagnose production outbox and effective acknowledgement/reconciliation: 3 OAuth dead rows, no missing eligible rows. Read-only.
- [x] Draft bounded Worker retry and intra-batch ambiguity patch plus regression cases.
- [x] Draft recovery SQL and transaction regression under this spec (not a deployed migration).
- [ ] Generate ordered migration via pinned CLI, execute PostgreSQL regression, wire verified current-binding OAuth recovery, prove safe behavior for late old-binding failures and cross-drain concurrency.
- [ ] Project Contacts health through #1572, verify UI and API.
- [ ] Exact-head full CI, independent review, protected release and authorized real backlog/new-client readback.

- [x] Register candidate recovery and actual acknowledgement/claim regression in the existing pgTAP test directory (20 assertions); candidate source equality enforced by Worker test. Hosted exact-head execution still required.

- [x] Correct lost success acknowledgement handling and add three Worker regressions; exact-head CI required. Durable cross-drain send intent remains open.

- [x] Add isolated durable send-intent SQL candidate and 16 PostgreSQL assertions for lease, phone, account, competing job, lost permit, rejection and ambiguous recovery. Actual parallel-session proof and Worker wiring remain open.

- [x] Implement trusted provider-proof adapter and 13 synthetic cases. Generation-aware database contract and actual callback integration remain open; exact-head validation required.

- [x] Extend recovery candidate with immutable generation CAS, service-only binding read, generation-scoped receipt and 10 additional SQL assertions. Runtime callback and old-lease lifecycle proof remain open.

- [x] Bind durable permit to current OAuth generation and integrate disabled-by-default existing drain path. Add six synthetic actual-drain cases and three SQL generation assertions. Independent concurrency and rollout prerequisites remain open.

- [x] Implement atomic connection CAS and bounded same-account legacy recovery; six added SQL assertions. Callback adapter and exact-head CI pending.

- [x] Wire guarded existing OAuth callback and versioned Contacts credential selection; three synthetic authenticated-callback cases. Activation remains blocked on lifecycle, pending proof retries, concurrent SQL and release checks.

- [x] Add durable bounded recovery proof retry claim/result and 12 regression assertions; runtime scheduled adapter and CI pending.

- [x] Integrate bounded proof retries into existing Calendar scheduler (gate remains off); four synthetic retry tests. Exact-head CI pending.

- [x] Atomic generation-scoped successful contact acknowledgement, seven SQL and two Worker cases. Exact-head CI pending.

- [x] Author isolated two-session PostgreSQL race proof for commit and rollback. Hosted execution evidence pending; do not count sequential fixtures as real overlap.

- [x] Hosted PostgreSQL overlapping transaction proof 2/2 on 5370ca4.
- [x] Add fenced failure acknowledgement and stale lease regressions; exact new-head CI pending.

- [x] Wire the actual public production OAuth callback to the same gated persistence and recovery helper; four local synthetic regression cases.

## Post-dormant-release activation follow-up (#1594)

- [x] Bind both OAuth start/callback routes to the authoritative start-time generation snapshot; reject stale and incompatible-mode consent before code exchange. Preserve existing atomic connection CAS and legacy flag-off path. Four new synthetic regression cases (two entrypoints, seven stale/mode variants each) and existing OAuth/Calendar/Contacts tests.
- [ ] Verify exact-head hosted CI and independent review of this bounded increment.
- [ ] Implement version-bound atomic disconnect; ensure reconnect cannot lose its credential to delayed revoke or cleanup.
- [ ] Reconcile orphan/ambiguous KV writes using positive terminal evidence, including account deletion; define retention and erasure for pseudonymous send intents without removing a live duplicate fence.
- [ ] Establish generation availability for every affected route, integrate distinct recovery/outbox health with #1572, and complete authorized rollout and real acceptance. No activation from this increment alone.

- [x] Implement candidate generation-bound disconnect and registered-retired immutable-key cleanup; local synthetic Worker and PostgreSQL proof.
- [ ] Verify candidate against exact full installed schema, add real overlapping connection/disconnect transaction proof, independently review; promote via new ordered migration and regenerate manifest/ACL in coordinated slot (not a rewrite of #1595).
- [ ] Add durable staged-key ownership/terminal reconciliation, account-erasure tombstones, rollback-safe legacy credential strategy and explicit provider-revocation semantics. Do not activate from registered-retired cleanup alone.

- [x] Add four deterministic, real two-session reconnect/disconnect race cases to existing disposable hosted workflow; static/local Worker validation complete, execution evidence pending.
- [ ] Validate real lock overlaps on current exact head; close any findings before promotion. Implement pre-write staged-key reservation and terminal reconciliation with transaction-bound CAS, positive write evidence and erasure cleanup tombstones; preserve uncertain keys until safe.

- [x] Confirm 84240aee native installed disconnect/cleanup and 4/4 real overlapping transaction proofs; 8010/8010 full pgTAP. Shared Vite audit remains a separate release blocker.
- [x] Candidate pre-write journal, acknowledged write, atomic finalization, terminal abandoned-key cleanup and staged-generation cascade tombstone; both OAuth entrypoints tested (137 Worker cases total).
- [ ] Run native installed-schema stage fixture and independent review/concurrency proof; address findings. Unknown KV results remain held; implement positive reconciliation, pre-journal erasure, bounded retention/non-reuse, rollback-safe legacy projection and actual account-deletion acceptance before promotion/activation.

- [x] Candidate exact ciphertext-bound positive unknown-write observation, pre-journal registered-generation integration-erasure capture, erased-reservation late acknowledgement fence, bounded identifying-tombstone compaction, no mutable legacy projection from fenced callback.
- [ ] Verify exact revised candidate SQL/ACLs on disposable installed schema, overlap races including erasure, whole-artist deletion without integration row, all-route readiness and exclusive rollback protocol. No migration promotion/activation/provider action.

- [x] Whole-artist deletion trigger fences exact orphan reservations even without integration; fenced post-exchange validation errors no longer revoke uncertain shared grant; four new real lock-overlap scenarios authored in existing isolated CI harness.
- [ ] Execute revised exact full installed-schema concurrency proof and independent source review. Separately design verified exclusive deployment/rollback gate covering all live and stale route writers/readers; no flag transition, provider revocation or live cleanup.
