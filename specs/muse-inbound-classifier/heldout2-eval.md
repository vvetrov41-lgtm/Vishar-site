# Muse Inbound Message Classifier — Held-Out Evaluation Report 2 (Stream A, Phase 3)

- **Date:** 2026-12-06
- **Issue:** vvetrov41-lgtm/Vishar-site #1554 — «CRM + Muse: unified inbound triage for Gmail, WhatsApp and Instagram»
- **Rules (authoritative):** `classifier-rules.md` v1
- **Contract source (read-only):** PR #1555, head `chatgpt/1554-muse-inbound-triage-p0`
  (`1dabf25f8be697183b672162a539af448079dbfc`), `specs/muse-inbound-triage/decision-candidate.mjs`.
  No PR #1555 / #1556 / #1560 files were modified.
- **Deliverables** (all in `~/workspace/integrations/muse-inbound-adapter/` — staging copies
  mirroring future repo paths under `specs/muse-inbound-classifier/`):
  - `heldout2-fixtures.jsonl` — 15 held-out fixtures (phase-1 schema + `expected_mixed_intent`)
  - `heldout2-results.jsonl` — 15 classifications by the fixed phase-3 reference classifier
  - `heldout2-eval.md` — this report
- **All data is synthetic and invented.** No real client names, emails, phones, or message texts.
- **Classifier under test:** the phase-3 reference classifier in `classifier-eval.test.mjs`
  (F2/F3/F4 fixes). The classifier is a TEST ORACLE (rule-based harness baseline), not Muse —
  agreement here is harness agreement, never Muse accuracy.

## 1. Method

The fixed reference classifier labelled 15 held-out inputs in a single run. The fixtures
and their expected labels were authored from `classifier-rules.md` v1 WITHOUT using them
to tune the classifier — tuning used only the `fixtures.jsonl` regressions (F2/F3/F4).
The classifier was frozen before the scored run; nothing was re-labelled to fit the
results: the one miss is reported as a miss, with analysis stating whether it is a
classifier error, an expected-label error, or a rules/harness divergence.

Scoring rules used (same as `heldout-eval.md` §1):

- **Category accuracy** — result `category` equals `expected_category`.
- **Reason-code accuracy** — result `reason_code` equals `expected_reason_code`.
- **Mixed-intent accuracy** — result `mixed_intent` equals `expected_mixed_intent`
  (new in this set; every fixture declares it).
- **False negatives (anti-drop, target 0)** — an expected `new_enquiry` or
  `potential_client` classified as `marketing_spam` or `personal`. An expected lead
  classified as `uncertain` is **not** a false negative (it routes to visible
  `pending_review`), but is tracked separately.
- **Gate** — per PR #1555 / rules v1 §1.4: `shadow_suggestion` iff `confidence >= 0.90`
  **and** a valid category→reason pair **and** `mixed_intent == false` **and**
  `category != uncertain`. Everything else is `pending_review`. **All 15 messages stay
  visible** in both gates (shadow mode first; nothing is ever hidden in v1).
- **Confidence** — `min_confidence` in the expected file is the *lower bound* of the
  rules-v1 confidence band for the case, not a flat 0.90 and not an equality target.
  A confident case passes when `confidence >= min_confidence`; uncertain cases carry
  `min_confidence: 0` (no lower bound).

Pre-run disjointness fix (declared here, not hidden): the first authored draft of this
set contained three texts byte-identical to tuning fixtures (H2-006 = NE-025, H2-008 =
NE-027, H2-015 = UN-002). All three were reworded — same expected labels, same rules
basis, same channels/languages — BEFORE the scored run, and the classifier was not
touched in the process. The scored run below is the single run on the final set;
numbers from the superseded draft were discarded, not reported.

## 2. Held-out set breakdown (n = 15)

### 2.1 By expected category and reason code

| Expected category | n | Expected reason code | n |
|---|---|---|---|
| new_enquiry | 6 | tattoo_request | 6 |
| potential_client | 4 | tattoo_request | 3 |
| potential_client | — | price_interest | 1 |
| existing_client | 1 | client_context | 1 |
| uncertain | 4 | ambiguous | 2 |
| uncertain | — | insufficient_context | 2 |
| **Total** | **15** | | **15** |

### 2.2 By language, channel, artist

| Dimension | Split |
|---|---|
| Language | en 9 / ru 6 |
| Channel | gmail 4 / instagram 7 / whatsapp 4 |
| Artist | vladimir 8 / kristina 7 |

### 2.3 Coverage notes

- Five cases per Codex area: F2 known-client/new-request (H2-001…H2-005: pure new
  request EN/RU, reschedule + new request, healing report + new request, positive
  existing-client control), F3 mixed booking+other (H2-006…H2-010: booking+personal
  EN/RU, booking+promotion, price+personal, price+promotion), F4 compliments vs
  textless reactions (H2-011…H2-015: bare compliment EN/RU, emoji-only EN/RU,
  compliment + emoji).
- Every fixture's `notes` field cites the specific rules section justifying the
  expected label.
- Overlap vs phase-1 `fixtures.jsonl` (132 rows) and held-out `heldout-fixtures.jsonl`
  (40 rows): exact text matches 0, normalised (case/whitespace) matches 0 (verified
  programmatically, §7).

## 3. Results — headline metrics

| Metric | Result |
|---|---|
| **Category accuracy** | **15 / 15 = 100%** |
| **Reason-code accuracy** | **15 / 15 = 100%** |
| Both category and reason correct | 15 / 15 = 100% |
| **Mixed-intent accuracy** | **14 / 15 = 93.3%** (one miss: H2-004) |
| **False negatives (lead → spam/personal)** | **0** (target 0 — met) |
| Leads → `uncertain` (visible pending_review, not an FN) | 0 |
| Invalid category→reason pairs in results | 0 |
| Output shape: all 15 have exactly the 5 contract keys + `id` + `justification`, `version: 1`, confidence in [0, 1] | pass |

### 3.1 Per-category accuracy

| Category | Expected n | Category correct | Reason correct | Mixed correct |
|---|---|---|---|---|
| new_enquiry | 6 | 6 / 6 | 6 / 6 | 5 / 6 |
| potential_client | 4 | 4 / 4 | 4 / 4 | 4 / 4 |
| existing_client | 1 | 1 / 1 | 1 / 1 | 1 / 1 |
| uncertain | 4 | 4 / 4 | 4 / 4 | 4 / 4 |

### 3.2 Accuracy by Codex area

| Area | n | Category | Reason | Mixed |
|---|---|---|---|---|
| F2 known-client / new request | 5 | 5 / 5 | 5 / 5 | 4 / 5 |
| F3 mixed booking + other | 5 | 5 / 5 | 5 / 5 | 5 / 5 |
| F4 compliments vs textless | 5 | 5 / 5 | 5 / 5 | 5 / 5 |

### 3.3 Accuracy by language

| Language | Category | Reason | Mixed |
|---|---|---|---|
| en (9) | 9 / 9 | 9 / 9 | 9 / 9 |
| ru (6) | 6 / 6 | 6 / 6 | 5 / 6 |

The single mixed-intent miss is in Russian (H2-004); category and reason are correct
in both languages on every item.

### 3.4 Confusion (result category vs expected category)

Diagonal only — no fixture was classified into a wrong category:

| Expected \ Got | new_enquiry | potential_client | existing_client | uncertain |
|---|---|---|---|---|
| new_enquiry (6) | **6** | 0 | 0 | 0 |
| potential_client (4) | 0 | **4** | 0 | 0 |
| existing_client (1) | 0 | 0 | **1** | 0 |
| uncertain (4) | 0 | 0 | 0 | **4** |

No lead was ever filed as spam/personal/uncertain, and no spam/personal message was
ever filed as a lead.

## 4. Miss-by-miss analysis

There is exactly **one** miss, and it is a `mixed_intent` miss only — category and
reason code are correct. It was not hidden, relabelled, or scored away, and the
classifier was NOT re-tuned to fix it (blindness rule, §1).

### 4.1 H2-004 — mixed_intent miss (category and reason correct)

- **Text:** «Привет! Тату зажила отлично, спасибо! А ещё хочу записаться на маленькую розу на плече.»
  (gmail / kristina / ru; thread_context «Existing client: recent session, tattoo healing»)
- **Expected:** `new_enquiry` / `tattoo_request`, confidence ≥ 0.70, `mixed_intent: true`.
- **Got:** `new_enquiry` / `tattoo_request`, confidence 0.95, `mixed_intent: false`.
- **What the rules say.** Rules v1 §4.2: two substantive intents in one message (a
  report on the existing tattoo's healing + a new tattoo request) with the new request
  leading means leading category `new_enquiry` with `mixed_intent: true`. §4.5: the
  new request is never absorbed into `existing_client`.
- **Analysis.** This is a **genuine classifier error, in the mixed-intent detector
  only**. The detector counts existing-relationship intent from the current message
  text (healing/touch-up/follow-up signals, a reschedule, or session logistics
  inside an active client thread). The healing report here uses the Russian feminine
  past «зажила», which the `CLIENT_SIGNALS` pattern `/зажив/` does not match
  («зажила» has no «в»: з-а-ж-и-л-а), so the message text scored zero client
  signals; and the thread context's own healing content («recent session, tattoo
  healing») is not counted as message intent by design. The new-request half was
  read correctly — category, reason code and the leading reading are all right —
  but the existing-business half was missed, so `mixed_intent` came out `false`.
- **Impact:** real but contained. The category is correct and no lead was lost, but
  the message routed to `shadow_suggestion` (confidence 0.95, not mixed) instead of
  to mandatory `pending_review` as a mixed message. A shadow suggestion is still
  visible — nothing was hidden — but the operator was not forced to review a
  two-intent message. This is the one case in the set where the gate outcome differs
  from the rules' intent.
- **Follow-up (for the classifier, not for this set):** the mixed detector needs
  Russian morphology coverage for healing forms («зажила», «зажил», «зажило» — the
  `/зажив/` stem misses the past-tense forms without «в») and/or a rule that
  thread-context healing content counts as existing-business intent when the
  message text itself reports on the tattoo. Either fix must be validated against
  `fixtures.jsonl` first (it was deliberately NOT applied here, to keep this set
  blind).

## 5. Confidence analysis

- **Confident cases (min_confidence > 0): 11 / 11 at or above the lower bound.**
  Zero outputs below `min_confidence`.
- **Uncertain cases (min_confidence = 0): 4**, no lower bound applies; confidences
  0.40–0.55, all plausible as "confidence that the meaning is genuinely
  undecidable" (§2.7).
- **Band audit (all 15, by hand against rules v1 §2–§3):** every confidence falls
  inside the guidance band for its case type. Points worth recording:
  - H2-001 / H2-002 at 0.95 are inside §2.1 (0.90–0.97, explicit request + details).
  - H2-003 / H2-006 / H2-007 at 0.80 are inside §2.1/§3.4 (0.75–0.89, explicit
    request, mixed → pending review).
  - H2-009 at 0.80 is inside §3.2 (0.75–0.88, short price question, mixed).
  - H2-011 / H2-012 / H2-014 at 0.70 are inside §3.1 step 3 / §3.3 (0.60–0.75,
    bare compliment).
  - H2-004 at 0.95 is inside the §2.1 band for its leading reading, but the
    confidence is arguably too high for a two-intent message — see §4.1. The
    classifier assigns 0.95 to a pure new request and does not discount for a
    missed second intent; that is a consequence of the same detector gap.
  - No confidence was inflated to reach 0.90 and no confidence was deflated to
    avoid a lean.

## 6. Gate distribution (PR #1555 decision rule, REAL evaluateDecision)

Verified by running every held-out2 result (stripped to the 5 contract keys)
through the REAL `evaluateDecision` from `vendor/decision-candidate.real.mjs`
(blob `9a53e810…`) and through the harness mirror `applyGate`: the two agree on
all 15 (`deepEqual`, no divergence).

| Gate | n | IDs |
|---|---|---|
| `shadow_suggestion` | 4 | H2-001, H2-002, H2-004, H2-005 |
| `pending_review` | 11 | H2-003, H2-006, H2-007, H2-008, H2-009, H2-010, H2-011, H2-012, H2-013, H2-014, H2-015 |

- **Visible: 15 / 15.** Shadow suggestions are suggestions only; nothing is hidden,
  moved, replied to, or converted in v1. Every `pending_review` item is visible
  with a suggested category (or `uncertain`).
- All 4 shadow items satisfy all four conditions (confidence ≥ 0.90, valid pair,
  `mixed_intent == false`, category ≠ `uncertain`). H2-004 is among them only
  because of the §4.1 miss — had `mixed_intent` been `true` as expected, it would
  have been pending_review and the split would have been 3 shadow / 12 pending.
- `mixed_intent: true` items (H2-003, H2-006, H2-007, H2-008, H2-009, H2-010) all
  route to `pending_review` regardless of confidence, as required by §1.4 / §4.2.

## 7. Verification performed (programmatic, before this report)

All checks were run by a script over the held-out2 files and the phase-1/held-out
sources; results:

1. Inputs/expected/results: 15 rows each; ids unique, H2-001…H2-015, identical
   order in both files.
2. `heldout2-fixtures.jsonl`: 15 rows, phase-1 schema plus `expected_mixed_intent`
   (`id, channel, artist, language, text, thread_context, expected_category,
   expected_reason_code, min_confidence, expected_mixed_intent, notes`); every
   `notes` field cites a specific rules section.
3. `heldout2-results.jsonl`: 15 rows, same order and ids; every row has exactly the
   5 contract keys plus `id` and `justification`, `version: 1`, confidence in [0, 1].
4. **Overlap vs phase-1 `fixtures.jsonl` (132 rows) and `heldout-fixtures.jsonl`
   (40 rows): exact text matches 0, normalised (case/whitespace) matches 0.**
   The held-out set is disjoint from both tuning sets.
5. All expected category→reason pairs are valid per §1.3; all result pairs are
   valid; all result confidences in [0, 1]; all `version: 1`.
6. Gate split (§6) recomputed through the REAL `evaluateDecision` (not a
   re-implementation): 4 shadow / 11 pending, real-vs-mirror agreement 15/15.

## 8. Honest limitations

- **Self-authored set, not production accuracy.** The held-out items, the expected
  labels, and the rules were all produced by the same team in the same session.
  The expected labels are the set author's reading of rules v1, not independent
  ground truth. 15/15 category on this set is **not** an estimate of production
  accuracy.
- **Small n.** At n = 15, one item is 6.7 percentage points; the per-area numbers
  (n = 5) are anecdotal. The set is a regression probe for F2/F3/F4, not a
  measurement of general accuracy.
- **Targeted, not fresh draws.** Every item was written to probe a Codex finding.
  The set is not a sample of real traffic and must not be read as one.
- **Reference classifier, not Muse.** The "classifier" here is the rule-based
  harness oracle. Its 15/15 says the oracle fits the rules on these shapes; it
  says nothing about how Muse itself would classify them.
- **Confidence bands are guidance.** `min_confidence` is a floor derived from the
  rules' bands; passing it means "not under-confident", not "calibrated". No
  calibration claim is made.
- **Gate semantics verified on the real module for this set** (§6), but the live
  decision layer / CRM integration was not executed here.

## 9. Conclusion

- Category accuracy **15/15 (100%)**, reason-code accuracy **15/15 (100%)**,
  mixed-intent accuracy **14/15 (93.3%)**, **zero false negatives** for
  new/potential clients into spam/personal.
- Gate: **4 shadow suggestions, 11 pending reviews, 15/15 visible** (through the
  REAL `evaluateDecision`; mirror agrees 15/15).
- The single miss (H2-004) is a genuine mixed-intent detector error with a known
  cause (Russian past-tense «зажила» outside the `/зажив/` stem; thread-context
  healing content not counted as message intent). It was reported, not fixed,
  to keep this set blind. Its operational effect is a mixed message reaching
  `shadow_suggestion` instead of mandatory review — visible, but not forced to
  review.
- The F2/F3/F4 fixes hold on unseen shapes: pure known-client new requests stay
  `new_enquiry` (never `existing_client`), booking+personal/promotion cases are
  mixed, and text compliments are `potential_client` while emoji-only reactions
  stay `uncertain`.
