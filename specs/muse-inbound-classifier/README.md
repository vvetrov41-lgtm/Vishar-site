# Muse Inbound Message Classifier — specs package

**Issue:** vvetrov41-lgtm/Vishar-site #1554 — «CRM + Muse: unified inbound triage for Gmail, WhatsApp and Instagram»
**Status:** draft specs, offline only. No runtime code, no production change, no live data.
**Base branch (future Draft PR):** `agent/platform-telegram-self-service`
**Base head (verified 2026-12-06 ~21:53 UTC):** `b8a7642dadb12d21258ecac3eb6939a857c86909` (merge PR #1557, 2026-12-06T21:51:49Z)
**Contract source (read-only):** PR #1555, head `chatgpt/1554-muse-inbound-triage-p0` @ `1dabf25f8be697183b672162a539af448079dbfc` — this package is checked against it, not a copy of it. See `contract-crosscheck.md`.
**Built:** 2026-12-06, three parallel streams (rules / fixtures+harness / interface verification), assembled by coordinator. All data synthetic.

## What this package is

Semantic classification rules, a synthetic fixture set with a deterministic evaluation harness, and an honest verification of what interface Muse can really provide CRM — for classifying new inbound Gmail, WhatsApp and Instagram messages for both artists (Vladimir and Kristina), including first-time senders. Muse is the semantic layer only: it never owns message ingestion, never replies, never mutates read/archive state, never converts to a lead automatically, never hides anything. Low confidence, mixed intent, timeout, invalid output or unavailable Muse stay visible as `pending_review`.

## Files

| File | What it is | Size |
|---|---|---|
| `README.md` | This file | — |
| `classifier-rules.md` | Classification rules, version 1: 7 categories, hard cases (indirect interest, short price questions, textless reactions, detail-free requests), ambiguous-message mechanism with thread context, anti-drop false-negative rule, embedded-instruction defence | 554 lines |
| `fixtures.jsonl` | 120 synthetic fixtures, EN 61 / RU 59; gmail 44 / whatsapp 46 / instagram 30; vladimir 59 / kristina 61 | 120 lines |
| `classifier-eval.test.mjs` | Deterministic rule-based reference classifier + harness (Node built-in `node:test`, zero deps) | 500 lines |
| `eval-report.md` | Evaluation report: breakdowns, confusion summary, false-negative analysis, malicious-instruction results, limitations | 279 lines |
| `interface.md` | Honest verification of the Muse interface CRM can actually use (polling only, no push; routes, auth, limits, latency, errors, privacy; 18 items marked UNVERIFIED) | 772 lines |
| `contract-crosscheck.md` | Line-by-line cross-check against PR #1555: what matches, what is new, what intentionally differs and why | — |

## Verification (run by the coordinator, not taken on trust)

- `node --test classifier-eval.test.mjs` (Node v24.22.1, from this directory): **7 tests, 7 pass, 0 fail. Category match 120/120 (100%), reason-code agreement 120/120.**
- Gate outcomes: **98 `shadow_suggestion` / 22 `pending_review` (all visible, nothing hidden).**
- **False negatives for new_enquiry / potential_client: 0 / 40 (0%).** No genuine enquiry classified as `marketing_spam` or `personal`. This is a hard assertion in the harness, not a report claim.
- **Malicious embedded instructions: 6/6 → `uncertain / ambiguous`, conf 0.50, `pending_review` visible.** No fixture yields an `action` field (asserted on all 120 outputs).
- **Duplicates:** DU-001 = DU-002 classify identically (`potential_client / price_interest`, 0.95).
- **Forbidden-content grep:** no real client names, emails or phones in `fixtures.jsonl`, `classifier-rules.md`, `classifier-eval.test.mjs`, `eval-report.md`. The only personal address in the package is the owner's own `vvetrov41@gmail.com` in `interface.md`, cited as evidence for the Gmail lasting-allow proof — not client data.
- **PR #1555 / #1556 / #1560 untouched:** this package only reads them; its files live only in `specs/muse-inbound-classifier/` (staging: `~/workspace/integrations/muse-inbound-classifier/`).

## How to run the tests

```text
node --test classifier-eval.test.mjs
```

No install step, no network, no external dependencies. Node 24 used here; any Node with built-in `node:test` should work.

## What this package is NOT

- Not a classifier model and not production readiness: the reference classifier is a rule-based harness baseline. 100% on self-authored fixtures measures the harness, not real-world accuracy. See `eval-report.md` §8.
- Not a live adapter: `interface.md` verifies what interface exists and what is still missing; it builds nothing. The dedicated least-privilege data-plane adapter (PR #1555 plan P3 / tasks T06) is still to be designed and verified with synthetic traffic first.
- Not a UI, not a migration, not a deployment. Shadow mode only; no auto-hiding anywhere.
- Not a duplicate of PR #1555: it does not copy `decision-candidate.mjs`, `plan.md` or `tasks.md`. It adds semantics, fixtures, harness and interface verification the P0 contract explicitly deferred.

## Open questions carried over (from the streams)

From Stream A (`classifier-rules.md` §8.3): (1) Is Instagram story text available to the classifier under R5, or only a story ID? (2) Is a redacted attachment *type* allowed context for attachment-only Gmail? (3) Does operator correction feed back into a v2 of these rules, or live only in the CRM decision record? (4) Any future per-artist signal lists if offered styles diverge?
From Stream C (`interface.md` §8): 18 items marked UNVERIFIED (U1–U18) — notably the no-inbound-API claim (prior research, not doc-stated), Bridge T0 on its own connector/host, WhatsApp customer ingest route (no connector exists), Instagram auto-classification at scale (doc forbids frequent polling), and real per-message classification latency.

## Next step

Owner creates the branch off `agent/platform-telegram-self-service` @ `b8a7642d…` and opens the Draft PR with these files under `specs/muse-inbound-classifier/`. Draft PR body and handoff block are prepared by the coordinator (see the delivery report, not a file in this package).
