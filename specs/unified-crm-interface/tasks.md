# Tasks: Unified CRM Interface 1.0

Weights reflect the approved roadmap, not automatically earned completion. Mark a task done only with evidence; keep production release separate.

## Phase 0: audit and preparation (5%)
- [x] T001 Establish trunk baseline and inventory main client/enquiry/list/project/inbox entry points; observed 4f4bd5e6bf70223c47c8715c490c8ca8978ee97b and open PR search on 2026-12-03.
- [ ] T002 Verify deployed SHA, current exact trunk/feature heads and overlap with active PRs. Read complete relevant source and current migration definitions; get actual screenshots.
- [ ] T003 Analyze spec/plan/tasks against current implementation and resolve blocking findings before application changes.

## Phase 1: data consistency (15%)
- [x] T010 Regression for operator vs client appointment confirmation; compare enquiry/client/Today behavior; use authoritative existing confirmation fields [FR-002, AC-001/002].
- [x] T011 Regression for answered/pending email and native conversation, partial failure/permission denial; select channel-aware existing evidence [FR-002/005, AC-002/004].
- [x] T012 Read-only finance reconciliation, including actual payments vs project deposit state; verify scope and ordered migration/RPC contracts. Do not infer payment from messages [FR-003].
- [x] T013 Distinguish assigned staff vs owning artist in list/detail and tests [FR-003, AC-003].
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

## Parallel execution policy (approved 2026-12-03)

Task order is a dependency graph, not a global serial queue. Preserve all original task IDs and acceptance gates. T002/T003 are scoped preflight gates: perform the relevant revision, overlap, architecture and risk checks before each implementation slice; an unavailable production screenshot or unrelated integration does not prevent isolated source diagnostics or synthetic test preparation. No code change before applicable blocking analysis findings are resolved.

### Workstreams and dependency graph

| Lane | Work | Entry prerequisites | Write ownership / integration boundary |
| --- | --- | --- | --- |
| A | T010, appointment confirmation facts and regression | Scoped T002/T003, existing attendance contract | appointment/action derivation + synthetic tests; freeze shared interface contract before consumers |
| B | T020, shared UI primitives and component tests | Scoped T002/T003, current tokens and component inventory | new shared components and scoped styles; avoid global CSS and existing booking/auth changes until coordinated |
| C | T011, T050 message evidence and channel preview | Scoped T002/T003, email/inbox contract review | email/inbox adapters and tests; coordinate overlapping messaging PRs; no provider writes |
| D | T040 project/brief/coverage/reference continuity | Scoped T002/T003, current calculator/conversion contract | project/reference components; coordinate open coverage PRs; use synthetic fixtures and read-only checks |
| E | T012 finance reconciliation | Authorized read-only production access, effective migration/RPC review | read-only first; no balance or deposit correction based on message text; separate guarded patch if evidence warrants it |
| F1 | T013 artist vs optional assignee; T031 list slice | Scoped T002/T003; B primitives only when needed | list pages/board; no assignment data mutation; independent bounded label fix can precede B |
| F2 | T014, T030 shared next-action and detail consumers | A/C evidence contracts; B for presentation; E only for finance-dependent claims | integration slice for client/enquiry detail, resolve overlapping files before starting |
| G | T021, T041, T051, T060, T061 common blocks and other sections | Relevant B primitive and A/C/D/E facts for each specific consumer | separate page-level slices; marketing/finance/provider changes excluded unless explicitly required and validated |
| H | T070, T071 mobile/accessibility/regression | Test inventory immediately; each actual visual/interaction test needs corresponding build | test harness/fixtures can start early; acceptance requires final integrated revision |
| I | T080-T082 convergence and release | Relevant slice dependencies + exact-head required checks + existing review/release authorization | serialize shared release target and migration changes; verify staging then production per existing gates |

A, B, C, D and E source investigation/test design can proceed independently after local preflight. F1 and H preparation can run early. Do not interpret lane independence as permission to edit the same file, change shared contracts concurrently, or publish a dependent slice against an unverified base. Use isolated branches/PRs from freshly verified trunk or explicit stacked parent; keep PR #1429 as planning/integration anchor, not a substitute for release authorization. If multiple agents are active, claim scope in durable GitHub state, inspect branch/PR heads before each write, and do not overwrite another agent's changes. Shared files (including i18n, global styles, types, RPC manifests) require single-writer coordination or sequential integration. A branch under CI stays immutable until evidence is recorded; an independent patch uses a different branch, not another commit on the head being validated.

### Execution loop for each available run

1. Read this file and current GitHub PR/branch state; reconcile prior task evidence, dependencies, exact head SHA, required checks, existing release and external blockers. Use production readback where relevant, never stale evidence.
2. Maintain a durable per-slice state: READY, IN_PROGRESS, WAITING_CI, WAITING_REVIEW, WAITING_DEPLOY, BLOCKED, VERIFIED, DONE. Record task IDs, branch/PR, exact head, dependency IDs, affected files, CI run links and blocker/next eligible task in the owning PR or execution ledger. DONE requires task-specific evidence, and production DONE requires acceptance.
3. Pick highest-value READY work with satisfied prerequisites and unclaimed write scope. Implement/test/review a bounded increment, launch applicable checks, record immutable head and run IDs. Do not stop solely because checks are pending.
4. Immediately switch to another eligible slice on an isolated branch, or a read-only audit/test-design/visual validation task with verified inputs. While one slice waits, other lanes progress. Never run overlapping release/migration mutations, use fake production clients, send test messages to real clients, or weaken security.
5. Reconcile waiting slices at each natural checkpoint and at the start of the next execution. If CI passes for the exact head, review scope and advance to next authorized gate; if it fails, inspect logs, repair minimal cause and revalidate new SHA. If head/base drifts, invalidate stale evidence, check overlap and reconcile. Never treat older green CI as current acceptance.
6. Repeat until all eligible work is exhausted for this execution. Stop only for a real time/tool limit, global safety constraint, no eligible work, or human-only blocker. Persist a precise handoff with ready queue and waiting gates. A blocker affects only its dependent tasks. No duplicate PRs, branches or scheduled tasks; resume existing work.
7. Report substantive changes and verified progress, not repeated polling. A schedule or executor must actually be connected for future autonomous execution; this policy itself does not run code or grant permission. Never claim background execution merely because this document exists.

### Examples of safe switching

- A waiting on appointment CI: B component tests, C email contract analysis, D conversion tests or E read-only finance evidence.
- B waiting on visual review: A/C derivation tests, F1 list label fix if non-overlapping, H test harness.
- C blocked by another messaging PR: work on A/B/D/E; do not modify the active messaging branch.
- E blocked by missing authoritative payment evidence: continue UI primitives and non-finance facts; do not claim a deposit is paid or due.
- One release waiting on staging/approval: continue other isolated branches, synthetic tests and read-only checks; never bypass release gates.

### Initial queue

READY after scoped preflight: A/T010 confirmation fixture design, B/T020 component inventory, C/T011 email contract trace, D/T040 conversion/reference audit, E/T012 read-only reconciliation, F1/T013 assignment label analysis, H/T070-T071 test inventory.
WAITING on evidence: F2 integration, dependent consumer rollout, final release acceptance.
Prior planning PR head 0e05938e64bb25328768409bdc9fcf30496ddb1f had completed successful Static Validation (47079378901), Verified debugging skill integrity (47079378742), CRM and booking validation (47079378791); these results apply only to that head, not to this policy update or future application changes.


## Evidence checkpoint — 2026-12-04

Scope: implementation through canonical 1ea50b12d950d6f210225137a8d63ac7ff906a31. This planning branch remains unmerged. The checklist is not a production release authorization.

- T001: baseline and inventory complete.
- T010: appointment-client-response-visibility, enquiry-attendance-action, client-workspace, today-attendance-row cover operator/client distinctions and calendar-version staleness.
- T012: completed read-only finance reconciliation; keep existing ledger and server authority. See prior execution receipts on #1429. No corrective data writes.
- T013: enquiry-record-row, enquiry-board-page, client-artist-context and related details distinguish artist ownership and staff assignment.
- T031: active default/All/Closed/back accepted on both production surfaces at bea0d684 (#1474, runs 47351524848 and 47351566230); #1477 adds scope isolation on list/board, candidate CI 47357128890 and WebKit 47357129073 green. Global archived access remains restricted to client history; shared client list intentionally remains global. Do not expand RLS or change global archive semantics merely to tick this task.
- T040: original calculator remains non-binding and separate from artist estimate. #1475 synthetic project route test passed and merged, existing signed reference/source identity tests retained. Read-only production audit found no active linked projects with original calculator data; do not invent records for acceptance.
- T051/T060: #1476 Follow-ups scope protection and #1477 lists integrated into one release candidate, 194 test files/1385 tests on #1477 exact candidate. Notes unification and remaining shared presentation work are still open.
- T070/T071: Chromium and WebKit checks passed on candidate; physical iPhone keyboard/focus/theme acceptance not fully covered.
- T081/T082: nine sampled production releases completed; both current Pages deployments at bea0d684. Retained hosted staging recovery is auxiliary per owner; isolated validation candidate #1471 green, hosted data untouched. Tenth release includes #1476/#1477; exact integrated CI 47361914346 and 47361914308 pending at this checkpoint. No separate release for the test-only #1475.

Remaining priority: converge current release, finish shared notes/history and next-action gaps against explicit acceptance criteria, then document actual remaining device and environment limitations. Do not turn unrelated improvements into mandatory scope. Keep final production acceptance separate from candidate tests. Conservative checklist score remains 4 complete / 19 partial (55.33% weighted under the existing full/half rubric); release-specific gates show actual incremental delivery.


## Acceptance convergence checkpoint — 2026-12-04, after RC1478

Production exact source e616353c7c248ac5da53901f8a7179a3a0b8d558 on both private Pages surfaces. RC1477 and RC1478 were published and read back independently. This planning update does not authorize deployment.

| Criterion | Verified evidence | Still required |
| --- | --- | --- |
| AC-001 | T010 appointment display/next-action tests on enquiry, client and Today; scoped project deposit selection; #1462/#1469/#1470 email/context/Today artist identity. | Finish current #1480 first-reply recommendation and compare equal-scope channel-aware facts; broader multi-project recommendations remain open. |
| AC-002 | Existing appointment, client-workspace, today-workspace, finance authority and source-identity synthetic cases; #1480 exact head 6508be13e8697a7cb56d67342eb1d4ef85ae7b05 now passes the Test step, including recovery from uncertain attestation write/readback. | Candidate full CI/merge/production still pending. Provider/permission failures must not be treated as empty. |
| AC-003 | RC1474 active/all/closed/back verified; RC1477 follow-ups, project list and enquiry board scope checks, including delayed synthetic results and sampled production artist switches. | Global archive access remains client-history-only; shared client list global by existing contract. Resolve explicit spec discrepancy without broadening data permissions. |
| AC-004 | Scoped native and email navigation, signed reply evidence, email draft controls, known email metadata and partial-failure evidence in ClientEmailFact; exact #1480 review now clean. | EnquiryDetailPage currently catches channel read failures as empty arrays; distinguish unavailable vs no history without affecting existing provider actions. Do this after #1480, not on overlapping branches. |
| AC-005 | #1464 source identity and ready-only signed references, #1475 independent original calculator/artist estimate test, read-only linked project audit. | No current linked active production project has a stored calculator result; synthetic coverage only for that scenario. Explicit final agreed price/estimate distinctions still require end-to-end review. |
| AC-006 | WebKit/Chromium synthetic responsive matrix, 82 inspected screenshots, #1473 newest-message/composer layout checks. | Physical iPhone keyboard/focus and supported theme contrast not fully measured. No claim of complete device acceptance. |
| AC-007 | Eleven guarded sampled releases; current public 47371291992/internal 47371296648, active exact SHA, 443/443 migrations, authenticated sampled acceptance. Client and enquiry note editors render and disable empty save; no note created. | Final integrated release evidence and scheduler readback after remaining work. Hosted staging intentionally auxiliary, isolated workflow #1471 ready but not merged. |
| AC-008 | #1478 direct API/capability set unchanged (23 client/30 enquiry entries); six synthetic note cases pass. Prior parity inventory and scope audits retained. | Reconcile indirect actions and current operator parity inventory; direct literal matching alone is insufficient. |

T051: shared InternalNotes editor/list live on client and enquiry, existing ActivityFeed and Follow-ups scope protection live. ProjectDetailPage still has its own read-only note timeline, and chronology across distinct entities is not fully unified; preserve project note permissions rather than adding an editor without a contract.

Prioritize completion of #1480; then address the bounded unavailable channel-history state and remaining shared presentation acceptance, coordinating media PRs #1479/#1481/#1482. Do not add unrelated features or expand release scope. No production writes, new resources or monitor changes from this evidence update. Keep the existing conservative 4-complete / 19-partial weighted score, not a newly invented percentage.


## Evidence checkpoint — 2026-12-04, canonical f5ec5b364c4be53abb7d825b578ec68c0b147ae4

- T011 DONE (bounded regression/evidence selection, not the broader cross-record next-action task): #1480 and #1483 are merged and live in the RC1483/RC1482 lineage. Canonical CI [47398653372](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47398653372) passed Private CRM and Supabase pgTAP. `admin/src/test/enquiry-reply-evidence.test.tsx` covers known answered/unanswered, denied reply evidence, uncertain attestation recovery without duplicate write and read-only permission. `admin/src/test/enquiry-artist-conversations.test.tsx` covers same-artist routing, exclusion of another artist, partial email/native failure and successful empty results. `supabase/tests/323_canonical_enquiry_reply_evidence.sql` covers sent Gmail/WhatsApp/Instagram, inbound-only, draft/queued/failed/automation exclusion and distinct enquiry time windows. Sampled production answered email and new unanswered recommendations were verified previously without sends. This closes the T011 regression criterion only.
- T014 / AC-001 remains open: `admin/src/lib/client-workspace.ts` derives the client next action from native conversations and client-wide bookings/projects; `ClientEmailFact.tsx` loads scoped email snapshot evidence independently and explicitly does not decide whether a reply is owed. Enquiry first-reply status and latest inbound needing reply are distinct facts; do not use the former or a stale latest email direction to suppress an outstanding reply. A future adapter must preserve artist, enquiry, project and freshness boundaries, with mixed-channel tests and no new provider send.
- T051: #1484 merged and included in live RC1482; sampled real project empty notes state and no editor verified. Populated project notes and unified cross-entity chronology remain open. Public/internal release readback jobs 47399613652 and 47399619564 green.
- T040/T041 candidate #1487 exact ff05b608d968f50339feec909ca28a85eaecc8a4: all four CI workflows green, independent Codex review unavailable due to quota, not merged/deployed. No finance writes. T070/T071 candidate #1488 exact a7fd54d62a22fad66ce3aab846b0c8f805cafdd2: offline 440px and composer focus/blur regression, pending full CI and independent review; physical iPhone keyboard still open. Do not bypass review or count preview failures as production failure.
- Conservative weighted score 56.83% (5 complete / 18 partial): previous 55.33% + 1.5 percentage points for T011 (one of five equally weighted tasks in the 15% phase, upgraded from half to full). All other task weights unchanged. Planning evidence only, not release authorization.


## Operator parity checkpoint — canonical f5ec5b364c4be53abb7d825b578ec68c0b147ae4

T061 / AC-008: inspected current parity inventory, generated MCP operation projection, actual connected tool argument schemas and the CRM read paths. Do not equate an operation name or green RPC-literal coverage test with end-to-end operator parity. Scope is changed interface actions, not an expansion to all unrelated legacy tools.

| Changed surface | Existing mapping | Residual |
| --- | --- | --- |
| Scoped internal notes (#1478/#1484) | `notes.list` / `notes.create`, connected list/create tools have client/enquiry/project IDs; CRM direct table read and create_internal_note retained. | CRM reads up to 100; connector list max 50. Preserve existing role and server scope; project editor is intentionally absent, not a missing UI action. |
| Scoped activity (#1467) | `activity.list`, connected crm_list_activity | CRM supports client/enquiry/project/session/event/artist filters and offset; connected tool exposes from/to/limit only (max 50), no entity or pagination arguments. Record as a contract gap, not full parity. |
| First reply evidence (#1480/#1483) | Inventory classifies get_enquiry_reply_state and set_enquiry_reply_outside_crm together; stage2 excludes setEnquiryReplyOutsideCrm from the current 13-schema projection. | No dedicated matching connected reply-state/attestation tool observed. Do not substitute first-reply history with live inbound state or add a write proxy. |
| Client email navigation (#1490 candidate) | email.messages.list and email.client_history.search; existing Inbox route. | Connected list email messages requires enquiry_id and max 50; client history accepts client_id and thread/message limits but is a separate read. CRM scoped client outbox metadata and snapshot read are not identical. No new send action. |
| Estimate (#1487 candidate) | finance.project.update_estimate, existing CRM RPC and connected update tool | Connected schema is broad; exact server permission and argument semantics need verification before any claim of parity. Candidate changes only UI arithmetic, not server contract. |

Evidence: `docs/gpt-actions/operator-parity.current.mjs`, `docs/plugin-mcp/operation-parity.json`, `scripts/test-gpt-operator-parity.mjs`, `admin/src/lib/api.ts`, `admin/src/components/ClientEmailFact.tsx`. No connected write or live client data needed for this audit. T061 remains partial; targeted safe read contracts and actual authority tests are next, with no broadening of production grants.

#1487, #1488, #1490 each have 4/4 exact-head candidate workflows green (12/12), but each has failed-to-run Codex review due to quota. No findings resolution or independent approval can be inferred. #1490 CRM run 47447394696 and WebKit 47447394637 passed. #1492 is a separate attendance evidence migration lane: do not modify its SQL or move the shared release base without coordinating. No new candidate runtime PR or release in this audit. Whole roadmap remains 56.83% under the existing rubric.


## RC1490 release and acceptance checkpoint — 2026-12-05

- #1487/#1488/#1490 all protected-merged, canonical `b23df50db5e37bf41928bcb86717167facd333e0`, exact integrated CI 7/7 successful. RC1490 public CRM run [47457356933](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47457356933) and internal CRM run [47457360345](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47457360345) succeeded. Direct Cloudflare canonical deployment readback: public 878c1609-7192-4346-854f-44b6c1b74917 and internal 4c8c251e-4db8-44d7-87ca-e77934d40499 both exact canonical SHA, success. Previous rollback deployments recorded in PR checkpoint 7428700595. 444 migrations at preflight; no migration applied by this CRM-only release.
- Authenticated production project editor acceptance: existing 2 sessions, 10 hours, £140 rate and £1400 estimate. Temporarily clear rate in unsaved editor and select Use planned appointments; total remains £1400. Closed only own browser task, no Save and no database write. Full synthetic click/save coverage in #1487. Mixed actionable email route validated by #1490 exact CI; no matching live failed/draft fixture at preflight, so do not claim live click-through. #1488 synthetic 440px and focus/blur covered; physical iPhone keyboard still unverified.
- Parallel next-action work: #1496 `2e60128fa6e7009bd5193dac2b177bad44add4cb`, separate older unanswered native conversation link in client header, preserving latest message and the existing reply priority/scope. No new reads/writes. Static and skill CI green; CRM/WebKit pending at observation. Do not merge before candidate validation and review. No changes to parallel Marketing Hub, attendance or preview build lanes.
- RC1490 release/available acceptance evidence complete; explicit synthetic-only/physical-device limitations remain. Whole-roadmap weighted score still 56.83% (5 complete, 18 partial), because T040/T041/T050/T070/T071 broader criteria are not yet fully satisfied. No invented completion points. Next candidate #1496 plus remaining equal-scope/authority convergence.


## Granular progress rubric — 2026-12-05

Owner requested a more informative estimate than the historical binary/half-complete score of 56.83%. Preserve every original phase weight, divide each phase equally among its existing tasks, and divide each task equally among the explicit checkpoints listed below. Score = sum(task weight × demonstrated checkpoints / total checkpoints). This is a project-management estimate based on accumulated verified execution evidence, not a measured fraction of source code or a production acceptance certificate. Completed checkbox criteria stay unchanged; do not infer independent approval or live acceptance from synthetic tests. Count bounded merged implementation/tests separately from final production acceptance. Keep this checkpoint denominator stable unless an explicit scope decision is documented. Do not count new PRs merely for being created; update only demonstrated checkpoint evidence. 100% requires all original acceptance criteria, including final release/readback.

Baseline: canonical `68a39dc9bef7e18c976021156b1addfee8dd3ec5`; live public/internal both `b23df50db5e37bf41928bcb86717167facd333e0` (RC1490, direct Cloudflare readback successful). #1496 protected-merged, exact candidate CI 4/4, integrated CI 6/7 at observation; #1498 head `3fceb811f7136929843af88ad1c31e9365d6016b`, candidate 2/4, not merged or counted as completed. Evidence: previous checkpoints, PR #1429 comments 7375359473, 7409992309, 7410796796, 7414144588, 7416401174, 7428878837, baseline-to-canonical compare and current deploy/run readback. No fresh exhaustive re-execution of all historic checks in this scoring pass.

| Task | Checkpoints | Demonstrated | Remaining |
| --- | --- | --- | --- |
| T001 | 1/1 | baseline/inventory | none |
| T002 | 4/5 | fresh heads/overlaps; deployed SHA; scoped sources/migrations; browser evidence | final integrated scope recheck |
| T003 | 3/4 | spec/plan review; scoped dependency/authority analysis; bounded findings resolved | remaining cross-surface discrepancies |
| T010 | 1/1 | appointment regression and shared attendance semantics | none for bounded task |
| T011 | 1/1 | first reply, partial/denied channel evidence and regression | none for bounded task |
| T012 | 1/1 | finance reconciliation and authority audit | none for bounded task |
| T013 | 1/1 | artist vs assignee regression | none |
| T014 | 3/5 | attendance facts; booked-project deposit scope; native reply classifier/target and #1496 merged | equal-scope enquiry/client/Today integration incl #1498; authoritative mixed-channel reply facts |
| T020 | 4/5 | existing tokens/StateViews; RecordRow; DetailContext and status/attendance primitives; shared hub navigation/row tests | complete common action/header/status pattern across consumers |
| T021 | 4/6 | collapsed sections; shared internal notes; original reference/source controls; scoped chat context | fully shared search/filter presentation; shared channel-aware message preview |
| T030 | 4/5 | identity and artist context; shared notes and preserved permissions; booking/edit controls; scoped reply navigation | full detail hierarchy/action consistency |
| T031 | 5/7 | record rows; artist/workflow filters; active/all/closed; board; back navigation | complete batched/no-N+1 proof; global archive contract resolution |
| T040 | 4/5 | source identity/original brief and placement; signed reference access; calculator separate from artist estimate; RC1490 unknown-rate acceptance | end-to-end agreed-price distinction and live converted calculator/reference scenario where available |
| T041 | 3/4 | project vs session deposit evidence; finance capability preservation; manual estimate validation | complete project progress/payment summary convergence |
| T050 | 4/5 | native artist scope; email artist-client routes; partial/denied history states; existing previews and separate latest/activity evidence | final mixed-channel action/preview consistency, #1498 CI and live acceptance as available |
| T051 | 3/4 | activity scope and pagination; shared client/enquiry/project note presentation; follow-up scope | cross-entity chronological history/technical separation |
| T060 | 4/6 | Today scope; Follow-ups; Money shared rows; Settings shared navigation | Calendar full-page primitive convergence; Marketing scope integration with its owner |
| T061 | 2/5 | direct API/capability comparison; indirect operator contract inventory and gaps | activity entity/paging contract; first reply contract; email/finance/action-level authority parity |
| T070 | 4/6 | offline responsive matrix/screenshots; focus/blur and composer layout synthetic; back/scroll scenarios; EN/RU | physical-device keyboard/safe areas; supported themes contrast and target coverage |
| T071 | 5/6 | Vitest; typecheck; build; mobile/WebKit; pgTAP/security checks on verified slices | final integrated exact-head regression suite |
| T080 | 3/4 | spec/plan/task baseline; durable PR/release checkpoints; explicit residual acceptance list | final complete evidence convergence |
| T081 | 4/5 | exact immutable release lineage; protected gates; rollback IDs; environment separation/CRM-only releases | final integrated release including applicable staging validation |
| T082 | 3/5 | Cloudflare active readback; DB migration ledger; existing-record authenticated smoke | final scheduler/automation health; final whole-feature acceptance |

Weighted estimate: **76.11%**. Historical 56.83% is retained as the coarse full/half checklist score; the new estimate supersedes it for user-facing progress. This method change is not a new delivery. Planning only, no runtime, production, or release gate change.


## RC1502 release and acceptance checkpoint — 2026-12-05

- Exact canonical `3d00bb832a30c01de1e251f756bad20a4d6aa378` all seven integrated checks green, all five candidates (#1496/#1498/#1500/#1501/#1502) independently exact CI 4/4 and technical self-review, not formal independent approvals. Public run [47501211072](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47501211072) and internal [47501213427](https://github.com/vvetrov41-lgtm/Vishar-site/actions/runs/47501213427) both success. Cloudflare direct readback public `87e9afb6-af8d-4337-a7e5-1d665eb53cbe`, internal `f6a23d8b-d8ad-40c2-bc87-ce471d4ead1c`, both exact canonical and successful. Repo/live migration sets matched 445/445, no missing or unexpected versions.
- Authenticated read-only acceptance: internal December 2026 calendar displays 2 consultation outcome controls in All artists, 2 for Kristina, 0 for Vladimir, 2 again on restoring All. Production SQL confirms 2 ended confirmed consultations belonging to Kristina only. Public calendar renders December and both outcome controls. No status buttons clicked; no booking or customer mutation. Failure/retry and delayed read scope cases remain synthetic; no live older-unanswered vs newer-answered fixture at preflight. No fake records. Physical device keyboard remains unverified.
- T060 calendar checkpoint earned: shared loading/error states, explicit availability uncertainty/retry, scoped appointment and consultation controls, exact CI and authenticated sampled production acceptance. T060 now 5/6, remaining Marketing scope integration with its owner. Granular estimate 76.1095238095 + (5 / 6) = **76.94%**. Original denominator unchanged; no credit for unrelated candidate code merely created. Other checkpoints unchanged; calendar date-zone follow-up separate.
- Parallel dot candidates reviewed on exact heads with no blocking findings in bounded scope: #1504 `9bcb6fa877f902bc723aabc32f4ff0a4e22b8621` review 6201847177 (test timezone stability); #1505 `cd6ea0222c3c318a2b97b7d631d6c7fc2a83234f` review 6201847434 (stacked on #1504, month artist civil dates, not week/day); #1506 `20816e708e0a3a1ab69b070a8e3d7f0594727b59` review 6201847692 (synthetic calculator/estimate/session price distinction); #1507 `93b521c2f718af8b54c9d6284d8e6ba4beb482ee` review 6201847934 (empty native thread ordering); #1508 `1a92c39967b136cd2917dff50eb2033cf1f822d0` review 6201848227 (stable fixed-set activity paging). All observed candidate workflows successful. COMMENT reviews, not formal approvals. Not merged/deployed; respect draft/stack dependencies and fresh release/CI checks. Do not imply live calculator, mixed-channel or history-concurrency acceptance from tests. Next: integrate reviewed candidates with dot handoff and exact current base; coordinate marketing.


## RC1508 partial release and T040 checkpoint — 2026-12-05

- Five reviewed dot candidates protected-merged into `e2157dadd8229c940fb0b4ea1387d243c1ff279a`; all seven exact integrated workflows green. Internal release 47507126780 successful, deployment `beb1fe4b-dc62-4737-9f99-145e95267688`; public release 47507123821 safely stopped before mutation after concurrent Marketing #1499 advanced canonical to `61fbb5d27f1c50af278d78e3884db5a4d3c087fa`. Public still RC1502. No claim that RC1508 is fully deployed. Marketing DB release 47507694740 succeeded, exact version sets 446/446, no missing/extra. TattooAI worker rollout completed; separate scheduler release 47508567791 in progress at observation. Preserve dormant activation policy and do not start duplicate rollout.
- T040 final bounded checkpoint earned: #1506 route regression asserts explicit 'Indicative only, not an agreed price', client calculator £7,840–£9,800, artist estimate £2,520 (edited to £3,000) and recorded session price £840, no session-price write, preserved original request. Exact candidate and integrated CI green; code is test-only, not an actual payment or legal agreement. Live aggregate: 22 converted projects with source enquiry, zero containing calculator data; live combined scenario unavailable, as expressly allowed by the rubric. Previous live estimate/reference acceptance remains unchanged. T040 now 5/5 for presentation/authority distinction, not proof of agreed payment. No synthetic production records. +1.00 point, cumulative **77.94%** (76.1095238095 + 5/6 + 1). Keep T014/T050/T051 broader convergence open despite internal native-thread live acceptance and paging tie-breaker. T060 Marketing and final release acceptance still open. No denominator change.
- #1509 candidate `ebaa1d4cf8078cfc7d8239cee884eb9f044abbe4` adds rollback-only pgTAP fixture against disposable canonical DB, 63 equal-time rows, entity filters, cursor and range validation, ACL and legacy RPC checks. Dedicated PR workflow 47508701495 in progress; no production DDL, no active migration. Shared-client cross-artist and insert-during-paging cases remain to extend; candidate not ready. No T061 checkpoint earned yet. Continue after exact candidate test results and shared release ownership check.
