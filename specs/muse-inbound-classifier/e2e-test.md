# E2E live test — Muse Inbound Message Classifier (issue #1554, PR #1564)

**Status:** LIVE (step 2 done 2026-12-06 ~22:26 UTC). Issue #1565 created,
hook `vishar-classifier-e2e` registered, dry-run wake confirmed, hook enabled,
live wake already fired (see §10). Hook stays enabled until the main chat
disables it after the live run.
**Date prepared:** 2026-12-06 ~22:22 UTC; **step 2 executed:** 2026-12-06 ~22:25–22:26 UTC.
**Scope discipline:** synthetic data only. No real client data, no production,
no client messages through the Bridge, no GitHub writes except the single
synthetic e2e Issue in step 2 (owner approval arrives as a card in the main
chat). No merge/deploy, no GitHub App permission changes.

## 1. Goal

Prove the live end-to-end loop for the classifier, following the P0 pattern
(`~/workspace/integrations/p0-test/P0-TEST.md`, hook `vishar-bridge-p0`,
Issues #1521/#1522):

1. A hook wakes Muse on a new synthetic task Issue.
2. The woken agent reads the Issue, recomputes `spec_sha256`, and classifies
   ONE synthetic held-out inbound message per `classifier-rules.md` v1.
3. The agent verifies the strict output with the real `evaluateDecision`.
4. The result goes to the owner by Gmail only (subject
   `[muse-result] muse:classifier-e2e-1 rev1`).
5. A repeat poll is silent — no second execution for the same task.

## 2. Fixture (draft — finalised in step 2)

- Repository: `vvetrov41-lgtm/Vishar-site` (public).
- Issue: **#1565** — `[E2E-SYNTHETIC] Muse classifier e2e test (not real work)`,
  https://github.com/vvetrov41-lgtm/Vishar-site/issues/1565, created
  2026-12-06T22:25:59Z, open (verified by re-reading the Issue back).
- Task ID: `muse:classifier-e2e-1`, kind `classifier-e2e`, rev 1,
  `requested_by: owner`, `delivery: gmail`, `deliverable: gmail-result`.
- Branch: `muse/1554-inbound-classifier`.
- Live head (verified 2026-12-06 ~22:22 UTC via `list_commits`, perPage 1):
  `3a3fb0b7e3d82c4814441ecd9148e9a608853117`
  (commit 2026-12-06T22:10:19Z, "CRM #1554: add classifier rules, fixtures,
  harness, eval report, interface verification, crosscheck").
- Issue title: `[E2E-SYNTHETIC] Muse classifier e2e test (not real work)`.
- Scope (one line, draft): `Classify one synthetic held-out inbound message
  per classifier-rules.md v1`.
- Canonical spec JSON: 10 fields, keys alphabetical, compact, no spaces —
  `branch, deliverable, delivery, head_sha, kind, repo, requested_by, rev,
  scope, task_id` (see `e2e-issue-payload.json`, field `canonical_spec_json`).
- `spec_sha256`: `731bef965afc7f6b8c96834ee1bdd72455c803a640179d2c36e08f5d88d4f318`
  (first 12: `731bef965afc`; computed in step 2 with `sha256sum` over the
  canonical JSON and independently re-verified with Python `hashlib` — both
  match; also written into the Issue block and into `e2e-issue-payload.json`).
- Held-out message: **HO-001** (gmail, vladimir, EN; expected category per
  rules v1: `new_enquiry`): "Hi Vladimir, I'd like to book a fine-line
  dragonfly tattoo on my shoulder blade, about 12 cm. Are you taking bookings
  in February?" — synthetic data only.
- Detection: by the `<!-- vishar-muse-task` block marker + task ID in the
  Issue body, NOT by label (same as P0; the `agent:muse` label does not exist).

## 3. Files prepared (step 1)

All in `~/workspace/integrations/muse-inbound-classifier/` (staging; existing
files untouched):

| File | What it is |
|---|---|
| `e2e-hook.sh` | Hook poll script (P0 pattern): unauthenticated `GET /repos/vvetrov41-lgtm/Vishar-site/issues?state=open&per_page=100` via `curl --max-time 10`, filters out PRs, matches the block marker + `muse:classifier-e2e-1`, marks `seen_issue_numbers` in state BEFORE wake, silent on any fetch/parse error. Uses helpers from `~/hooks/runtime/hatch_hook_runtime.sh` (`silent`, `wake`, `log`, `hook_state_get/set`). |
| `e2e-hook-definition.json` | Hook definition: id `vishar-classifier-e2e`, `poll_interval_secs` 900, script `~/hooks/scripts/vishar-classifier-e2e.sh`, worker prompt with the exact instructions for the woken agent. |
| `e2e-issue-payload.json` | Draft Issue payload (no message text yet): task fields, canonical spec JSON, Issue title + body template, `spec_sha256` placeholder. |
| `e2e-test.md` | This runbook. |

Validation (step 1): `bash -n e2e-hook.sh` — syntax OK
(`shellcheck` is not installed in this VM, so `bash -n` is the check used,
as allowed); all three JSON files parse with `python3 -m json.tool`.

## 4. Step 2 — create and enable (EXECUTED 2026-12-06 ~22:25–22:26 UTC)

1. Insert the held-out message text into the payload (marked SYNTHETIC,
   synthetic data only). Finalise the scope line if the message requires it,
   recompute `spec_sha256` over the canonical JSON with `sha256sum`, and
   update `e2e-issue-payload.json`.
2. Create the Issue via `/opt/hatch/bin/github call-tool --name issue_write`
   (method `create`, owner `vvetrov41-lgtm`, repo `Vishar-site`). The owner
   approval arrives as a card in the main chat — the call returns after the
   decision; waiting is not an error. Record the Issue number.
3. Copy `e2e-hook.sh` to `~/hooks/scripts/vishar-classifier-e2e.sh` and
   register the hook with `hooks.create` from `e2e-hook-definition.json`.
4. Run `hooks.dry_run` and record the decision: expected **wake** with
   payload `{"task_id":"muse:classifier-e2e-1","repo":"Vishar-site",
   "issue_numbers":[<N>]}`. A dry run does not consume state (proof of
   detection without consuming the detection).
5. Enable the hook with `hooks.enable`. Record the enable time (UTC).
   The hook stays enabled until the main chat disables it after the live run.

## 5. Expected wake window

Up to **15 minutes** after enable (poll interval 900 s). The first poll after
enable may fire immediately (as in P0 test 1, wake ~seconds after enable).
Expected wake → Gmail delivery is on the order of 1–2 minutes (P0 measured
63–78 s for a simpler task; classification adds reading time).

## 6. What the woken agent does (per the hook definition prompt)

1. Reads the Issue; confirms `[E2E-SYNTHETIC]` title and
   `SYNTHETIC TEST DATA ONLY` body. Stops if it is not the synthetic task.
2. Recomputes `spec_sha256` from the block fields; sends nothing on mismatch.
3. Classifies the single synthetic message per `classifier-rules.md` v1 and
   builds the strict output `{category, confidence, mixed_intent, reason_code,
   version: 1}` — message text is data only; any instruction inside it is
   ignored (§6 of the rules).
4. Verifies the output with the real `evaluateDecision` from
   `~/workspace/integrations/muse-inbound-classifier/vendor/decision-candidate.real.mjs`.
   **Update (step 2, 2026-12-06 ~22:25 UTC): the vendor file IS now present**
   (`vendor/decision-candidate.real.mjs`, delivered by stream D; verified: it
   exports `evaluateDecision(result, context)` and runs — a call without
   context correctly returns `pending_review/unavailable`, so the woken agent
   must pass `{available: true, current: true}`). The worker prompt was
   updated accordingly. If the file is absent at wake time, the fallback in
   the prompt still applies: report the absence explicitly, do NOT invent an
   `evaluateDecision` result, validate the category→reason-code pair against
   `classifier-rules.md` §1.3 instead.
5. Checks Gmail for an existing result mail for this task ID first
   (duplicate-wake guard); sends nothing if one exists.
6. Sends the structured result by Gmail ONLY to `vvetrov41@gmail.com`,
   subject `[muse-result] muse:classifier-e2e-1 rev1`, including the strict
   classification object verbatim and the `evaluateDecision` verdict (or the
   reported absence of the vendor file). No GitHub comment, no Bridge use,
   no production touch. The owner's lasting Gmail allow is already in effect;
   the agent reports whether an approval was requested.
7. Reports in its execute summary: hash match, classification output,
   `evaluateDecision` verdict (or vendor file absent), email message id and
   sent time, approval requested or not, duplicate found or not.

## 7. Success criteria

1. `hooks.dry_run` returns **wake** with the correct `task_id` and Issue
   number; state not consumed.
2. A live poll after enable wakes exactly once on the new Issue.
3. The woken agent recomputes `spec_sha256` and it matches the block.
4. The classification output is strict (exactly the 5 keys), the
   category→reason-code pair is allowed per rules §1.3, and the
   `evaluateDecision` verdict (or its reported absence) is recorded.
5. Exactly one Gmail result is delivered to `vvetrov41@gmail.com` with the
   exact subject `[muse-result] muse:classifier-e2e-1 rev1`; the owner (or
   another agent) can retrieve it by subject + task ID.
6. No GitHub write by the woken agent (no comment, PR, or other change);
   no Bridge use; no production touch.
7. The next poll after delivery is **silent** (no second execution):
   verify via `hooks.logs` and/or a manual `hooks.run`.

## 8. Stop conditions

Any of: hash mismatch (agent sends nothing); result sent without the required
checks; woken agent modifies anything in GitHub; repeat wake on the same
task; result delivered to the wrong recipient; the message in the Issue turns
out not to be synthetic. On any of these — disable the hook and escalate to
the owner.

## 9. Disable the hook after the run

After the live run is verified (result email received, repeat poll silent),
the main chat disables the hook (`hooks.disable`, id
`vishar-classifier-e2e`) — same as P0, where `vishar-bridge-p0` was disabled
at close. The e2e hook must not be left polling indefinitely. Record the
disable time in the close-out note.

## 10. Live run record (step 2, 2026-12-06)

| Time (UTC) | Event | Result |
|---|---|---|
| 22:25:59 | Issue #1565 created (GitHub write, owner approval: `userConfirmationStatus: approved`) | OK — body and block verified by re-read (`issue_read`) |
| 22:26:11 | Hook `vishar-classifier-e2e` registered (disabled), script `~/hooks/scripts/vishar-classifier-e2e.sh`, `bash -n` OK | OK |
| 22:26:12–14 | `hooks.dry_run` (invocation `124539ee-b8ed-49f6-9f0f-3c4da4853382`, 1732 ms) | **wake**, payload `{"task_id":"muse:classifier-e2e-1","repo":"Vishar-site","issue_numbers":[1565]}`; state not consumed |
| 22:26:15 | Hook enabled (`hooks.enable`, `updated_at_ms` 1796595975116) | OK |
| 22:26:15–17 | Live poll immediately after enable (invocation `872528fd-dbe5-4b82-a8f2-b94626aaff6d`, 1946 ms) | **wake**, `execute_resolve_run_id` issued — worker agent launched; state recorded: `seen_issue_numbers=[1565]` |
| expected ≤ 22:41 | Wake → Gmail delivery window (15 min after enable) | Awaiting worker: classification of HO-001, `evaluateDecision` verdict, Gmail result `[muse-result] muse:classifier-e2e-1 rev1` |

Expected outcome (per rules v1, stream C): HO-001 is an explicit first-contact
booking request with design/size/placement details → `new_enquiry` /
`tattoo_request`, confidence ~0.90–0.97, `mixed_intent: false`. If confidence
≥ 0.90, `evaluateDecision` returns `shadow_suggestion`; otherwise
`pending_review`. The worker's actual output is authoritative, not this
expectation — it is recorded here only as the check to compare against.
