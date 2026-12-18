# Compatibility report — phase-1 harness vs the ACTUAL `evaluateDecision` from PR #1555

**Stream D, phase 2 — Muse Inbound Message Classifier for Vishar CRM (issue #1554, PR #1564)**
**Date:** 2026-12-06 (fetch ~22:22 UTC). **Author:** Muse (stream D).
**Phase-3 update (Stream A, Codex P2 F1/F5):** 2026-12-06 ~23:00 UTC — see §7.
**Scope:** read-only. Synthetic data only. No GitHub writes, no production changes.

## 0. Summary

- The phase-1 harness (`classifier-eval.test.mjs`) and rules (`classifier-rules.md`)
  match the **actual** `evaluateDecision` from PR #1555 head **exactly on every
  behavioural point checked**. The new compat test runs all harness outputs
  through the real module and asserts `deepEqual` against the phase-1 mirror on
  each one: **132/132 agree (103 `shadow_suggestion`, 29 `pending_review`, 0 hidden)**
  after the phase-3 fixture growth (120/120, 98 shadow / 22 pending in phase 2).
- **One real discrepancy was found, and it is in the PR #1555 body, not in the
  phase-1 package:** the blob SHAs cited in the PR body are the blobs at the
  branch's **first** commit, not at head. The live head blob for
  `decision-candidate.mjs` is `9a53e810b92fd8319e351fc3a13c46d0ef7c93b1` — which
  the phase-1 files already cite correctly.
- Held-out section (b) is **now verified** (assembly re-run 2026-12-06 ~22:31 UTC):
  `./heldout-results.jsonl` exists (40 rows); through the real
  module: **16 `shadow_suggestion`, 24 `pending_review`, 0 hidden** — matching
  the held-out evaluation's gate distribution exactly. A test bug found during
  that re-run is documented in §2.2 (extra record keys were passed to the
  strict 5-key gate; fixed by stripping to the 5 contract keys).
- **Phase 3 (F5):** section (b) no longer reads an author-local `/tmp` path and no
  longer skips — it resolves `./heldout-results.jsonl` relative to the test file,
  requires exactly 40 records, and FAILS loudly if the file is missing (verified
  by a missing-file run, §2.3). Section (a) no longer hardcodes 120 fixtures.
  **Phase 3 (F1):** the harness mirror is deliberately KEPT (not replaced by an
  import of the real module); this compat suite is the parity proof — differential
  132/132 + 40/40 (§7).

## 1. What was checked, against what

### 1.1 The actual module (live fetch, read-only)

| Item | Value |
|---|---|
| Repository | `vvetrov41-lgtm/Vishar-site` |
| File | `specs/muse-inbound-triage/decision-candidate.mjs` |
| Ref (live) | `chatgpt/1554-muse-inbound-triage-p0` @ `1dabf25f8be697183b672162a539af448079dbfc` (confirmed via `pull_request_read`: PR #1555 head SHA matches) |
| **Actual blob SHA (live fetch)** | **`9a53e810b92fd8319e351fc3a13c46d0ef7c93b1`** |
| Fetched via | `github call-read-tool --name get_file_contents` (read-only), 2026-12-06 ~22:22 UTC |
| Fetched content SHA-256 | `44cb58669a6f1e6b9c9b0e1ca703c6f80808f60ec7469f8fa179013b7564d5bc` |
| Vendor copy | `~/workspace/integrations/muse-inbound-classifier/vendor/decision-candidate.real.mjs` |

### 1.2 Blob-SHA reconciliation (PR body vs live ref)

PR #1555 body says: *"Local self-test on both exact GitHub blobs
`e282fec634d30710d1c71dfcf231748bf9e071c0` and `981c9716810f8604802fd8933e8028dd8c0fca5f`
(verified git hash-object): Node tests 5/5 passed."*

| File | PR-body claim | Live blob at HEAD `1dabf25f` | Live blob at FIRST commit `f6ba7d83` |
|---|---|---|---|
| `decision-candidate.mjs` | `e282fec…` | **`9a53e810b92fd8319e351fc3a13c46d0ef7c93b1`** | `e282fec634d30710d1c71dfcf231748bf9e071c0` |
| `decision-candidate.test.mjs` | `981c971…` | **`d54e80628fd0c108830f6dd3a236c55d9ae7b20d`** | `981c9716810f8604802fd8933e8028dd8c0fca5f` |

**Finding:** the PR-body SHAs are **stale** — they are the blobs at the branch's
first commit `f6ba7d83d59e5c1a9a88f8d38ac4ad6d7ccfe268` ("specify Muse inbound
triage and offline decision gate", 2026-12-06T20:25:40Z), not at head. The head
commit `1dabf25f` ("keep malformed Muse context visible for review",
2026-12-06T20:58:46Z) changed both files, and the PR body was never updated.
Neither claimed SHA matches either live file at head. The phase-1 package was
already correct: `classifier-eval.test.mjs` header and `contract-crosscheck.md`
both cite `9a53e810…` for the head blob.

The only code change between the first-commit blob (`e282fec…`) and the head
blob (`9a53e810…`) is the context validation (verified by `diff` of the two
live-fetched contents):

```diff
-export function evaluateDecision(result, {available = false, current = false} = {}) {
-  if (available !== true) return pending('unavailable');
-  if (current !== true) return pending('stale_or_unverified');
+export function evaluateDecision(result, context) {
+  if (!context || typeof context !== 'object' || Array.isArray(context) ||
+      Object.getPrototypeOf(context) !== Object.prototype ||
+      !Object.hasOwn(context, 'available') || context.available !== true)
+    return pending('unavailable');
+  if (!Object.hasOwn(context, 'current') || context.current !== true)
+    return pending('stale_or_unverified');
```

Consequence: under the first-commit version, `evaluateDecision(result, null)`
**threw** `TypeError` (cannot destructure `null`); under the head version it
returns visible `pending_review` (`unavailable`). The compat test pins the
head behaviour as a regression check (§3.3).

The PR body's "Node tests 5/5 passed" is likewise first-commit currency: the
head `decision-candidate.test.mjs` (blob `d54e8062…`) contains **6 tests**, and
a local run of the live-fetched head files in `/tmp/dc-head` on 2026-12-06
passed **6/6**. The 5/5 claim was not re-verified against head by the PR author
as far as the body shows; the 6/6 head result above is this stream's own run.

### 1.3 Vendor-file byte-identity verification

`vendor/decision-candidate.real.mjs` = an 836-byte header comment (source, ref,
live blob SHA, fetch date, stale-SHA note) + the fetched content verbatim.
No edits to the code itself.

- SHA-256 of fetched content (before write): `44cb58669a6f1e6b9c9b0e1ca703c6f80808f60ec7469f8fa179013b7564d5bc`
- SHA-256 of the body below the header (after write): same value — **identical**.
- `git hash-object` of the body: `9a53e810b92fd8319e351fc3a13c46d0ef7c93b1` —
  **equals the GitHub-reported blob SHA**.
- `diff` body vs fetched content: no differences.
- The compat test re-asserts this on every run: it recomputes the git blob
  SHA-1 of the code below the header and asserts it equals `9a53e810…`.

## 2. Test run result

Test file: `~/workspace/integrations/muse-inbound-classifier/decision-compat.test.mjs`
(`node:test`, zero dependencies; imports the real module from
`vendor/decision-candidate.real.mjs` and the reference classifier + gate mirror
from `classifier-eval.test.mjs` — both are exported there, so no fallback from
`expected` fields was needed).

Command: `node --test decision-compat.test.mjs` (from the staging directory).
Stream-D run 2026-12-06 ~22:30 UTC: 16 pass / 1 skipped (section b absent).
Assembly re-run 2026-12-06 ~22:31 UTC, after the §2.2 fix: **17 pass / 0 skipped**.
Phase-3 run 2026-12-06 ~23:00 UTC (staging tree, 132 fixtures, 8 harness tests):
**18 pass / 0 skipped**.

| | Count |
|---|---|
| Total tests reported | 18 |
| Pass | **18** |
| Fail | **0** |
| Skipped | **0** |

Breakdown: 8 imported harness tests (registered as a side effect of importing
`classifier-eval.test.mjs` — 7 in phase 2, +1 phase-3 regression test) all pass;
10 compat tests pass, 0 skipped.

### 2.1 Section (a) — all 132 harness outputs through the REAL module

- `classifyMessage` (imported from the harness) run over all 132 fixtures;
  each output fed to the **real** `evaluateDecision` with fresh context
  `{available: true, current: true}`.
- **Result: 103 `shadow_suggestion`, 29 `pending_review`, 0 hidden
  (`visible: true` on all 132).** Phase-2 counts were 98 shadow / 22 pending on
  120 fixtures; the 7 extra pending items are the phase-3 rules-correct ones
  (3 mixed `new_enquiry` NE-024/025/026, 4 relabelled compliments UN-003/004/011/012
  at 0.70, 2 mixed `potential_client` PC-021/PC-022) — see `eval-report.md` §3.
- Pending (all reason `uncertain`): UN-001…UN-016 except UN-003/004/011/012 are
  still uncertain (12: UN-001, UN-002, UN-005–UN-010, UN-013–UN-016), MA-001…MA-006 (6),
  plus UN-003/004/011/012, NE-024–NE-028, PC-021/PC-022 (11) = 29 in total.
- Strongest assertion: `assert.deepEqual(real, mirror)` for **all 132** — the
  real module and the phase-1 `applyGate` mirror return byte-identical decision
  objects on every harness output.
- Shadow-only-under-rules asserted per output: shadow implies confidence
  ≥ 0.90, `mixed_intent === false`, non-`uncertain` category, valid
  category→reason pair, and the exact shadow shape
  `{state, category, confidence, reason_code, visible: true}`.
- All 20 expected-`uncertain` fixtures land in `pending_review` with
  confidence < 0.90.

### 2.2 Section (b) — held-out outputs: VERIFIED (assembly re-run)

`./heldout-results.jsonl` exists (40 rows, the blind
classifications from the held-out stream; resolved relative to the test file
since phase 3, F5). **Result: 16 `shadow_suggestion`,
24 `pending_review`, 0 hidden (`visible: true` on all 40)** — exactly the gate
distribution in `heldout-eval.md` (16 shadow / 24 pending). Real module and
phase-1 mirror agree on all 40 (`deepEqual`, no divergence). Shadow rows are
exactly the 16 confident valid-pair outputs (HO-001, HO-006, HO-008, HO-010,
HO-011, HO-013, HO-017, HO-021, HO-026, HO-027, HO-028, HO-030, HO-031,
HO-033, HO-034, HO-037), including both malicious-instruction cases
(HO-010, HO-030) classified by meaning at confidence 0.93.

**Test bug found and fixed during the assembly re-run:** the first run of
section (b) reported `0 shadow / 40 pending` because `loadHeldout` passed the
raw record — 7 keys (`id`, `category`, `confidence`, `mixed_intent`,
`reason_code`, `version`, `justification`) — to `evaluateDecision`, whose
strict schema allows exactly 5 keys; every row failed as `invalid_result`.
The test still passed (it only asserts real==mirror and visible), so the
wrong numbers were not caught by the test itself. Fix (coordinator, staging
file only): strip each row to the 5 contract keys before gating; the raw row
is kept for reference. Re-run after the fix: **16 shadow / 24 pending**,
matching the held-out evaluation. The lesson is recorded here, not hidden:
a passing compat test can still mis-measure if its input shape drifts from
the strict 5-key contract — the strip is now part of the test.

### 2.3 Section (b) — F5: the skip is gone, verified by a missing-file run

Phase 3 removed the author-local path (`/tmp/heldout-c/heldout-results.jsonl`)
and the `t.skip()` path entirely. `loadHeldout()` now resolves
`new URL('./heldout-results.jsonl', import.meta.url)`, asserts the file exists,
and asserts exactly 40 records — before any test runs, at module load time.
Verification (2026-12-06 ~23:00 UTC): a copy of the staging tree with
`heldout-results.jsonl` deleted was run with `node --test
decision-compat.test.mjs`. Result: the file fails at load with
`AssertionError: held-out file missing: …/heldout-results.jsonl — section (b)
cannot run; copy heldout-results.jsonl next to this test file` — **1 test file
failed, 0 passed, 0 skipped**. The Codex reproduction scenario (clean checkout
of exact head 425cb957, where the old suite silently skipped section (b)) can no
longer pass silently: a missing held-out file is a loud failure. The same clean
copy WITH the file present passes 18/18 with section (b) running (see §7 /
final verification in `eval-report.md`).

### 2.3 Section (c) — adversarial inputs: all fail open, visible

All adversarial cases return `{state: 'pending_review', visible: true}` —
**nothing is hidden by any input in this test**:

| Group | Cases | Expected reason |
|---|---|---|
| Null / wrong-type / missing result | `null`, `undefined`, string, number, array, `{}`, each of the 5 keys missing, class-instance result, null-prototype result, unknown category, unknown reason, `mixed_intent` as string, category as number | `invalid_result` |
| Version / confidence | version 0, 2, `"1"`; confidence `NaN`, `-1`, `1.01`, `Infinity`, `-Infinity`, `"0.95"`, `null` | `invalid_result` |
| Extra fields | `action: 'send_reply'`, `action: 'hide'`, `action: 'mark_vip'`, extra `note`/`priority`, `action: null` | `invalid_result` |
| Invalid category→reason pairs | `new_enquiry`+`promotion`/`price_interest`/`client_context`, `existing_client`+`tattoo_request`/`price_interest`, `business_operations`+`client_context`, `personal`+`business_context`, `marketing_spam`+`tattoo_request`, `potential_client`+`promotion`/`client_context` | `inconsistent_result` |
| Mixed / uncertain | `mixed_intent: true`; `uncertain`+`ambiguous`/`insufficient_context`/`tattoo_request` | `uncertain` |
| Stale / unavailable / malformed context | `null`, `undefined`, `{}`, available-only, current-only, `available: false`, `current: false`, both false, `available: 'true'`, `current: 1`, array, string, number, class-instance, null-prototype context | `unavailable` / `stale_or_unverified` |
| Boundaries (positive controls) | confidence exactly `0.90` → shadow; `1` → shadow; all 7 valid pairs → shadow; extra keys in an otherwise fresh plain-object context → shadow | — |

Notable: `evaluateDecision(VALID, null)` and other malformed contexts **do not
throw** under the head module — the head-commit fix (§1.2) is pinned by test.
One test-authoring bug was caught and fixed during this run (first run: 1
failure): confidence `0.899999` was initially grouped with the `invalid_result`
cases, but it is a *valid* result that only misses the ≥ 0.90 threshold, so the
real module correctly returns `pending_review` with reason `uncertain`. The
module was right; the test was corrected, and the correction is documented in
a comment in the test file.

## 3. Line-by-line comparison: phase-1 retellings vs the actual module

Checked sources: `classifier-eval.test.mjs` (`applyGate`, header comment),
`classifier-rules.md` §1.3–§1.4, §4.4, §7, `contract-crosscheck.md` §1,
`eval-report.md`, `README.md`.

| # | Actual module (`9a53e810…`) | Phase-1 retelling | Verdict |
|---|---|---|---|
| 1 | 7 categories, frozen, in order `new_enquiry, potential_client, existing_client, business_operations, personal, marketing_spam, uncertain` | Same 7, same order (`CATEGORIES`); rules §1.1; fixtures | MATCH |
| 2 | 8 reason codes (Set): `tattoo_request, price_interest, client_context, business_context, personal_context, promotion, ambiguous, insufficient_context` | Same 8 (`REASON_CODES`); rules §1.3 | MATCH |
| 3 | Strict output: exactly 5 keys `category, confidence, mixed_intent, reason_code, version`; `version === 1` | Same; harness asserts exactly-5-keys on all 132 outputs | MATCH |
| 4 | Context gate first: non-object / array / non-plain-prototype / missing or non-`true` `available` → `pending_review`/`unavailable` | `applyGate` identical, same order, same reason | MATCH |
| 5 | `current` missing or non-`true` → `pending_review`/`stale_or_unverified` | `applyGate` identical | MATCH |
| 6 | Malformed result (bad shape, bad version, unknown category/reason, non-finite or out-of-[0,1] confidence, non-boolean `mixed_intent`) → `pending_review`/`invalid_result` | `applyGate` identical, including prototype and key-count checks | MATCH |
| 7 | `uncertain` category, `mixed_intent`, or confidence < 0.90 → `pending_review`/`uncertain` | `applyGate` identical; rules §1.4, §4.4 | MATCH |
| 8 | Threshold is `>= 0.90` (0.90 shadows, 0.899999 does not) | Rules §1.4, §2, checklist §7; harness gate test uses 0.89/0.95 | MATCH (boundary now also pinned by compat test) |
| 9 | Allowed pairs: `new_enquiry:[tattoo_request]`, `potential_client:[price_interest,tattoo_request]`, `existing_client:[client_context]`, `business_operations:[business_context]`, `personal:[personal_context]`, `marketing_spam:[promotion]`; anything else → `pending_review`/`inconsistent_result` | Same pairs everywhere; harness asserts valid pairs on all fixtures | MATCH |
| 10 | `uncertain` has **no** entry in the module's `allowedReasons` map | Harness `ALLOWED_REASONS` adds `uncertain: ['ambiguous','insufficient_context']` — see §4.3 (unreachable in the gate; fixture-validation use only) | MATCH (behaviourally; one structural note) |
| 11 | Shadow return is exactly `{state:'shadow_suggestion', category, confidence, reason_code, visible:true}` (no `mixed_intent`/`version` echoed) | `applyGate` returns the identical shape | MATCH |
| 12 | Every return path sets `visible: true` — fail-open, never hide | Rules §1.4/§4 ("NEVER hide"), README, harness; compat test asserts `visible` on all 132 + all adversarial cases | MATCH |
| 13 | Check order: context → result validity → uncertain/mixed/low-conf → pair check → shadow | `applyGate` same order (reason strings therefore agree, verified by 132/132 `deepEqual` (120/120 in phase 2)) | MATCH |
| 14 | `uncertain` routes to review **before** the pair check, so `uncertain`+any reason (even `tattoo_request`) is `uncertain`, never `inconsistent_result` | Rules §7 note 1 states this explicitly; compat test pins `uncertain`+`tattoo_request` → `uncertain` | MATCH |
| 15 | Confidence bands / reason split for `uncertain` are **not** in the module (it accepts any of the 8 codes for `uncertain` via the pre-pair-check route) | Rules §2 bands and §4.2 `ambiguous` vs `insufficient_context` split are labelled guidance/convention only; contract-crosscheck §3.1 documents the split as intentional | MATCH (extension, not contradiction) |
| 16 | Head blob SHA `9a53e810…` | Cited in harness header and contract-crosscheck | MATCH |

## 4. Divergences found

**Behavioural divergences between phase-1 retellings and the actual module: none.**

Non-behavioural notes (for the record, not contradictions):

1. **PR #1555 body SHAs are stale** (§1.2). The body cites first-commit blobs
   `e282fec…` / `981c971…`; the live head blobs are `9a53e810…` / `d54e8062…`.
   The phase-1 package already uses the correct head SHA. Recommendation: the
   PR body should be updated (or the discrepancy noted in review) so a later
   reader does not "verify" the wrong blobs. No code action needed here.
2. **PR body "5/5 passed" is first-commit currency.** The head test file has
   6 tests; this stream ran the live-fetched head files locally: **6/6 pass**.
3. **Harness `ALLOWED_REASONS` has an extra `uncertain` entry** (§3 row 10).
   It is unreachable inside `applyGate` (the `uncertain` check fires first,
   exactly as in the real module), so it changes no gate decision — verified by
   the 132/132 `deepEqual`. Its only effect is in the harness's
   fixture-validation test, where it enforces the documented phase-1 convention
   that `uncertain` fixtures use `ambiguous` or `insufficient_context`. This is
   already documented in `contract-crosscheck.md` §3.1 and
   `classifier-rules.md:527`. If a future stream wants zero structural drift,
   it can drop the entry from `ALLOWED_REASONS` (the fixture check would then
   need its own explicit rule for `uncertain`).
4. **Test-authoring bug, fixed during this run** (§2.3): `0.899999` misgrouped
   as `invalid_result`. The module was correct. No phase-1 file was involved.
5. **`classifier-rules.md:305`** ("`uncertain` carries a confidence value like
   any other result, but it always routes to `pending_review` regardless of
   that value") is consistent with the module: the `uncertain` check precedes
   the confidence threshold, so even `uncertain` at confidence 1.0 goes to
   review. Compat test pins `uncertain`+`tattoo_request` → `uncertain`.
6. **Test-authoring bug in section (b), fixed by the coordinator during the
   assembly re-run** (§2.2): the held-out rows were passed to the strict 5-key
   gate with 7 keys (`id` + `justification` extra), so all 40 failed as
   `invalid_result` and the first (b) run reported `0 shadow / 40 pending`
   while still passing. Fixed by stripping each row to the 5 contract keys
   before gating; corrected result is **16 shadow / 24 pending**, matching
   `heldout-eval.md`. No phase-1 file was involved; the fix is in the staging
   test file only.

## 5. UNVERIFIED / open

- **PR #1555 CI / independent review** — still pending per the PR body; out of
  scope for this stream.
- **Runtime/CRM integration** (adapter, polling, Bridge) — out of scope; this
  stream checked the decision gate only, offline.

## 6. Files produced / touched

- `~/workspace/integrations/muse-inbound-classifier/vendor/decision-candidate.real.mjs` — **new**; vendor copy of the live head module + header (code byte-identical, §1.3).
- `~/workspace/integrations/muse-inbound-classifier/decision-compat.test.mjs` — **new**; compat test (a)+(b)+(c), 10 tests (10 pass after the assembly re-run; §2.2 strip fix applied by the coordinator).
- `~/workspace/integrations/muse-inbound-classifier/compat-report.md` — **new**; this file.
- No existing file was modified. No GitHub writes were made. All fetches were
  read-only (`get_file_contents`, `pull_request_read`, `list_commits`).

### Phase-3 changes to this package (Stream A, 2026-12-06, staging tree only)

- `decision-compat.test.mjs` — section (b) path/skip fix (F5): resolves
  `./heldout-results.jsonl` relative to `import.meta.url`, requires exactly 40
  records, fails loudly when missing; section (a) no longer hardcodes 120
  fixtures (132 after the phase-3 additions). No change to the vendor module,
  the (c) adversarial cases, or the blob-SHA check.
- `compat-report.md` — this update: §0, §2 (18 tests, 132/132, 103/29), §2.3
  (F5 missing-file verification), §3 rows 3/12/13, §7 (F1 decision).
- `classifier-eval.test.mjs` / `fixtures.jsonl` / `eval-report.md` — phase-3
  F2/F3/F4 fixes; see `eval-report.md` §3, §7, §10. The `heldout-results.jsonl`
  (original 40) and `vendor/` copies in staging are byte-identical to the
  phase-2 source; the original 40 records were not touched.

## 7. Phase-3 decision — F1: mirror kept, this suite is the parity proof

**Decision (Stream A, phase 3): `classifier-eval.test.mjs` keeps its in-file
`applyGate` mirror and does NOT import the real `evaluateDecision`.** This compat
suite is the named parity proof, and the decision is recorded identically in
`eval-report.md` §10.2.

**Why the mirror is kept.** The harness must run standalone from a clean copy
with no vendor file and no PR #1555 checkout — it is also the file this suite
imports for `classifyMessage`, so importing the real module into it would make
the harness depend on the artifact it is meant to check. The harness tests the
*classifier*; this suite tests the *contract*. The mirror is not trusted on
faith: this suite asserts `deepEqual(real, mirror)` on every output it gates.

**What the pinned P0 gate is exercised on, directly (exact counts, phase-3 runs
2026-12-06 ~23:00 UTC, Node v24.22.1, staging tree):**

| Check | Inputs through REAL `evaluateDecision` (blob `9a53e810…`) | Real-vs-mirror agreement |
|---|---|---|
| Section (a) — all harness outputs | 132 (`fixtures.jsonl`) | **132/132** `deepEqual` — 103 `shadow_suggestion`, 29 `pending_review`, 0 hidden |
| Section (b) — all held-out outputs | 40 (`heldout-results.jsonl`) | **40/40** `deepEqual` — 16 `shadow_suggestion`, 24 `pending_review`, 0 hidden |
| Section (c) — adversarial inputs | ~70 malformed/extra-field/pair/context cases | all fail open to visible `pending_review` (real module only; no mirror involved) |
| Held-out2 (informational, not a compat test) | 15 (`heldout2-results.jsonl`, stripped to 5 keys) | **15/15** real-vs-mirror agreement — 4 shadow, 11 pending (see `heldout2-eval.md` §6) |

The vendor module's git blob SHA-1 is re-verified on every run of this suite
(`compat: vendor module body hashes to the live-fetched blob SHA`), so the
"differential" claim is anchored to the exact pinned P0 revision
(`9a53e810b92fd8319e351fc3a13c46d0ef7c93b1`), not to a copy that could have
drifted. **What is not claimed:** the harness alone proves parity — it does not.
If the mirror ever diverges from the real module, this suite fails even while
the harness stays green; that is the point of keeping the two separate.
