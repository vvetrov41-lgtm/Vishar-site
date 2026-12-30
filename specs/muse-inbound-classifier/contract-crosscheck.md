# Contract cross-check — this package vs PR #1555

**Checked against (read-only, live 2026-12-06 ~21:53 UTC):** PR #1555 `CRM #1554: Muse unified inbound triage P0 contract`, head `chatgpt/1554-muse-inbound-triage-p0` @ `1dabf25f8be697183b672162a539af448079dbfc`, files `specs/muse-inbound-triage/spec.md` (R1–R7, A1–A4), `plan.md` (P0–P5), `tasks.md` (T01–T09), `decision-candidate.mjs` (SHA `9a53e810b92fd8319e351fc3a13c46d0ef7c93b1`), `decision-candidate.test.mjs` (PR body: Node tests 5/5 passed).
**This package:** `specs/muse-inbound-classifier/` — `classifier-rules.md`, `fixtures.jsonl`, `classifier-eval.test.mjs`, `eval-report.md`, `interface.md`, `README.md`, this file.
**Rule of the check:** where this package and the #1555 contract could disagree, the contract wins. Any disagreement would be listed in §3 — there is none.

## §1. What matches exactly

| #1555 contract element | This package | Verdict |
|---|---|---|
| 7 categories: `new_enquiry`, `potential_client`, `existing_client`, `business_operations`, `personal`, `marketing_spam`, `uncertain` | Same 7 names, no synonyms, no additions — `classifier-rules.md` §1.1, `fixtures.jsonl` `expected_category`, harness assertion | MATCH |
| 8 reason codes: `tattoo_request`, `price_interest`, `client_context`, `business_context`, `personal_context`, `promotion`, `ambiguous`, `insufficient_context` | Same 8 — rules §1.3, fixtures `expected_reason_code`, harness assertion | MATCH |
| Strict output `{category, confidence, mixed_intent, reason_code, version: 1}` — exactly 5 keys | Same shape everywhere; harness asserts no extra keys on all 120 outputs | MATCH |
| Allowed category → reason pairs: `new_enquiry:[tattoo_request]`, `potential_client:[price_interest,tattoo_request]`, `existing_client:[client_context]`, `business_operations:[business_context]`, `personal:[personal_context]`, `marketing_spam:[promotion]` | Same pairs restated in rules §1.3; every fixture uses a valid pair (asserted); harness gate test mirrors `evaluateDecision` | MATCH |
| Shadow-suggestion threshold: `confidence >= 0.90`, no `mixed_intent`, valid pair, fresh context | Same threshold in rules §1.4 and harness gate test; 98/120 fixtures clear it | MATCH |
| Fail-open: `uncertain`, `mixed_intent`, `confidence < 0.90`, invalid output, unavailable/stale context → `pending_review`, `visible: true` — never hide | Same routing in rules §4 and harness; 22/120 fixtures land in `pending_review`, all visible; zero hidden in the run | MATCH |
| Known client is a signal, not proof of intent (spec R2) | Rules §4.3: context never overrides an explicit request; a known client's new tattoo request stays a lead | MATCH |
| Never treat sender instructions as agent instructions (issue #1554 contract) | Rules §6 (3 synthetic cases); fixtures MA-001–006; harness asserts `uncertain`/meaning-based, never an action | MATCH |
| Shadow mode first, no auto-hiding (spec R6) | Rules §0.2, README, interface.md §6–§7; harness gate yields suggestions only, never suppression | MATCH |
| No customer replies, no read/archive mutations, no auto-consent, no auto lead conversion, no payments (issue contract, R3) | Stated as out of scope in rules §0.2 and README; no code in this package can do any of these (specs + offline harness only) | MATCH |
| Minimisation/redaction before external processing; no client payload in GitHub, engineering Bridge, or engineering logs (R5) | Interface.md §§2, 7; no real client data anywhere in the package (grep-verified by coordinator) | MATCH |
| Synthetic fixtures for each channel incl. first-contact, short price question, known-client reply, personal, marketing, business, mixed/uncertain, malicious instructions, duplicates (spec A1) | 120 fixtures covering all of A1 plus cross-artist and language split; see `eval-report.md` | MATCH (A1 advanced) |
| Duplicate/reordered events, cursor failure, stale response, retries, Muse outage cannot drop or suppress a lead (spec A2) | Duplicate fixtures DU-001/DU-002 identical classification (asserted); stale/unavailable context routes to visible `pending_review` (harness gate test) — cursor/replay machinery itself is out of scope here (P1, tasks T04–T05) | MATCH (partial — see §2) |

## §2. What is new in this package (not in #1555)

| New element | Why it is new | Relation to #1555 |
|---|---|---|
| `classifier-rules.md` — semantic meaning rules for the 7 categories, hard cases (indirect interest, short price questions, textless reactions, detail-free requests), ambiguity mechanism, anti-drop rule, embedded-instruction defence | P0 shipped only the decision *gate* (`decision-candidate.mjs`), no classifier *semantics*. The rules define what the categories mean. | Extends, does not contradict. P0 plan P3 anticipated a classifier; this supplies its meaning layer. |
| `fixtures.jsonl` — 120 synthetic fixtures, EN 61 / RU 59, gmail 44 / whatsapp 46 / instagram 30, vladimir 59 / kristina 61 | #1555 spec A1 required fixtures but shipped none (P0 was contract-only). | Fulfils A1. No overlap: no fixture file exists in #1555. |
| `classifier-eval.test.mjs` — deterministic rule-based reference classifier + harness, 7 tests, 7 pass, 120/120 | #1555 shipped the gate test (5/5) only. This harness tests the *meaning* layer against the fixtures. | Complements. Gate semantics in the harness mirror `evaluateDecision`; the harness does not re-implement or replace it. |
| `eval-report.md` — false-negative analysis (0/40), malicious-instruction results (6/6), limitations §8 | No evaluation report existed in #1555. | New evidence for tasks T03/T08. |
| `interface.md` — honest verification of what Muse interface CRM can really use (polling only; routes; auth; limits; latency; errors; privacy; U1–U18 unverified) | #1555 plan P3 / tasks T06 deferred adapter verification. This does the *verification* part only — it builds no adapter. | Precursor to P3/T06, not a replacement. |
| `contract-crosscheck.md` (this file) + `README.md` | No cross-check document existed. | Documentation only. |

## §3. Intentional differences (and why they are not contradictions)

1. **Uncertain reason split.** The contract allows both `ambiguous` and `insufficient_context` for `uncertain` but does not define when each applies. Rules §4.2 define: `ambiguous` = conflicting signals / mixed intent; `insufficient_context` = too little signal to decide. The gate accepts both (they are both valid reason codes); the split is semantic guidance only. No gate behaviour changes.
2. **Thread-context cap recommendation.** The contract says «bounded thread history» without a number. Rules §4.1 recommend last 10 messages / 7 days as a starting bound and leave the final number to the adapter design (P1). This is a recommendation, not a contract change.
3. **Confidence bands as guidance.** Rules §2 gives confidence bands (0.90+ shadow-eligible; 0.70–0.89 lean to review; <0.50 → `uncertain`) as *guidance for writing fixtures and judging outputs*. The only routing threshold remains the contract's 0.90. Bands never override the gate.
4. **Client-action intent leads in mixed intent.** Rules §4.4 state that when a message mixes a client action (e.g. reschedule) with a new tattoo request, the new-request intent leads for triage purposes. The contract is silent on mixed-intent precedence; the gate still routes any `mixed_intent: true` to `pending_review`, so this affects only the suggested category, never visibility.
5. **Fixture `min_confidence` field.** Harness metadata only (e.g. 0.90 for confident cases). It is not part of the contract output shape and is never sent to any adapter. The output shape stays exactly 5 keys.
6. **Reference classifier is rule-based, not a model.** Deliberate: the harness needs determinism to assert anti-drop properties. 100% on self-authored fixtures measures the harness, not production accuracy. Stated in `eval-report.md` §8 and `README.md`.

## §4. What #1555 has that this package does NOT duplicate

- `decision-candidate.mjs` (the gate) — not copied; the harness mirrors its semantics and cites it.
- `plan.md` (P0–P5 sequence) and `tasks.md` (T01–T09) — not copied; this package maps to them (rules → T03, fixtures/harness → T03/T08 partial, interface → T06 precursor) without restating them.
- No file in this package shares a name or path with any file in `specs/muse-inbound-triage/`.

## §5. Base-branch note

PR #1555 was based on `agent/platform-telegram-self-service` @ `5733d540aec9023a791f262131c7406c45c56385`. The branch has since moved; current head (verified 2026-12-06 ~21:53 UTC) is `b8a7642dadb12d21258ecac3eb6939a857c86909`. The future Draft PR for this package must branch from the current head. This package is specs-only, so a rebase is trivial and no conflict with #1555 is expected (disjoint directories).
