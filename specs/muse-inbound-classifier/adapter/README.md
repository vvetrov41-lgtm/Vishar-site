# Muse Inbound Message Classifier — Data-Plane Adapter Candidate (phase 3, Stream B)

**Status:** candidate implementation, staging only. Real HTTP service + SQLite
store, synthetic data only. **Nothing is deployed, no connector is
registered, no host exists, no hook/cron was created, no GitHub write was
made.** The parallel classifier stream's files at this staging root
(`classifier-eval.test.mjs`, `fixtures.jsonl`, `eval-report.md`,
`decision-compat.test.mjs`, `compat-report.md`, `heldout*.jsonl/md`) were
not touched.

**Contract:** `adapter-contract.md` at this staging root is the FULL phase-2
contract as amended for phase 3 (amendments marked "Amendment — phase 3" at
each changed section, with a summary list at the top of the file). This
README is the candidate's build record; the contract file is the normative
text.

## 1. What was built

| File | What it is |
|---|---|
| `adapter/server.mjs` | The adapter: Node `http`, no external dependencies. Exactly 10 endpoints (see §2). Per-artist Bearer auth, claim/lease/fencing, claim-gated fetch, gate, receipts, revoke, health counters. |
| `adapter/intake.mjs` | Intake validation (§1.3), redaction (§9.1), canonical forms + `spec_sha256` / `payload_sha256`, opaque-ID mapping, envelope-cap enforcement. The single validation code path used by the seed CLI and the tests. |
| `adapter/db.mjs` | SQLite schema (`node:sqlite`, `DatabaseSync`), lazy lease expiry, re-signal sweep (§5.5), health counters (§7.4), TEST-ONLY lease/age helpers (never HTTP endpoints). |
| `adapter/gate.mjs` | Routing gate: imports the REAL `evaluateDecision` from `vendor/decision-candidate.real.mjs` — the pinned P0 gate, not a re-implementation. |
| `adapter/seed.mjs` | Local seed CLI: the candidate's ONLY intake path (see §2). Loads JSONL fixtures through the same validation code path and prints `{"accepted":…}` / `{"dropped":"<reason>"}` per line. |
| `adapter/fixtures.jsonl` | 8 synthetic fixtures: EN + RU; new enquiry, ambiguous/mixed, compliment, known-client existing-booking, spam, stale-context price question, business collaboration. |
| `adapter/adapter.test.mjs` | `node --test` suite: 34 tests, all passing (see §7). |
| `adapter/e2e-runbook.md` | Live E2E runbook for the main agent (real Muse worker, temporary local hook). Localhost HTTP only; NO GitHub, NO Gmail in the path. |
| `vendor/decision-candidate.real.mjs` | Byte-identical copy of the real vendor module (PR #1555 head blob `9a53e810b92fd8319e351fc3a13c46d0ef7c93b1`; SHA-256 of the copy matches the source file). |
| `adapter-contract.md` | Full phase-2 contract as amended for phase 3 (staging root). |

## 2. Design decisions

### Discovery endpoint: `GET /v1/next` (F6)
Codex finding F6: after a wake, the worker could not obtain the `dedup_key`
the claim endpoint requires, because the public signal carries no IDs and no
task-list endpoint existed. The amendment adds ONE authenticated endpoint,
`GET /v1/next`, which returns ONLY routing for the oldest queued task in the
caller's artist scope — `{dedup_key, artist, channel, rev}` — and NEVER
payload text or refs. The public `/v1/pending` signal stays identifier-free
(`{v, generation, digest, has_pending}` only). Appendix B's "no additional
endpoints" prohibition is lifted for this ONE endpoint, with the reasoning
recorded in the contract: discovery must exist (otherwise the worker cannot
claim at all), routing-only is the minimum that makes claiming possible, and
the public signal must stay identifier-free because it is polled
unauthenticated.

### Claim order: claim FIRST, verify hash AFTER (amended §2.6)
The worker claims on the routing data from `/v1/next` (the claim is keyed
by `dedup_key`, which already binds the exact full `spec_sha256`), then
fetches the payload through the claim-gated `/v1/task`, then verifies
`spec_sha256` AND `payload_sha256` BEFORE classifying, then acks, classifies,
and reports. A hash mismatch after claim aborts the run and is reported as
an error report `hash_mismatch` if a claim is held (§3.5). This order makes
"no payload before live claim" absolute — the worker never sees message
content without holding a live lease — while keeping the hash check. The
old §2.6 order ("verify the envelope before claiming") is amended, with the
reasoning recorded in the contract.

### Intake via local seed CLI, NO `POST /v1/intake` HTTP endpoint
The CRM→adapter intake transport remains a build decision per contract
U-A6. The candidate's stand-in is the local seed CLI (`node adapter/seed.mjs
--db <file> --fixtures <file.jsonl>`), which loads fixtures through the SAME
intake-validation code path (§1.3) and prints the intake result — including
rejection receipts `{"dropped": "<reason>"}` — to stdout. No HTTP intake
endpoint exists in the candidate (verified by test: `POST /v1/intake` →
404). This keeps intake out of the network attack surface until the
transport is decided.

### Envelope cap: 20 KiB — measured correction of the proposed 16 KiB (req. 5)
The task proposed 16 KiB. Measured worst legitimate envelopes (all fields
at their caps simultaneously, canonical JSON, UTF-8):

| Envelope | Bytes |
|---|---|
| EN text + EN subject + EN thread (4000 + 500 + 10×300 chars) | 9,615 |
| EN text/subject + RU thread | 12,615 |
| RU, no subject (4000 + 10×300 Cyrillic chars) | 16,102 |
| **RU, all fields at cap (4000 + 500 + 10×300 Cyrillic chars)** | **17,115** |
| 3-byte-script saturated (all €, pathological) | 24,615 |

16 KiB (16,384) **rejects** the worst legitimate RU envelope (17,115) — so
the proposal fails its own criterion. The cap is therefore set to **20 KiB
(20,480 bytes)**: ~3.4 KiB (~20%) headroom over the measured worst
legitimate case, while still bounding storage and abuse (a 100 KiB message
is truncated to the per-field caps first, and anything still over the cap
is rejected with `oversize-payload`, never stored). A 3-byte-saturated
envelope can still trip the cap; that rejection is fail-open (the CRM
keeps the message visible as `pending_review` — see req. 6), not a silent
drop. Per-field caps that make the arithmetic work: text 4,000 chars,
thread entry 300 chars (phase-3 amendment — the contract's "same cap rules"
per entry would otherwise allow 10×4,000 chars and make any total cap
unreachable), subject 500 chars (phase-3 amendment — previously uncapped).

### Payload canonical form + `payload_sha256` (req. 3)
`payload_sha256` is SHA-256 over the canonical minimised payload: keys
sorted alphabetically at every depth, compact JSON, UTF-8 — over exactly
the payload fields the worker receives (`artist`, `attachment_meta`,
`channel`, `context_fresh`, `known_client`, `language`, `message_ref`,
`queued_at`, `sender_ref`, `subject` if present, `text`, `text_truncated`,
`thread_context`, `thread_ref`), AFTER redaction and truncation. It is
computed at intake, stored, re-verified server-side at fetch, re-verified
by the worker after fetch, and MUST be carried on every report; a report
whose digest does not match the stored payload is rejected `409
payload-digest-mismatch` (stale-revision protection). `spec_sha256` is
unchanged (ten canonical task-block fields, §1.2).

### Gate import: the REAL vendor module, not a re-implementation (req. 7)
`adapter/gate.mjs` imports `evaluateDecision` from
`../vendor/decision-candidate.real.mjs` (relative import; the vendor file
is committed in the same PR tree at
`specs/muse-inbound-classifier/vendor/`). The adapter's gate IS the pinned
P0 gate. A differential test in the suite checks `applyGate` against the
vendor module directly on five samples (shadow, inconsistent pair,
uncertain, spam, stale context). The reference classifier is a TEST ORACLE,
not Muse — harness agreement is never presented as Muse accuracy.

### Lease-expiry test method (req. 8)
The suite NEVER waits 45 minutes. Lease expiry is tested by direct DB
lease manipulation behind clearly-marked TEST-ONLY helpers exported from
`db.mjs` (`__testExpireLease`, `__testAgeTask`) and exposed on the adapter
object for tests. They are plain module functions, NEVER HTTP endpoints
(verified: no route serves them). Re-signal timing is tested the same way
(age the task's `created_at`, run `resignalSweep()` directly).

### Per-artist keys (req. 1)
Separate Bearer keys per artist via env vars (`ADAPTER_KEY_VLADIMIR`,
`ADAPTER_KEY_KRISTINA`; plus `ADAPTER_CRM_KEY`, `ADAPTER_ADMIN_KEY`).
Every authenticated call is artist-scoped: the key's artist must match the
task's artist on fetch/claim/ack/report, else `409 artist-mismatch`
(counted, no payload returned). If an env var is absent the candidate
falls back to a clearly-marked TEST-ONLY synthetic key and warns on stderr;
those fallbacks are not secrets and must never leave local synthetic
testing.

### Storage: SQLite with atomic transactions
`node:sqlite` (`DatabaseSync`) with WAL mode. Every multi-row state
transition runs in a single `BEGIN IMMEDIATE` / `COMMIT` transaction
(claim, report+receipt completion, receipt, revoke, intake insert,
re-signal sweep). No file-backed JSON store was needed; no weaker store
was silently picked.

### Known gap vs contract §6.4 (report recovery by a fresh worker)
The contract's fresh-worker recovery read (a new worker finding an
already-reported result and re-reporting it with `recovered: true`)
cannot work under claim-gating: `/v1/task` requires a live claim, and a
`reported` task cannot be claimed. The candidate therefore implements
only the lost-response recovery path that claim-gating permits: a repeat
report with the same `run_id` + fencing token returns `duplicate: true`
(and `recovered: true` with an identical body is accepted as a duplicate).
A dedicated recovery-read endpoint was NOT added — it would need its own
auth/scope design. Recorded here as an open gap, not silently dropped.

### Rate limits
The contract's PROPOSED limits (60/min public, 30/min authed) are
implemented as a simple in-memory per-IP bucket, default 60/min, raised
via `ADAPTER_RATE_LIMIT_PER_MIN` (the test suite uses 100000). A 429 is a
hard stop per contract §6.2. The limits are not load-tested; treat the
numbers as PROPOSED until measured.

## 3. Requirements traceability (owner requirements 1–8)

| # | Requirement | Code | Test(s) |
|---|---|---|---|
| 1 | Authenticated per-artist scope; cross-artist impossible both directions | `adapter/server.mjs` — `resolveKeys`, `requireWorker` (artist check + `artist-mismatch` counter); `adapter/intake.mjs` — `parseScope` | `GET /v1/next: routing only, artist-scoped`; `claim: cross-artist rejected BOTH directions`; `fetch: cross-artist rejected BOTH directions`; `report: stale token, no claim, cross-artist, malformed body` |
| 2 | No payload before live claim | `adapter/server.mjs` — `GET /v1/task` requires live claim (`run_id` + fencing token + unexpired lease); `GET /v1/pending` metadata-free; `GET /v1/next` routing-only | `fetch: no claim / wrong token / expired lease / revoked all fail; live claim succeeds`; `full flow` (opacity sweep) |
| 3 | Report bound to payload revision/digest + fencing token | `adapter/intake.mjs` — `computePayloadSha256`, canonical payload form; `adapter/server.mjs` — report requires `payload_sha256` match | `intake: valid input accepted` (digest recompute); `report: payload digest binding`; `fetch: …` (worker recomputes both digests) |
| 4 | Opaque adapter-local IDs | `adapter/intake.mjs` — always-fresh `mref-/tref-/sref-` refs, `provider_map` table adapter-side only | `intake: valid input accepted` (opaque refs); `full flow` + `GET /v1/next` + `GET /v1/pending` + `GET /v1/health` (response scan for `TEST-PROVIDER` IDs) |
| 5 | Bounded total envelope (20 KiB, measured — see §2) | `adapter/intake.mjs` — `ENVELOPE_CAP_BYTES = 20480`, `envelopeByteSize`, per-field caps (text 4000, thread entry 300, subject 500) | `intake: envelope cap 20 KiB boundary` (just under / exactly at / just over); `intake: text truncated…` |
| 6 | Rejected admission stays visible in CRM | `adapter/intake.mjs` — every rejection returns reason code only, creates no task row, no wake; `adapter/seed.mjs` — prints `{"dropped":…}` | `intake: rejection codes` (no-spec, invalid-kind, invalid-scope, hash-mismatch, ambiguous-spec, secret-in-payload, stale-rev, duplicate); `intake: envelope cap…` (oversize-payload); `seed CLI` (reason codes only, no payload in stdout) |
| 7 | Fail-open: all ambiguous → `pending_review` | `adapter/gate.mjs` — real `evaluateDecision`; `adapter/server.mjs` — report gate + `forbidden-field` 400 + error reports | `report: gate branches` (low conf, mixed, uncertain, invalid pair → `inconsistent_result`, stale context); `report: error reports…`; `report: forbidden action field`; `report: gate is the REAL vendor evaluateDecision` |
| 8 | Claim/lease/fencing/dedup per §2–§5 | `adapter/server.mjs` + `adapter/db.mjs` — atomic transitions, 45-min server-time lease, `claim_epoch`, same-run renewal, no dual/local claim, idempotent repeat claim/report/receipt, supersede, re-signal, revoke | `claim: happy path…`; `claim: unknown task…`; `ack: …`; `lease expiry…`; `receipt: …`; `revoke: …`; `supersede: …`; `re-signal: 60/120/180 then stale`; `report: idempotent repeat…` |

## 4. Endpoints (exactly these, no others)

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /v1/pending` | none | Metadata-free signal `{v, generation, digest, has_pending}` |
| `GET /v1/next` | worker key | Discovery: routing only `{dedup_key, artist, channel, rev}` |
| `GET /v1/task` | worker key + live claim | Claim-gated envelope fetch |
| `POST /v1/claim` | worker key | Atomic claim, 45-min lease, fencing token |
| `POST /v1/ack` | worker key + token | Lease renewal / phase heartbeat |
| `POST /v1/report` | worker key + token + `payload_sha256` | Result or error report, gated routing |
| `POST /v1/receipt` | CRM key | CRM confirms consumption → `done` |
| `POST /v1/admin/revoke` | admin key | Withdraw a task |
| `GET /v1/health` | none | Anonymised counters only |

`POST /v1/intake` does NOT exist (404). No other routes exist (404).

## 5. How to run

```bash
cd ~/workspace/integrations/muse-inbound-adapter
node --version            # v24.22.1
# Tests (fresh in-memory DB, ephemeral port, no network):
node --test adapter/adapter.test.mjs
# Seed + serve (synthetic fixtures only):
node adapter/seed.mjs --db /tmp/adapter.db --fixtures adapter/fixtures.jsonl
node adapter/server.mjs --port 8787 --db /tmp/adapter.db
# With explicit keys (otherwise TEST-ONLY fallbacks with a stderr warning):
ADAPTER_KEY_VLADIMIR=... ADAPTER_KEY_KRISTINA=... ADAPTER_CRM_KEY=... ADAPTER_ADMIN_KEY=... \
  node adapter/server.mjs --port 8787 --db /tmp/adapter.db
```

## 6. Test results (exact, from actual runs)

- Command (in place): `node --test adapter/adapter.test.mjs`
  Node v24.22.1 — **34 tests, 34 pass, 0 fail** (duration ~1 s).
- Command (clean copy): `rm -rf /tmp/adapter-clean && mkdir -p
  /tmp/adapter-clean && cp -r ~/workspace/integrations/muse-inbound-adapter/*
  /tmp/adapter-clean/ && cd /tmp/adapter-clean && node --test
  adapter/adapter.test.mjs` — **34 tests, 34 pass, 0 fail**.
- Seed smoke run: `node adapter/seed.mjs --db /tmp/smoke.db --fixtures
  adapter/fixtures.jsonl` — **accepted=8, dropped=0**; `GET /v1/pending`
  returned `has_pending:true`, `GET /v1/health` showed `queued:8`.
- Two bugs were found and fixed by the suite during development: the OTP
  redaction pattern could not span words ("verification code is 482913"),
  and the bare-token rule rejected long repeated-character runs. Both are
  fixed and covered by tests (see §7 notes in the test file history — the
  fixes are in `redactText` / `hasBareHighEntropyToken`).
- No adapter process is left running. No hook, cron, or automation exists.

## 7. What is NOT verified / remains open

- **Not deployed.** No host, domain, repository, deployment, or connector
  registration exists for the adapter (contract U-A1 — partially resolved:
  the candidate exists as code; deployment is still open).
- **T0-adapter not run.** Autonomous claim/report POSTs on the adapter's
  own host have NOT been proven (contract U-A4). The sandbox lasting-allow
  result (different host) does not substitute. T0-adapter is a blocking
  gate before any real payload.
- **Retention timers out of scope.** Retention values (§7: 30/90/7 days)
  are PROPOSED and owner-unapproved; the candidate does NOT auto-delete
  anything during tests. Timers are marked UNVERIFIED here and in the
  contract.
- **Report recovery by a fresh worker (§6.4)** — see the known gap in §2.
- **Rate-limit numbers** are PROPOSED, not load-tested.
- **Real classification latency** is unknown; only the live E2E run
  (`adapter/e2e-runbook.md`, executed later by the main agent with a real
  Muse worker) can measure it. The 34 passing tests prove the adapter
  mechanics, not Muse's classification accuracy.
- **WhatsApp / Instagram ingest at scale** remain as in the contract
  (U-A9, U-A10): no verified route; the adapter holds already-ingested
  synthetic events only.
