# Tasks: Unified CRM Interface 1.0

Weights reflect the approved roadmap, not automatically earned completion. Mark a task done only with evidence; keep production release separate.

## Phase 0: audit and preparation (5%)
- [x] T001 Establish trunk baseline and inventory main client/enquiry/list/project/inbox entry points; observed 4f4bd5e6bf70223c47c8715c490c8ca8978ee97b and open PR search on 2026-12-03.
- [ ] T002 Verify deployed SHA, current exact trunk/feature heads and overlap with active PRs. Read complete relevant source and current migration definitions; get actual screenshots.
- [ ] T003 Analyze spec/plan/tasks against current implementation and resolve blocking findings before application changes.

## Phase 1: data consistency (15%)
- [ ] T010 Regression for operator vs client appointment confirmation; compare enquiry/client/Today behavior; use authoritative existing confirmation fields [FR-002, AC-001/002].
- [ ] T011 Regression for answered/pending email and native conversation, partial failure/permission denial; select channel-aware existing evidence [FR-002/005, AC-002/004].
- [ ] T012 Read-only finance reconciliation, including actual payments vs project deposit state; verify scope and ordered migration/RPC contracts. Do not infer payment from messages [FR-003].
- [ ] T013 Distinguish assigned staff vs owning artist in list/detail and tests [FR-003, AC-003].
- [ ] T014 Implement shared next-action facts/adapters with explicit scope, preserve multi-project distinctions; run targeted regression.

## Phase 2: design system (15%)
- [ ] T020 Reuse existing CSS tokens, StateViews, DetailContext, BookingPanel and other primitives; introduce shared header, actions, status and record row with EN/RU copy and accessibility tests [FR-001/009].
- [ ] T021 Shared search/filter, collapsible empty blocks, message preview, notes and reference components; test permissions and loading/error states.

## Phase 3: Clients and Enquiries (20%)
- [ ] T030 Apply shared components to both details while keeping routes, links, edit/booking/reply controls and explicit project scopes.
- [ ] T031 Shared list rows, batched summary, artist/workflow filters, active default, All/archive and Board; back and scroll regression, no N+1 [FR-004].

## Phase 4: Projects and references (10%)
- [ ] T040 Unify brief/placement/calculator/agreed price display; test conversion and signed reference access without blob duplication [FR-006, AC-005].
- [ ] T041 Project progress and payment summaries preserve authority/permissions.

## Phase 5: Inbox and history (10%)
- [ ] T050 Channel-aware preview and navigation, provider failure/denial states; no message writes in tests [FR-005].
- [ ] T051 Unified activity, notes, follow-ups; technical events remain accessible separately [FR-007].

## Phase 6: remaining sections (10%)
- [ ] T060 Apply shared primitives in bounded PRs to Today, Calendar, Follow-ups, Money, Marketing, Settings [FR-008].
- [ ] T061 Reconcile operator parity inventory for all changed actions; preserve capability gates [AC-008].

## Phase 7: mobile validation (10%)
- [ ] T070 Actual browser screenshots and interaction at 375/390/430/440 and desktop; 44px targets, no ordinary horizontal overflow, keyboard, safe areas, focus, back, EN/RU and supported themes [AC-006].
- [ ] T071 Run targeted/full Vitest, typecheck, build, mobile check, relevant pgTAP/security and exact-head protected CI; record SHA and results.

## Phase 8: production acceptance (5%)
- [ ] T080 Converge spec/plan/tasks and all regression evidence; document unresolved gaps.
- [ ] T081 Guarded staging and production release per approved workflow; exact SHA, concurrent changes, rollback path and environment separation.
- [ ] T082 Verify Cloudflare active deployment, relevant Supabase migration head, real read-only client scenarios and automation health; do not create production test records [AC-007].

Resume at T002/T003 then T010. Do not merge a planning-only PR as if the feature were complete. No production changes authorized merely by task completion.
