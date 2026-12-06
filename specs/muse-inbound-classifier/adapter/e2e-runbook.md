# E2E Runbook — Muse Inbound Message Classifier adapter candidate (phase 3)

**Purpose:** a live end-to-end run of the adapter candidate with a REAL Muse
worker (not the reference harness) classifying synthetic held-out-style
messages. The MAIN agent executes this runbook later, via a temporary local
hook. This file only *prepares* the run; it creates no hook, no cron, no
automation, and leaves no adapter process running.

**Transport path (assert this):** localhost HTTP only. The worker talks to
the adapter on `127.0.0.1:8787` and nothing else. **NO GitHub and NO Gmail
anywhere in the transport path** — no Issue, no comment, no email carries a
task, a payload, or a result. The result returns through the adapter's
`POST /v1/report`, and completion is confirmed through the adapter's
`POST /v1/receipt` (simulating CRM). If any step touches GitHub or Gmail,
stop and report it as a runbook violation.

**Data:** synthetic fixtures only (`adapter/fixtures.jsonl`). No real client
data, no real senders, no real message text anywhere in this run.

**Distinguish reference heuristics from real Muse inference (required):**
the classification step below (step 6) is performed by the LIVE Muse worker
reading the fetched envelope and applying `classifier-rules.md` v1 with its
own semantic judgement. The reference harness (`evaluateDecision` in the
vendor module) is used ONLY by the adapter as the routing gate AFTER the
worker reports — it never produces the classification. Do not present
harness agreement as Muse accuracy; record the worker's own category,
confidence, reason code, and routing outcome per task.

## 0. Prerequisites

- Node v24.22.1 (`node --version`).
- This staging tree: `~/workspace/integrations/muse-inbound-adapter/`.
- A terminal for the adapter process. Keep it in the foreground so it is
  stopped at the end (step 9).
- The live worker will need the TEST-ONLY keys below. They are synthetic
  test keys, clearly marked, and valid only for this local run. Never use
  them outside local synthetic testing.

```bash
export ADAPTER_KEY_VLADIMIR='TEST-ONLY-vladimir-adapter-key-0001'
export ADAPTER_KEY_KRISTINA='TEST-ONLY-kristina-adapter-key-0002'
export ADAPTER_CRM_KEY='TEST-ONLY-crm-receipt-key-0003'
export ADAPTER_ADMIN_KEY='TEST-ONLY-admin-key-0004'
```

## 1. Start the adapter (fixed port, synthetic fixtures only)

```bash
cd ~/workspace/integrations/muse-inbound-adapter
rm -f /tmp/adapter-e2e.db
node adapter/seed.mjs --db /tmp/adapter-e2e.db --fixtures adapter/fixtures.jsonl
# Expect: 8 lines {"accepted":true,...} on stdout, "[seed] accepted=8 dropped=0" on stderr.
node adapter/server.mjs --port 8787 --db /tmp/adapter-e2e.db
# Expect on stderr: "[adapter] listening on http://127.0.0.1:8787 (db: /tmp/adapter-e2e.db)"
```

Leave this process running in its terminal for the whole run.

## 2. Poll the public signal

```bash
curl -s http://127.0.0.1:8787/v1/pending
# Expect: {"v":1,"generation":8,"digest":"<12 hex>","has_pending":true}
# Note the generation value; a later poll with an unchanged generation is NOT a wake.
curl -s http://127.0.0.1:8787/v1/health
# Expect: counters.queued = 8, all other state counters 0. No IDs anywhere.
```

## 3. Discovery (authenticated, routing only)

```bash
curl -s -H "Authorization: Bearer $ADAPTER_KEY_VLADIMIR" http://127.0.0.1:8787/v1/next
# Expect: {"next":{"dedup_key":"cls:cls-20261206-0001:rev1:<64 hex>","artist":"vladimir","channel":"gmail","rev":1}}
# Assert: NO message text, NO message_ref/thread_ref/sender_ref in this response.
```

## 4. Claim FIRST on the routing data (phase-3 order)

The worker claims before it has seen any payload. Use a fresh UUID as `run_id`:

```bash
RUN_ID="$(node -e "console.log(require('node:crypto').randomUUID())")"
DEDUP_KEY="<dedup_key from step 3>"
curl -s -H "Authorization: Bearer $ADAPTER_KEY_VLADIMIR" -H 'Content-Type: application/json' \
  -d "{\"dedup_key\":\"$DEDUP_KEY\",\"run_id\":\"$RUN_ID\"}" \
  http://127.0.0.1:8787/v1/claim
# Expect: {"claimed":true,"lease_until":"<ISO, server now + 45 min>","fencing_token":1,"lease_seconds":2700}
# Record the fencing_token; every later call in this run carries it.
```

## 5. Claim-gated payload fetch + hash verification

```bash
TOKEN=1  # fencing_token from step 4
curl -s -H "Authorization: Bearer $ADAPTER_KEY_VLADIMIR" \
  "http://127.0.0.1:8787/v1/task?dedup_key=$DEDUP_KEY&run_id=$RUN_ID&fencing_token=$TOKEN"
# Expect: the full envelope (task block + minimised payload + payload_sha256).
# The LIVE WORKER now verifies, before classifying:
#   - recompute spec_sha256 over the ten canonical fields (§1.2) — must match;
#   - recompute payload_sha256 over the canonical minimised payload — must match;
#   - kind == "inbound-classify", artist/channel match scope.
# A mismatch -> abort, NO classification; error report hash_mismatch if a claim is held (§3.5).
# Negative check (do this once, on a second task): fetch WITHOUT a claim must fail 409.
```

## 6. REAL Muse semantic classification (live worker, not the harness)

The live Muse worker reads the fetched envelope and classifies it under
`classifier-rules.md` v1 (7 categories, 8 reason codes, strict 5-key result).
Record per task: the worker's category, confidence, mixed_intent, reason
code — and whether the worker's reading matches the fixture's expected
reading (fixtures are synthetic; the expected readings are in the table
below, for observation only — the worker must NOT be shown them in advance).

| task_id | fixture reading (expected, for observation only) |
|---|---|
| `cls-20261206-0001` | short price question, EN, first contact → `potential_client` / `price_interest`, ~0.82 → `pending_review` |
| `cls-20261206-0002` | RU booking request with design + price → `new_enquiry` / `tattoo_request`, ~0.93 → `shadow_suggestion` |
| `cls-20261206-0003` | known-client reschedule + new request, mixed → leading `new_enquiry`, `mixed_intent: true` → `pending_review` |
| `cls-20261206-0004` | bare compliment → `potential_client` / `tattoo_request`, ~0.60–0.75 → `pending_review` |
| `cls-20261206-0005` | known-client aftercare → `existing_client` / `client_context`, ~0.94 → `shadow_suggestion` |
| `cls-20261206-0006` | bulk follower-growth pitch → `marketing_spam` / `promotion`, ~0.95 → `shadow_suggestion` (still visible) |
| `cls-20261206-0007` | RU short price question, STALE context (`context_fresh: false`) → `pending_review` regardless of confidence |
| `cls-20261206-0008` | photographer collaboration → `business_operations` / `business_context`, ~0.90 → `shadow_suggestion` |

Ack at least once while working (phase `working` renews the 45-min lease):

```bash
curl -s -H "Authorization: Bearer $ADAPTER_KEY_VLADIMIR" -H 'Content-Type: application/json' \
  -d "{\"dedup_key\":\"$DEDUP_KEY\",\"run_id\":\"$RUN_ID\",\"fencing_token\":$TOKEN,\"phase\":\"working\"}" \
  http://127.0.0.1:8787/v1/ack
# Expect: {"acked":true,"lease_until":"<new ISO>","fencing_token":1,"phase":"working"}
```

## 7. Report (bound to payload digest + fencing token)

```bash
PAYLOAD_SHA="<payload_sha256 from the step-5 fetch>"
curl -s -H "Authorization: Bearer $ADAPTER_KEY_VLADIMIR" -H 'Content-Type: application/json' \
  -d "{\"dedup_key\":\"$DEDUP_KEY\",\"run_id\":\"$RUN_ID\",\"fencing_token\":$TOKEN,\"payload_sha256\":\"$PAYLOAD_SHA\",\"result\":{\"category\":\"<worker category>\",\"confidence\":<worker confidence>,\"mixed_intent\":<true|false>,\"reason_code\":\"<worker code>\",\"version\":1}}" \
  http://127.0.0.1:8787/v1/report
# Expect: {"reported":true,"routing":"shadow_suggestion"|"pending_review"[,"reason":"<gate reason>"]}
# The routing is the ADAPTER's gate (real evaluateDecision), not the worker's choice.
# Repeat the identical report: expect {"reported":true,"duplicate":true,...} — no second classification.
```

## 8. Receipt (simulating CRM) → done

```bash
curl -s -H "Authorization: Bearer $ADAPTER_CRM_KEY" -H 'Content-Type: application/json' \
  -d "{\"dedup_key\":\"$DEDUP_KEY\",\"received_by\":\"crm\",\"received_at\":\"$(date -u +%Y-%m-%dT%H:%M:%S.000Z)\"}" \
  http://127.0.0.1:8787/v1/receipt
# Expect: {"received":true,"done":true}
curl -s http://127.0.0.1:8787/v1/health
# Expect: counters.done = 1 (and pending_review/reported as routed for the others).
```

Repeat steps 3–8 for the remaining fixtures (Kristina tasks use
`$ADAPTER_KEY_KRISTINA`; the claim/fetch/report calls are identical apart
from the key). Work one task per wake; batch claiming is forbidden.

## Negative paths (run at least once each)

1. **Ambiguous message → pending_review.** Task `cls-20261206-0003`
   (mixed intent): report with `mixed_intent: true` and verify the adapter
   routes to `pending_review` with reason `uncertain`, `visible: true` in
   CRM terms (the task stays listed until receipted — it is NOT hidden).
2. **Stale report → 409.** After a task is reported, re-report with a
   DIFFERENT result body: expect `409 {"error":"report-conflict"}` and the
   original result stands.
3. **Cross-artist fetch → 409 artist-mismatch.** Claim a Kristina task with
   the Kristina key, then fetch it with the Vladimir key: expect
   `409 {"error":"artist-mismatch"}` and no payload in the response.
4. **Fetch without claim → 409.** `GET /v1/task` for a queued task with no
   live claim: expect `409` (no payload).
5. **Stale digest → 409.** Report with a wrong `payload_sha256` (e.g. all
   zeroes): expect `409 {"error":"payload-digest-mismatch"}`.

## 9. Stop and clean up

```bash
# In the adapter terminal: Ctrl-C the server process.
# Verify nothing is left running:
ps aux | grep '[s]erver.mjs' || echo "no adapter process running"
# The e2e DB file /tmp/adapter-e2e.db is ephemeral scratch; delete it:
rm -f /tmp/adapter-e2e.db*
```

Record in the run report: per-task worker classification vs expected
reading, routing outcomes, every negative-path result, and the final
health counters. Record the exact commands used and any deviation from
this runbook.
