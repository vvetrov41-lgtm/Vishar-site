# Polling and autonomy — Muse Inbound Message Classifier (Stream B, phase 2)

**Scope:** Issue `vvetrov41-lgtm/Vishar-site` #1554, Draft PR #1564
(`muse/1554-inbound-classifier`). Staging:
`~/workspace/integrations/muse-inbound-classifier/`.
**Date of verification:** 6 December 2026, ~22:20–22:30 UTC.
**Method:** every thesis below was checked against a primary source read in
this session (document, tool schema, live permission record, or hook log).
Nothing is taken from memory. Anything that could not be checked is marked
**UNVERIFIED** with the reason.
**Language:** English (repo convention).
**Data:** synthetic only. No real client data was accessed. No GitHub writes
were made. No hook, cron, or permission was created, changed, or enabled by
this stream. Existing files were not modified.

**Scope warning (binding for this project):** the engineering Agent Bridge
must NOT carry client message bodies or contact details
(`interface.md` §2; `P1-SPEC-FINAL.md` §2, isolation: "Ноль касаний
production CRM"). Everything proven here about Bridge polling/autonomy was
proven on **synthetic engineering tasks only**. Polling and autonomy for
*client* payloads belong to a separate dedicated data-plane adapter that
does not exist yet (`interface.md` §2.3, U10).

---

## 0. Sources read in this session

| # | Source | What it established here |
|---|---|---|
| S1 | `~/docs/chat/scheduling-and-watching.md` | Crons vs hooks vs services; both mechanisms poll; hooks have no connector credentials; new hooks start disabled; dry run before enable. |
| S2 | Hook tool schema (loaded via `tool_search.load_tool_namespace`, namespace `hooks`) | `poll_interval_secs`: minimum 5, default 60, maximum 604800; script under `~/hooks/scripts/`, state under `~/hooks/state/`; script runs without secrets or connector credentials; exactly one terminal `silent` or `wake`; `dry_run` before `enable`. |
| S3 | Cron tool schema (loaded, namespace `cron`) | Recurring kinds have no fire-only-when condition; a run always happens and the worker decides what reaches the user; `interval` cadence e.g. `5m`, `15m`, `1h`. |
| S4 | `~/workspace/integrations/p0-test/P0-TEST.md` (P0 closed 6 Dec 2026 ~13:32 UTC) | Hook `vishar-bridge-p0`, 900 s poll; Issues #1521/#1522; wake → send 78 s / 63 s; three silent runs; lasting-allow close-out. |
| S5 | `hooks.logs` for `vishar-bridge-p0` (live readout, 6 entries) + `hooks.view` + `~/hooks/scripts/vishar-bridge-p0.sh` + `~/hooks/state/vishar-bridge-p0.json` | Exact invocations, decisions, payloads; current state `enabled: false`, `poll_interval_secs: 900`, `seen_issue_numbers: [1521, 1522]`. |
| S6 | `permissions.history` (live readout, 8 entries, 11:21–22:09 UTC 6 Dec 2026) | Gmail send decision "Always allowed for this recipient" (decided 13:24:10 UTC); sandbox POST decision "Site always allowed" (decided 17:18:25 UTC); two `issue_write` decisions "Allowed" (13:21:53, 13:28:27 UTC); `create_branch` decision "Allowed" (22:06:12 UTC). |
| S7 | `permissions.list_active` (live readout) | Durable Gmail Send grant (`users.messages.send`, no expiry); durable network rule `vvetrov41.workers.dev:80,443` (no expiry). See §4.4 for a timestamp discrepancy. |
| S8 | `/opt/muse/skills/custom-connector-setup/SKILL.md` | Credential lives in the registered connection, never in a file; Muse swaps in the real credential only on an approved request to a registered host; a call to an unlisted host is refused; first real call is the proof. |
| S9 | `~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md` | Sandbox custom-connector test: first POST approval 17:18:25, three later sends without confirmation; dedup verified; timings 637/564/676 ms. |
| S10 | `~/workspace/custom-connectors/custom.vishar-data-provider-sandbox/CONNECTOR.md` | "expect an approval the first time and a lasting site allow after it"; "A revoked allow would ask again"; connector reaches only its own host. |
| S11 | `~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` (P1 spec, FINAL v3 — **designed, nothing built or deployed**) | Bridge `GET /v1/pending` 60 req/min/IP; hook polls Bridge every 60 s; re-signal 60/120/180 min via Cloudflare Cron Trigger `*/15 * * * *`; circuit breaker 6/12; T0 blocking gate for claim/report autonomy on the Bridge's own connector/host. |
| S12 | `~/workspace/integrations/muse-inbound-classifier/interface.md` (§§1–9) + `README.md` | Stream-C verification this file builds on: polling-only, no push; per-path limits; 18 UNVERIFIED items (U1–U18). Cited only where this stream did not re-read the underlying connector doc. |
| S13 | `/opt/hatch/connectors/github/CONNECTOR.md` | `call-tool` "runs writes and every new or unknown tool, and each call asks for fresh approval"; read tools allow-listed for `call-read-tool`. |
| S14 | `/opt/hatch/connectors/gmail/CONNECTOR.md` (approval section, lines 139–166, read via grep) | "Before any send … get an explicit go-ahead"; "A card for a single recipient can also offer to always allow sends to that person from the same account, except for users in the EU, whose send cards offer only Allow once or Deny"; "Settings cannot grant a standing Allow for sending, though a scheduled task the user allowed to send can carry its own permission." |
| S15 | GitHub Docs, "Rate limits for the REST API" (web search, 6 Dec 2026) | "The primary rate limit for unauthenticated requests is 60 requests per hour." Unauthenticated requests are associated with the originating IP address. |
| S16 | `cron.list` (live readout, `include_disabled: true`) | No Bridge/classifier cron exists. Only system crons (`feed-pulse-*`, `heartbeat`, `profile-image`) and `agentic-feature-tour` are present. |

**Correction to a prior claim in this project:** `interface.md` §4 listed
"Hook minimum 5 s / default 60 s" as **UNVERIFIED — prior-research claim
only** (U2), because no doc read there stated it. This stream **verifies**
it: the loaded hook tool schema (S2) states `poll_interval_secs`
minimum 5, default 60. U2 is resolved for the platform minimum/default.
The *designed* P1 interval (60 s) is a separate fact, see §2.

---

## 1. The real polling mechanism

### 1.1 There is no push. Everything is polling.

- `~/docs/chat/scheduling-and-watching.md` (S1): "Crons run agent tasks
  on a schedule… Hooks run lightweight polling scripts and wake an agent
  on a relevant condition." / "Both mechanisms poll. Changes can be
  missed between checks, and schedules can run late. They do not provide
  continuous observation or block source events."
- `interface.md` §1.1 (S12) records the same conclusion from
  `~/docs/scheduling-and-watching.md`: "Scheduled checks run at regular
  intervals you set, not continuously… Nothing keeps watching between
  checks… Never promise detection 'the moment it happens.'"
- Consequence: no source system (GitHub, Gmail, WhatsApp, Instagram, a
  CRM adapter) can push work into Muse. Muse initiates every check; the
  source never initiates. Any design that assumes "CRM sends the message
  to Muse and Muse replies immediately" is not supported.

### 1.2 The hook is the polling mechanism; the cron is only a reserve

- **Hook (primary).** A Bash polling script under `~/hooks/scripts/`
  (S2) runs on a timer, checks a public endpoint or local data, and ends
  with exactly one terminal decision: `silent "reason"` or
  `wake "reason" '{"payload":…}'`. On `wake`, the runtime launches a
  worker agent with the hook's instruction plus the wake reason/payload.
  The P0 hook did exactly this against the public GitHub API (S4, S5).
  The P1 design does exactly this against the Bridge's public
  `GET /v1/pending` (S11 §11, App. A).
- **What the hook script itself can and cannot do.** Per S1 and S2, the
  script runs "without secrets or connector credentials" / "Hooks have
  no connector credentials." It can only fetch public endpoints or local
  data with bounded calls (`curl --fail --silent --show-error
  --max-time 10 …`) and `jq`. It **cannot** itself call Gmail, GitHub
  authenticated endpoints, or a custom connector. All authenticated work
  happens in the worker agent after `wake`, under that worker's own
  approvals/allows (§4).
- **Cron (reserve only).** Per S1, crons run agent tasks on a schedule,
  including periodic checks. Per S11, for the Bridge "regular AI Cron is
  not needed"; recovery is Bridge re-signal (Cloudflare Cron Trigger)
  plus a sparse hook fallback poll. Per S3, a cron has **no
  fire-only-when condition**: "Recurring kinds have no start date, end
  date, or a fire-only-when condition… the run always happens and the
  worker decides what reaches the user." A cron therefore cannot replace
  conditional wake: every firing starts an agent run (cost, latency,
  and a run that may find nothing), while a hook starts an agent only on
  `wake`. The P1 design uses the cron only inside the Bridge
  infrastructure (re-signal scan, §2.4), not as an AI wake mechanism.
- **Live state check:** `cron.list` (S16) shows no Bridge/classifier
  cron exists today. `hooks.list` shows exactly one hook,
  `vishar-bridge-p0`, currently `enabled: false` (disabled at P0 close,
  ~13:33 UTC, S4/S5).

### 1.3 Hook lifecycle (verified procedure, not just design)

- Per S1/S2: write the script first → register with `hooks.add` (a new
  hook **starts disabled**) → test with `hooks.dry_run` (synchronous,
  launches no agent, does not isolate script-managed state) → fix and
  repeat until the fetch/decision works → `hooks.enable` to start
  polling. `hooks.update` preserves the current enabled state.
- P0 followed this exactly (S4): script registered disabled 13:22:51,
  `dry_run` → `wake`, enabled 13:22:53, first scheduled poll woke the
  worker immediately (invocation `d93b6865`).
- State lives under `~/hooks/state/` (S2): the P0 state file still reads
  `{"seen_issue_numbers":[1521,1522]}` (S5). The script marks an issue
  seen **before** calling `wake`, so a crash between wake and the state
  write cannot re-wake the same task (S5, script comment).

---

## 2. Admissible polling cadence (with arithmetic)

### 2.1 Platform bounds (verified from the tool schema)

- Hook `poll_interval_secs`: **minimum 5 s, default 60 s, maximum
  604800 s (7 days)** (S2). A 5 s poll is therefore *permitted by the
  platform*; whether it is *admissible against a given endpoint* is a
  separate question answered by that endpoint's limits (§2.2–§2.3).

### 2.2 Polling the public GitHub API: 15 minutes (P0 practice)

- GitHub's documented limit (S15): "The primary rate limit for
  unauthenticated requests is 60 requests per hour", counted per
  originating IP address, not per user.
- P0 used **900 s (15 min) = 4 requests/hour** (S4; script comment in
  S5: "900 s = 4 req/hour, inside the unauthenticated 60/hour budget").
  Arithmetic: 4/60 = **6.7% of the hourly budget**, leaving headroom for
  other unauthenticated traffic from the same shared IP.
- A 60 s poll of public GitHub would be **60 requests/hour = 100% of
  the budget**, with zero headroom — and the budget is shared with every
  other unauthenticated caller behind the same IP (S15). That is why the
  P0 design and the P1 fallback both use 15 minutes for direct GitHub
  polling (S11 §11: sparse fallback "not more than once per 15 minutes
  (4 requests/hour)"). **60 s polling of the public GitHub API is not
  admissible.**
- Detection latency follows directly: with a 15 min poll, a new queued
  item is detected 0–15 min after queueing, plus scheduling slack (S1:
  "schedules can run late"; S12 §5.2). P0's wake happened to land
  seconds after Issue creation; that is luck, not a latency guarantee.

### 2.3 Polling the Bridge's own endpoint: 60 seconds (P1 design)

- The Bridge's public `GET /v1/pending` is specified with a rate limit
  of **60 requests/minute/IP**, excess → 429, which the hook treats as
  inconclusive → `silent` (S11 §4.2).
- A 60 s poll is **1 request/minute = 1.7% of that limit**. Even the
  platform minimum of 5 s would be 12/minute = 20% — permitted by the
  numbers, but the P1 design fixes **60 s** (S11 §11, App. A), and there
  is no reason to poll faster: the wake rule also requires the
  `generation` counter to have advanced, so extra polls add no
  detection power.
- **Caveat:** the Bridge does not exist yet (S11: "Nothing built,
  deployed, or connected"). The 60/min/IP limit and the 60 s interval
  are **designed, not measured**. The 60 s cadence is admissible *if the
  Bridge is built to that contract*; it is not proven by a live test.
- Detection latency at 60 s polling: typically 0–60 s to detection,
  plus the worker's own execution time (§3). P1 acceptance test T1
  requires wake ≤ 2 minutes after the event (S11 §16); T2 requires zero
  wakes in 1 hour with no events.

### 2.4 Re-signal and the infrastructure cron (not an AI wake)

- Cloudflare Cron Trigger `*/15 * * * *` scans the Bridge's Durable
  Object: a task `pending` without claim for > 60 min gets a new signal
  (generation bump → hook wakes again); schedule 60/120/180 min, max 3
  re-signals, then `stuck` (S11 §10). Claimed tasks with a live lease
  and `reported` tasks are not re-signalled.
- Circuit breaker (S11 §10): > 6 wakes/hour → warning; > 12 wakes/hour
  → stop (generation frozen, `circuit_open: true`); reset only by an
  authorised owner call (`POST /v1/admin/reset`, ADMIN_KEY). No
  automatic reset exists.
- This cron is infrastructure inside the Bridge. It never starts a Muse
  agent by itself; it only changes the signal the hook polls.

### 2.5 Cadence summary

| Poll target | Interval | Requests | Budget | Share | Status |
|---|---|---|---|---|---|
| Public GitHub API (unauthenticated) | 900 s (15 min) | 4/hour | 60/hour/IP (S15) | 6.7% | **Proven in P0** (S4) |
| Public GitHub API (unauthenticated) | 60 s | 60/hour | 60/hour/IP (S15) | 100% | **Not admissible** (no headroom; shared IP) |
| Bridge `GET /v1/pending` | 60 s | 1/min | 60/min/IP (S11 §4.2) | 1.7% | **Designed (P1); Bridge not built** |
| Bridge re-signal scan (Cloudflare Cron) | 15 min | — | internal | — | **Designed (P1)** |
| Hook platform minimum | 5 s | — | per-endpoint | — | Permitted by schema (S2); admissibility depends on the endpoint |

---

## 3. What happens automatically on wake (proven in P0)

### 3.1 The measured sequence

P0 test 1 (`muse:p0-synthetic-1`, Issue #1521) and test 2
(`muse:p0-synthetic-2`, Issue #1522), all times 6 Dec 2026 UTC (S4, S5):

| Step | Test 1 | Test 2 |
|---|---|---|
| Issue created (owner-approved GitHub write) | 13:21:56 | ~13:28:2x |
| Hook poll → `wake` (invocation) | 13:22:53.926 (`d93b6865`) | 13:28:42.770 (`3e98ab2a`) |
| Worker reads Issue, recomputes `spec_sha256`, checks Gmail for a duplicate | automatic, no card | automatic, no card |
| Result sent by Gmail (message ID) | 13:24:12Z (`1a24b86c0292b679`) | 13:29:46Z (`1a24b8bdc5fb7f33`) |
| **Wake → send** | **~78 s** | **~63 s** |
| Approval card on the send | Required (first send) | **None — lasting allow** |
| Task creation → delivery (owner-measured) | — | 76 s; wake → delivery 64 s |

The hook log (S5) independently confirms the same invocations and
decisions: dry-run `wake` (`c610e12d`), live `wake` (`d93b6865`),
`silent` (`fcfb17a9`), live `wake` (`3e98ab2a`), dry-run `silent`
(`015778f8`), live `silent` (`1acdf83f`).

### 3.2 What ran with no user involvement after wake

- The poll, the `wake` decision, the worker launch, the Issue read
  (GitHub `call-read-tool`, allow-listed — no approval for reads, S13),
  the SHA-256 recomputation, the Gmail duplicate check, and — in test 2
  — the Gmail send itself all happened with **no approval card and no
  user action** between wake and delivery (S4).
- The only user touch in test 1 was the send approval card itself
  (requested 13:23:41, decided 13:24:10, S6); the Issue creation before
  it was likewise an owner-approved GitHub write (S6, 13:21:36 →
  13:21:53). Everything between wake and send was autonomous.

### 3.3 Quiet polling: three silent runs, one correction

- P0-TEST claims "three silent runs of the same script/state": manual
  live run 13:22:55 (`fcfb17a9`, `silent`), dry run 13:28:45
  (`015778f8`, `silent`), manual live run 13:31:55 (`1acdf83f`,
  `silent`). All three are present in the live hook log (S5) with
  reason "no new p0 synthetic tasks". **Confirmed: repeat polls do not
  re-execute a completed task.**
- **Correction:** P0-TEST also says the scheduled ~13:37:53 poll "will
  be verified separately" and later that it "never occurred because the
  P0 hook was disabled at P0 close" (~13:33 UTC, S4; `hooks.view`
  `updated_at_ms` 1796564029702 = 13:33:49 UTC, S5). The quiet-poll
  evidence is therefore the **three runs above, not a scheduled
  15-minute poll**. No scheduled poll at the full 900 s interval was
  ever observed for this hook. Do not cite "the 13:37 poll was silent"
  as a fact.

### 3.4 Latency honesty

- 63–78 s wake → send covers a **trivial synthetic task**: read one
  Issue, recompute one SHA-256, send one short structured email (S12
  §5.1). It is **not** classification latency. Real per-message
  classification latency is **UNVERIFIED** (§6, U-C1); the only honest
  range for one queued item once an adapter and lasting allows exist is
  roughly 2–5 minutes in the common case (S12 §5.2), and unbounded
  whenever a fresh owner approval is required.

---

## 4. Repeat confirmations: what needs approval, and what does not

### 4.1 Gmail send — first send yes, later sends no (proven, per recipient)

- Rule (S14): "Before any send, reply or forward, show the user the
  exact recipients, subject and body and get an explicit go-ahead."
  "A card for a single recipient can also offer to always allow sends
  to that person from the same account, except for users in the EU,
  whose send cards offer only Allow once or Deny."
- Evidence (S6): test-1 send requested 13:23:41, decided 13:24:10,
  decision **"Always allowed for this recipient"** (recipient
  `vvetrov41@gmail.com`).
- Evidence (S4/S6): test-2 send 13:29:46, message `1a24b8bdc5fb7f33`,
  **no approval card and no confirmation fields** — the lasting allow
  was in effect. Retrieval by ChatGPT of both letters confirmed by the
  owner (S4).
- Live grant (S7): durable grant "Gmail · Send emails"
  (`users.messages.send`, mode allow, `expires_at_ms: null` — no
  expiry). **Coverage: sends to `vvetrov41@gmail.com` from the same
  account only.** It does not cover other recipients, reads, or label
  management (S12 §3.2).
- Caveats: "Settings cannot grant a standing Allow for sending, though
  a scheduled task the user allowed to send can carry its own
  permission" (S14). Whether the owner counts as EU for the card
  exception is **UNVERIFIED** (§6, U-C5); the lasting allow observed on
  this account on 6 Dec 2026 is a fact about that account on that day,
  not a portable guarantee. A revoked allow would ask again (S10).

### 4.2 Custom-connector POST — first POST yes, later POSTs no (proven, per host)

- Rule (S8/S10): the credential "lives in the registered connection,
  never in a file"; "Muse swaps in the real credential only on an
  approved request to a registered host"; "A call to an unlisted host
  is refused." The sandbox connector doc (S10): "expect an approval the
  first time and a lasting site allow after it."
- Evidence (S9, S6): first POST requested 17:18:15, decided 17:18:25,
  decision **"Site always allowed"**. Three later sends (retry 201,
  repeat 200 `duplicate: true`, new batch 201) needed **no
  confirmation**. Receipts: `a6e8cffd-2162-40de-9302-c8bc48d40393`
  (201, 17:18:40Z) and `89c102c6-cff9-4db6-97a9-83c677f94488` (201,
  17:18:52Z). Successful sends took 637 / 564 / 676 ms.
- Live rule (S7): durable network rule `vvetrov41.workers.dev:80,443`,
  mode allow, no expiry. **Coverage: that host only.** "This connector
  reaches only the sandbox host above. It cannot reach production CRM
  or any other host" (S10).
- **Bridge T0 is the boundary:** the sandbox result supports the
  *premise* of autonomous claim/report POSTs, but P1 requires T0 — an
  early blocking gate running `POST /v1/claim` and `POST /v1/report`
  on the Bridge's **own** connector/host immediately after deploy
  (S11 §0.2 item 8, §16 T0: "Не прошёл → стоп"). Until T0 passes,
  autonomous claim/report through the Bridge is **UNVERIFIED** (§6,
  U-C2). The sandbox result does not substitute for T0.

### 4.3 GitHub writes — fresh approval every time (proven)

- Rule (S13): "`call-tool` runs writes and every new or unknown tool,
  and **each call asks for fresh approval**." No lasting allow for
  GitHub writes is documented (S12 §3.1).
- Evidence (S6): two separate `issue_write` approvals, each decided
  "Allowed" (not "always"): requested 13:21:36 → decided 13:21:53
  (Issue #1521), requested 13:28:12 → decided 13:28:27 (Issue #1522).
  A `create_branch` call was likewise approved once ("Allowed",
  requested 22:03:23 → decided 22:06:12) — a single-use approval, not a
  standing one.
- Consequence: any design that needs Muse to write to GitHub
  (comment, label, branch, PR) on every task re-introduces one owner
  approval per write. That is exactly why P1 removed the GitHub claim
  (comment + label) and moved claim to the Bridge (S11 §0.1 item 1),
  and why result delivery defaults to Gmail-only (S11 §12).
- **Branch creation via the GitHub App is not merely approval-gated —
  it is blocked.** Project record (MEMORY.md, 6 Dec 2026): Muse's
  GitHub App cannot create branches (`create_branch` 403, "Resource
  not accessible by integration" — no contents write); the branch and
  PR #1564 were created via the browser with the owner's saved GitHub
  login instead. Note the 22:06:12 "Allowed" decision (S6) shows the
  approval was granted — the 403 came from the App's permissions, not
  from a missing approval. I did not re-run the call (read-only task);
  the 403 itself is taken from the project record, not re-measured
  here.

### 4.4 Discrepancy found in this session — Gmail grant creation time

- P0-TEST (S4) states the durable Gmail Send grant was "created
  13:24:10 UTC, no expiry".
- The live `permissions.list_active` readout in this session (S7) shows
  the Gmail Send grant with `created_at_ms: 1796594979705`, i.e.
  **2026-12-06 22:09:39 UTC** (verified by `date -u -d @1796594979`),
  and `expires_at_ms: null`.
- 22:09:39 UTC coincides exactly with a separate `permissions.history`
  decision (S6): requested 22:09:25, decided 22:09:39, **"Site always
  allowed"**, whose command is unavailable in the history output — its
  target could not be identified in this session.
- **What stands:** the 13:24:10 "Always allowed for this recipient"
  decision for the test-1 send is in history (S6); the test-2 send
  needed no card (S4); a durable no-expiry Gmail Send grant is active
  now (S7). The lasting allow itself is proven.
- **What does NOT reproduce:** the claim that the *currently active*
  grant record was created at 13:24:10. Either the grant record was
  re-created at 22:09:39 by the later approval, or the P0 close-out
  recorded a different timestamp than the live record carries. The
  creation-time detail is therefore **NOT REPRODUCED — treat as
  unresolved**, and the 22:09:39 approval's target is **UNVERIFIED**
  (§6, U-C6). Do not quote "grant created 13:24:10" without this note.
  (The sandbox network rule in S7 carries `created_at_ms: null`, so no
  equivalent check was possible for it; its 17:18:25 decision stands on
  history alone.)

### 4.5 Hook / cron creation — approval-card mechanics UNVERIFIED

- What the docs prove (S1/S2): a new hook starts disabled; inspect a
  `dry_run` result before `enable`. Creation is an owner-approved setup
  step in this project (S12 §3.1), and enabling starts autonomous
  polling (§3).
- What no source proves: whether creating or enabling a hook/cron
  produces an approval card, and if so of what kind. No hook- or
  cron-related entry appears in the `permissions.history` readout
  returned in this session (S6: 8 entries, 11:21–22:09 UTC) — but
  absence from that readout is not proof that no approval exists or was
  needed. `interface.md` §8 lists this as U18, and this stream
  **confirms U18 as still UNVERIFIED** (§6, U-C3). Do not assert "hook
  creation needs an approval card" or "hook creation needs no approval
  card" — neither is evidenced.
- What is proven about the *consequence*: once enabled, polling and
  wake run with no per-poll approval (§3.1–§3.2). The open question is
  only about the one-time setup step.

### 4.6 What else still needs the owner (proven)

- **Gmail label management:** P0 label creation failed with Gmail 403,
  scope `users.labels.manage` is `not_granted` (S4). P1 (S11 §12):
  the owner creates the label + filter in the Gmail web UI; "Muse
  метки не создаёт, не применяет, не запрашивает scope". No scope
  request is to be made.
- **Bridge deployment and webhook setup:** `wrangler deploy` only on
  the owner's explicit approval per deploy; webhook, secrets, and the
  `custom.vishar-bridge` connector are owner steps (S11 §17 steps
  1, 6, 8, 9). The Bridge does not exist yet, so none of this has
  happened.
- **GitHub comment as a delivery channel** (`delivery: github|both`):
  the result comment is prepared by the worker but published only on a
  separate owner confirmation (S11 §11 step 7, §6.7).

### 4.7 Approval summary table

| Action | First time | Later times | Evidence |
|---|---|---|---|
| Hook poll + `wake` decision | — (setup step, §4.5) | No approval per poll | S4, S5 (6 log entries, 2 wakes, 3 silent) |
| Worker read of GitHub Issue (read tool) | No card | No card | S13 (read allow-list); S4 (reads inside both tests) |
| Worker read-only verification (hash, dedup) | No card | No card | S4 (both tests) |
| Gmail send to `vvetrov41@gmail.com` | Card; "Always allowed for this recipient" 13:24:10 | **No card** (test 2, 13:29:46) | S6, S7, S14 |
| Gmail send to any other recipient | Card required (new recipient) | UNVERIFIED (no such send tested) | S14 (per-recipient allow) |
| Custom-connector POST to sandbox host | Card; "Site always allowed" 17:18:25 | **No card** (3 later sends) | S9, S6, S7, S10 |
| Custom-connector POST to Bridge/adapter host | Card expected (first time) | **UNVERIFIED until T0 on that host** | S11 §16 T0; §6 U-C2 |
| Any GitHub write (`call-tool`) | Card, **every call** | Card, **every call** | S13; S6 (two `issue_write` "Allowed") |
| Branch creation via GitHub App | Card granted, still 403 | Blocked (App permission) | S6; project record (MEMORY.md) |
| Gmail label create/apply | Owner action in Gmail UI (scope not granted) | Same | S4; S11 §12 |
| Hook/cron creation + enable | Owner-approved setup step; card mechanics **UNVERIFIED** | Autonomous once enabled | S1, S2; §6 U-C3 |

---

## 5. What this means for the inbound classifier (#1554)

1. **The polling pattern transfers; the payload must not.** A hook
   polling a *dedicated adapter's* own queue endpoint every 60 s, with
   wake only on new work, is the designed pattern (S11 §11 applied to
   an adapter; S12 §1.3). It is the only verified mechanism by which a
   Muse worker can POST a structured result without a fresh approval
   card on every call — after one owner-granted lasting allow for that
   specific host. The engineering Bridge must not be that adapter
   (scope warning at the top).
2. **The adapter needs its own T0.** Autonomy of claim/result POSTs
   must be proven on the adapter's own host with its own connector,
   exactly as P1 T0 requires for the Bridge (S11 §16). The sandbox
   proof (S9) does not transfer to a new host (S10: a call to an
   unlisted host is refused).
3. **Cadence for the adapter:** 60 s polling of the adapter's own
   endpoint is admissible by the same arithmetic as §2.3 (1 req/min vs
   a 60/min/IP-style limit — but the adapter's own limit must be
   stated in its spec; if it has none, 60 s is **UNVERIFIED** as
   admissible). Direct polling of Gmail/Instagram/WhatsApp at scale is
   a different question: Gmail reads cost request units (S12 §4);
   Instagram Messages "never set up frequent or persistent polling"
   (S12 §1.5, quoting the connector doc); WhatsApp has no verified
   route at all (S12 §1.6). The adapter — not Muse — must own ingest.
4. **Do not design around GitHub writes per message.** Every
   classification recorded as a GitHub comment/label/branch would cost
   one fresh owner approval per write (§4.3). Classification results
   must travel through the adapter (or Gmail to an already-approved
   recipient), never as GitHub comments (S12 §2.3).
5. **No push, no real-time promise.** Detection latency is at best the
   poll interval plus worker time (§2.2–§2.4, §3.4). "The moment it
   happens" is not a supportable claim (S1, S12 §1.1).

---

## 6. UNVERIFIED items (from this stream)

| # | Item | What would verify it |
|---|---|---|
| U-C1 | Real per-message classification latency (fetch screened payload, apply schema, POST result). | A measured run on realistic synthetic messages through the adapter. Only the 63–78 s trivial-task numbers exist (S4). |
| U-C2 | Autonomous claim/report POSTs on the Bridge's own connector/host (P1 T0). | Running T0 per S11 §16 after the Bridge is deployed. Sandbox proof (S9) does not substitute. |
| U-C3 | Whether creating/enabling a hook or cron produces an approval card, and of what kind. | A hook/cron tool doc stating the rule, or an owner approval record for a hook/cron creation. (Confirms S12 U18.) |
| U-C4 | Whether unauthenticated GitHub 304 (conditional) responses count against the 60/hour budget. | GitHub Docs on conditional requests, or a measured header check. S11 §11 asserts they count; this stream did not independently confirm it. The 15-min cadence (4/hour) is safe under either reading. |
| U-C5 | Portability of the Gmail lasting allow (EU card exception; other recipients/accounts). | The owner's account status vs the EU clause (S14), or a fresh test on another recipient. Proven only for `vvetrov41@gmail.com` on 6 Dec 2026. (Confirms S12 U13.) |
| U-C6 | Target of the 22:09:39 UTC "Site always allowed" approval, and why the live Gmail Send grant carries `created_at_ms` 22:09:39 UTC rather than 13:24:10 as P0-TEST states. | The unavailable command behind approval `connector-attempt-061aea1e…`; or a permission-record history showing grant re-creation. See §4.4. |
| U-C7 | Whether ChatGPT / Dot are woken by a Gmail result, and how fast (P0.3 outcome). | Owner-observed outcome of the P0.3 probes (S11 §0.2 item 9, §16 T11–T12). Still owner-observed, not yet known. (Confirms S12 U8.) |
| U-C8 | Existence, host, auth, redaction, retention, and isolation of the dedicated CRM data-plane adapter. | An adapter spec / deployed endpoint / connector doc. Currently a requirement list only (S12 §2.3, U10). |
| U-C9 | GitHub MCP numeric rate limit for Muse's connector reads (as opposed to the public REST 60/hour). | A documented limit in the GitHub connector doc or a measured limit. Only an observed 429 on 6 Dec 2026 exists (S12 §4, U4). The 60/hour figure in §2.2 is the *public unauthenticated REST* limit (S15), used by the hook script — not the MCP connector's limit. |

---

## 7. Corrections to prior claims (recorded by this stream)

1. **Hook minimum/default interval — now VERIFIED.** `interface.md`
   U2 said 5 s / 60 s was prior-research only. The loaded hook schema
   (S2) states minimum 5, default 60. U2 is resolved.
2. **Gmail grant creation time — NOT REPRODUCED.** P0-TEST's
   "created 13:24:10 UTC" does not match the live readout
   (22:09:39 UTC). See §4.4 / U-C6. The lasting allow itself is
   unaffected (proven by the card-free test-2 send).
3. **The ~13:37:53 scheduled poll — never happened.** Quiet-poll proof
   is three manual/dry-run silent polls, not a scheduled 900 s poll.
   See §3.3.
4. **304 counting — spec-asserted only.** The P1 claim that
   unauthenticated 304s consume the 60/hour budget was not
   independently verified. See U-C4.

---

*End of polling-autonomy verification. No files besides this one were
created or modified by this stream; no permissions were requested; no
GitHub writes were made.*
