# Muse interface for inbound CRM triage — honest verification

**Scope:** Stream C verification for Vishar CRM issue
`vvetrov41-lgtm/Vishar-site` #1554 — «CRM + Muse: unified inbound triage
for Gmail, WhatsApp and Instagram».
**Date of verification:** 6 December 2026, ~21:53–22:00 UTC.
**Method:** every capability claim below was checked against a source file
listed in §9. Anything not found in a source file is labelled
**UNVERIFIED**. No GitHub writes were made. PR #1555 / #1556 / #1560 were
not modified (and their files were not relied on as sources — see §8.1).
**Language:** English (repo convention).
**Examples in this file:** synthetic only. No real client message, name,
address, or contact detail appears anywhere in it.

**Owner direction taken as the task brief (not as a verified file fact):**
Muse is the semantic classification layer for inbound Gmail / WhatsApp /
Instagram for both artists (Vladimir and Kristina), including first-time
senders. Contract: capture every new inbound event before client matching;
strict schema + confidence + short reason codes; low confidence / mixed
intent / model timeout / invalid output / unavailable Muse →
`pending_review`, visible, never silently hidden; no customer replies, no
read/archive mutations, no auto-consent, no auto lead conversion, no
payments. Dedicated least-privilege data-plane adapter for Muse; payload
minimisation (no raw whole-inbox exports, no unnecessary personal mail /
attachments, no secrets, no one-time codes); local screening / redaction
before external processing. Artist isolation. **No client message bodies
or contact details through GitHub issues, the existing engineering Agent
Bridge, or engineering logs.** CRM owns originals, classification states,
operator decisions. Shadow mode first.

---

## 1. What Muse REALLY can offer CRM today (verified)

### 1.1 No push: Muse can only be polled, never woken by an event

- **Claim: Muse has no inbound API, webhook, or MCP server.**
  **Status: established by prior research, not re-verified in this doc.**
  Neither `~/docs/muse.md` nor `~/docs/chat/scheduling-and-watching.md`
  nor `~/docs/scheduling-and-watching.md` states this in so many words.
  What those docs *do* state, and what was verified by reading them, is
  the positive side of the same fact — everything Muse does in the
  background is polling:
  - `~/docs/scheduling-and-watching.md`: «Scheduled checks run at regular
    intervals you set, not continuously… Nothing keeps watching between
    checks… The same is true for event-based automations: they also work
    by polling, not live streams.» Timing is «loose: the check fires
    around its scheduled time, give or take minutes, and sometimes
    early.» «Never promise detection "the moment it happens."»
  - `~/docs/chat/scheduling-and-watching.md`: «Crons run agent tasks on a
    schedule… Hooks run lightweight polling scripts and wake an agent on a
    relevant condition.» «Both mechanisms poll. Changes can be missed
    between checks, and schedules can run late. They do not provide
    continuous observation or block source events.»
  - `~/docs/muse.md` lists no inbound API, webhook, or MCP endpoint for
    Muse itself. Its «Messaging channels» row lists only WhatsApp as a
    side chat with the user (see §1.5), and Muse Mail as Muse's own
    mailbox — neither is an inbound API for CRM.
  - `~/docs/chat/scheduling-and-watching.md`: «Hooks have no connector
    credentials.»
- **Consequence for CRM:** no source system (Gmail, WhatsApp, Instagram,
  or a CRM adapter) can *push* a new message into Muse and get a
  classification back synchronously. The only verified patterns are:
  (a) a Muse-side scheduled run (cron) that pulls from a source,
  (b) a Muse-side hook whose lightweight script polls a queue endpoint
  and wakes an agent only when new work is signalled.
  In both cases **Muse initiates**; the source never initiates. Any
  design that assumes «CRM sends the message to Muse and Muse replies
  immediately» is not supported by the documents read.

### 1.2 Path A — GitHub Issues as a queue, result return via Gmail (verified, engineering-only)

This is the only end-to-end path actually demonstrated live on
6 December 2026 — on **synthetic engineering tasks, not client
messages** (see §2 for why it must not carry client payload).

- GitHub connector — `/opt/hatch/connectors/github/CONNECTOR.md`:
  `/opt/hatch/bin/github` calls GitHub's official MCP server for public
  GitHub. Read tools are allow-listed for `call-read-tool`
  (`get_file_contents`, `get_me`, `issue_read`, `list_commits`,
  `list_issues`, `list_pull_requests`, `pull_request_read`,
  `search_code`, `search_issues`, `search_repositories`,
  `search_users`). `call-tool` «runs writes and every new or unknown
  tool, and each call asks for fresh approval.» Access is the overlap of
  the user's GitHub permissions, the App's permissions, and the
  repositories selected for installation. «A connected status proves
  OAuth and MCP connectivity, not access to any particular repository.»
- P0 live test — `~/workspace/integrations/p0-test/P0-TEST.md` (closed
  6 Dec 2026 ~13:32 UTC): a hook polling public GitHub Issues in
  `vvetrov41-lgtm/Vishar-site` woke a worker on synthetic Issues #1521
  and #1522, the worker read the Issue, recomputed a SHA-256, and
  returned a structured result **by Gmail only** (`result_github:
  gmail-only`). No GitHub comment was posted. Wake → send was ~78 s
  (test 1) and ~63 s (test 2); task creation → delivery 76 s,
  wake → delivery 64 s (owner-measured; see §5).
- Gmail return path — `/opt/hatch/connectors/gmail/CONNECTOR.md` and
  `~/workspace/integrations/p0-test/P0-TEST.md`: `+send` /
  `users.messages.send` to `vvetrov41@gmail.com` with a lasting allow
  (see §3). Retrieval by the requesting agent is by Gmail search on
  subject + task ID; the P0 test records ChatGPT finding both letters
  («exactly one email each»).
- **What this path can do for automatic classification:** it can carry
  *task metadata* (a task ID, a hash, a pointer) from one agent to Muse
  and a *structured result* back. It cannot carry client message bodies
  (§2), it cannot classify in real time (polling latency, §5), and it
  cannot be triggered by the arrival of a client message — only by a
  Muse-side poll finding a new Issue.
- **What it cannot do:** push; synchronous request/response; guarantee
  delivery latency below the poll interval; classify a message Muse has
  never been given (Muse only sees what the poll fetches).

### 1.3 Path B — Custom connector with Bearer API key (verified on a sandbox; NOT yet verified on the Bridge)

- Custom-connector mechanism — `/opt/muse/skills/custom-connector-setup/SKILL.md`:
  a service is connected via `credentials.request_api_access` with
  `provider` slug, bare `api_hosts`, `auth_scheme`, and key placement.
  «Muse supports API keys and the OAuth 2.0 authorization code flow, and
  declines a password login, session cookie, signed request or
  multi-secret scheme.» The credential «lives in the registered
  connection `custom.<provider>`, never in a file»; helpers get a
  surrogate and «Muse swaps in the real credential only on an approved
  request to a registered host.» «A call to an unlisted host is refused,
  and the scheme and placement cannot change after setup.» «Nothing
  checks the credential when the user saves it, so the first real call
  is the proof.» Helpers must keep «keys, tokens, passwords and cookies
  out of helpers, docs, command arguments, environment variables and
  logs» and keep «redirects disabled on authenticated requests.»
- Sandbox evidence — `~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md`
  and `~/workspace/custom-connectors/custom.vishar-data-provider-sandbox/CONNECTOR.md`:
  connector `custom.vishar-data-provider-sandbox`, `POST
  /v1/observations` to
  `vishar-muse-provider-p0-sandbox.vvetrov41.workers.dev`, Bearer API
  key. Only the **first** send needed approval (decision «Site always
  allowed», 17:18:25 UTC 6 Dec 2026; durable network rule
  `vvetrov41.workers.dev:80,443`, no expiry). Three later sends needed
  no confirmation. Dedup verified: a repeat returned HTTP 200 with the
  same `receipt_id` (`a6e8cffd-2162-40de-9302-c8bc48d40393`) and
  `duplicate: true`. Successful sends took 637 ms / 564 ms / 676 ms.
  First attempt failed 403 Cloudflare error 1010 because the default
  Python urllib User-Agent is blocked at the edge; fixed with a browser
  User-Agent. Only synthetic data was sent; production CRM was never
  touched.
- **T0 caveat — stated explicitly, as required:** this empirically
  supports autonomous custom-connector POSTs after one lasting allow,
  **but the Bridge T0 gate has NOT been run yet.** Per
  `~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` §0.2 item (8) and
  §16 T0, T0 is an early blocking gate: immediately after deploy and
  hook installation, before all other acceptance tests, the worker calls
  `POST /v1/claim` and `POST /v1/report` on a synthetic dedup key on the
  Bridge's **own** connector/host; «Не прошёл → стоп» (not passed →
  stop, report to the owner, owner decides: continue on local fallback
  or stop P1). The sandbox result does **not** substitute for T0.
  Until T0 passes on the Bridge's own host, autonomous claim/report
  through the Bridge is **UNVERIFIED**.
- **What this path can do for automatic classification:** it is the only
  verified mechanism by which a Muse worker can POST a structured
  result (or a claim) to a dedicated HTTP endpoint without a fresh
  approval card on every call — *after* one owner-granted lasting allow
  for that specific host. It is therefore the plausible transport for a
  dedicated CRM data-plane adapter (§2.2), subject to T0-style proof on
  that adapter's own host, and subject to the adapter — not Muse —
  doing the fetching, screening, and redaction before Muse ever sees
  payload.
- **What it cannot do:** it does not give Muse an inbound endpoint; it
  does not let an external system wake Muse; it does not bypass the
  first-approval requirement; a revoked allow re-asks; it reaches only
  the registered host(s) — the sandbox connector «cannot reach
  production CRM or any other host.»

### 1.4 Path C — Gmail as a source (read path verified; push absent)

- Gmail connector — `/opt/hatch/connectors/gmail/CONNECTOR.md`:
  search with `+triage --query '<Gmail query>'`, read with `+read
  --id <message_id>`, threads with `users threads get`. «Read bodies
  only for the messages that matter.» Each `+read` costs 60 units;
  `+triage --max N` costs up to `5 + 20N` units (see §4). No webhook,
  no push, no Gmail trigger is documented in this connector doc. A
  Gmail-triggered event task for *ChatGPT* is mentioned in prior
  research (see MEMORY.md summary in the task brief) — **UNVERIFIED**
  in the docs read here; no equivalent is documented for Muse.
- **What this can do for automatic classification:** a Muse cron/hook
  run can poll Gmail search (e.g. `in:inbox is:unread` or a label) and
  classify what it finds. That is a pull, with poll-interval latency,
  and it reads from the owner's mailbox directly — which is exactly why
  payload minimisation, screening, and artist isolation (§7) must be
  decided before any real mail is read this way at scale. It cannot
  notify Muse the moment a mail arrives.

### 1.5 Path D — Instagram Messages (read/send verified; polling explicitly discouraged)

- Instagram Messages connector —
  `/opt/hatch/connectors/instagram_messages/CONNECTOR.md`: separate
  connection from the Instagram profile connector; `inbox` (folders
  `inbox` / `pending` / `spam`), `thread`, `keyword-search`,
  `contact-search`, `temporal-search`; accept/decline message requests;
  `send` to a thread or recipients. «A send delivers a real direct
  message… Require the exact content and destination from the user…
  Never invent a recipient, thread, content or reaction.» «Muse asks
  the user to approve each send and each reaction unless they allowed
  that action for the current task.» «Never retry an uncertain send.»
  Privacy rule: «Refuse to bulk export, download, save, archive,
  mirror or dump message history, including into files, spreadsheets,
  databases, notes or another app… Narrow reads, searches and
  summaries that answer a specific question are fine.»
  **Critical for this project:** «Match calls to the task. Do not
  fetch thread after thread across a large inbox unless the user wants
  that scope, and **never set up frequent or persistent polling**.»
  Rate limits: «On `429 Too Many Requests`, stop every
  `instagram-cli` call for the task» (Instagram connector,
  `/opt/hatch/connectors/instagram/CONNECTOR.md`, which also notes
  Instagram «rate-limits these calls after a few dozen»).
- **What this can do for automatic classification:** a Muse run can read
  specific threads / search bounded date ranges on demand. It cannot —
  per its own connector doc — be the target of frequent or persistent
  polling, and it offers no push/webhook. Automatic classification of
  *every* incoming Instagram DM therefore has **no verified Muse-native
  route**: the ingest must come from a dedicated adapter outside Muse
  (see §2.2 and §8), or the polling constraint must be re-examined with
  the owner against the connector doc.
- Instagram (profile/posts) connector —
  `/opt/hatch/connectors/instagram/CONNECTOR.md` — covers posts,
  comments, stories, and comment replies. It is not a DM channel and
  adds nothing for inbound DM triage. «Direct messages use the separate
  Instagram Messages connector.»

### 1.6 WhatsApp — no verified route for the user's own WhatsApp

- **No WhatsApp connector exists** under `/opt/hatch/connectors/`
  (directory listing, 6 Dec 2026: no `whatsapp*` entry; nearest
  neighbours are `messenger_read`, `threads`, `threads_messages`).
  `muse.connector_search` was not needed to establish this: the
  directory listing is the source.
- `~/docs/muse.md` lists «Messaging channels: WhatsApp», pointing to
  `~/docs/chat-connections/`.
- `~/docs/chat-connections/whatsapp.md` (read in full): «The WhatsApp
  connection lets the user talk directly to Muse from WhatsApp. That
  conversation appears in Muse as one durable side chat titled
  `WhatsApp`.» And explicitly: «This connection is only the user's chat
  with Muse. **Reading, searching or sending in the user's own
  WhatsApp, groups included, is not part of it**… Muse can't join a
  group through this connection.» «Inbound polling runs on the existing
  paired-connection cadence.»
- **Consequence:** WhatsApp inbound triage has **no verified Muse
  interface at all**. The WhatsApp side chat is the owner talking to
  Muse; it is not the artists' customer WhatsApp. Any WhatsApp ingest
  (e.g. WhatsApp Business API, a CRM-side drain) would be a new,
  unverified component owned outside Muse — see §8. Do not present the
  side chat as a customer channel.

### 1.7 Summary table — what each path can and cannot do for AUTOMATIC classification

| Path | Who initiates | Trigger | Latency floor | Can classify automatically? |
|---|---|---|---|---|
| GitHub Issues queue + Gmail return | Muse poll (hook/cron) | New Issue found by poll | Poll interval (§5) | Only task metadata / synthetic tasks; **not client payload** (§2) |
| Custom connector POST (dedicated adapter) | Muse worker, after a poll woke it | Poll finding work; adapter holds the queue | Poll interval + POST ms | Yes, in principle — **only after T0-style proof on that adapter's own host**; adapter must fetch/screen first |
| Gmail read (`+triage` / `+read`) | Muse poll | Poll finding new mail | Poll interval | Yes, by polling the mailbox — but see minimisation / isolation (§7); no push |
| Instagram Messages read | Muse run, on demand | Manual / scheduled run only | N/A — frequent/persistent polling **forbidden by its own doc** | No verified automatic route; narrow reads only |
| WhatsApp (own account) | — | — | — | **No verified route** (§1.6) |
| Any push / webhook into Muse | — | — | — | **No — not in the docs read; prior-research claim only (§1.1)** |

---

## 2. Why the engineering Agent Bridge does NOT fit client messages

### 2.1 Owner prohibition and isolation requirement

- Owner direction (task brief for #1554): no client message bodies or
  contact details through GitHub issues, the existing engineering Agent
  Bridge, or engineering logs. This is a **project constraint from the
  owner**, recorded here as a brief instruction, not as a fact verified
  from a file I read. It is treated as binding for this design.
- The Bridge's own spec agrees with the isolation direction:
  `~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` §2: «Изоляция:
  отдельный репозиторий, Worker, DO namespace, секреты. Ноль касаний
  production CRM (TattooAI Worker, Telegram drain, Supabase,
  Meta-токены, Gmail drain).» The Bridge is an *engineering* task
  router (Vishar-site / Vishar-Engineering, agents ChatGPT / Claude /
  Dot / Muse), not a customer-data plane. Mixing client payload into
  it would break the isolation the spec itself asserts.

### 2.2 GitHub-comment transport is wrong for client payloads

- The GitHub connector doc (`/opt/hatch/connectors/github/CONNECTOR.md`)
  describes a public-GitHub MCP server; the P0 test
  (`~/workspace/integrations/p0-test/P0-TEST.md`) confirms the queue
  repo `vvetrov41-lgtm/Vishar-site` is **public**. Issues, comments,
  and labels there are visible beyond the engineering team. A client
  message body or phone number placed in an Issue or a comment would be
  published, not merely transmitted.
- The Bridge's public signal is deliberately metadata-free:
  P1-SPEC-FINAL §0 / §2: `GET /v1/pending` returns only
  `{v, generation, digest, has_pending}` — «no metadata, no state
  change» (task brief; the spec's §2 flow shows the same minimal
  shape). The Bridge's claim/report flow is built around task IDs,
  hashes, and receipts — not message content. There is no field, no
  redaction step, and no retention rule for client payload in the
  Bridge design, because it was never designed to carry any.
- The P0 result-return design («Gmail-only», no GitHub comment) was
  chosen precisely so that even *engineering* results need not appear
  in GitHub. Reversing that for client data would be a regression.

### 2.3 What a SEPARATE dedicated data-plane adapter must look like

This is a **requirement list**, not a claim that such an adapter
exists. No such adapter was found in the sources read; its existence
is **UNVERIFIED** (see §8). Any adapter built for #1554 must, at
minimum:

1. **Separate identity and secrets.** Its own repository / Worker /
   store / API key, separate from `vishar-agent-bridge`, from the
   production CRM workers, and from engineering GitHub credentials.
   Its own custom connector registration (`custom.<provider>`) with
   only its own host(s) in `api_hosts` (cf. the sandbox pattern in
   `/opt/muse/skills/custom-connector-setup/SKILL.md`: «A call to an
   unlisted host is refused»).
2. **Least privilege.** The adapter exposes to Muse only the minimum
   needed for one classification: a dedup/task key, the artist
   (Vladimir / Kristina), the channel, and the screened/redacted
   content needed for the schema — never a whole inbox, never
   credentials, never unrelated mail. Muse's connector to it must not
   also reach production CRM, Meta tokens, or the Gmail drain.
3. **Minimisation / redaction before send.** Local screening and
   redaction happen in the adapter (or in CRM) *before* any payload
   reaches Muse: strip attachments unless the schema needs them, strip
   secrets / one-time codes / payment data, truncate to what the
   classifier needs. The Gmail connector's own rule is the model:
   «Read bodies only for the messages that matter»
   (`/opt/hatch/connectors/gmail/CONNECTOR.md`); the Instagram
   Messages doc refuses bulk export outright.
4. **Per-artist isolation.** Artist is a first-class routing key in
   every record, queue entry, and log line. No cross-artist reads; a
   classification run for Vladimir must not be able to fetch
   Kristina's messages, and vice versa. How the adapter enforces this
   (separate queues, separate keys, or a checked `artist_id` on every
   call) is an owner decision — **UNVERIFIED** which mechanism will be
   used.
5. **No client payload in GitHub / Bridge / engineering logs.** Task
   IDs and hashes may travel through the engineering queue if needed;
   bodies and contact details must not. Classification results returned
   to CRM must travel through the adapter (or Gmail to the owner,
   where the owner has granted a lasting allow — §3), never as a
   GitHub comment.
6. **Retention and audit.** Bounded retention of payloads in the
   adapter and in Muse's workspace, an explicit deletion rule, and an
   audit trail of classification states and operator decisions owned
   by CRM (per the #1554 brief: «CRM owns originals, classification
   states, operator decisions»). No retention limit was found in any
   doc read — the limit itself is an owner decision (§8).
7. **Dedup / idempotency.** Same pattern as the verified sandbox and
   the Bridge design: a stable dedup key per inbound event, repeat
   delivery returns the original receipt with `duplicate: true`
   (sandbox, §1.3), never a second classification record.
8. **Shadow mode first.** The adapter must support a mode in which
   classifications are recorded and shown to an operator but change
   nothing in CRM (no reply, no state change beyond the recorded
   classification) until the owner promotes it.

---

## 3. Authorization: what needs owner approval, what a lasting allow covers

### 3.1 What needs owner approval

| Action | Approval rule (source) |
|---|---|
| Every GitHub write (`call-tool`) | «each call asks for fresh approval» — `/opt/hatch/connectors/github/CONNECTOR.md`. No lasting allow for GitHub writes is documented. |
| First send per Gmail recipient | «Before any send, reply or forward, show the user the exact recipients, subject and body and get an explicit go-ahead» — `/opt/hatch/connectors/gmail/CONNECTOR.md`. A send that needs a card «goes out only when the user approves the card, and a card left unanswered expires with nothing sent.» |
| First POST per custom-connector site | «expect an approval the first time and a lasting site allow after it» — `~/workspace/custom-connectors/custom.vishar-data-provider-sandbox/CONNECTOR.md`; sandbox test: first send asked at 17:18:15, decided 17:18:25 — `~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md`. |
| Connector setup / new OAuth scope | Owner completes the hosted connect page / consent screen; Muse never asks for credentials in chat — `/opt/muse/skills/custom-connector-setup/SKILL.md`; Gmail scope grant via `scope_add_url` — `/opt/hatch/connectors/gmail/CONNECTOR.md`. E.g. P0 label creation failed 403 because scope `users.labels.manage` was `not_granted` — `~/workspace/integrations/p0-test/P0-TEST.md`. |
| Every Instagram DM send / reaction | «Muse asks the user to approve each send and each reaction unless they allowed that action for the current task» — `/opt/hatch/connectors/instagram_messages/CONNECTOR.md`. |
| Instagram comment reply / hide / archive / publish | «asks for approval each time unless the user allowed it for the current task» — `/opt/hatch/connectors/instagram/CONNECTOR.md`. |
| Hook / cron creation | Hook scripts start disabled; inspect a dry run before enabling — `~/docs/chat/scheduling-and-watching.md`. (Creation itself is an owner-approved setup step in this project; the doc does not state an approval card for it — see §8.) |

### 3.2 What a lasting allow covers — and what it does not

**Proven (Gmail):** `~/workspace/integrations/p0-test/P0-TEST.md`
closing section — `permissions.history`: test-1 send «Always allowed
for this recipient» (decided 13:24:10 UTC); `permissions.list_active`:
durable grant «Gmail · Send emails» (`users.messages.send`, mode
allow, created 13:24:10 UTC, no expiry). Test-2 send (13:29:46, message
`1a24b8bdc5fb7f33`) needed no card. **Coverage:** sends to
`vvetrov41@gmail.com` from the same account, for that recipient only.
It does **not** cover: sends to any other recipient; reads; label
management (separate scope, not granted); any other account.

**Proven (custom connector, sandbox host only):**
`~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md` —
decision «Site always allowed» (17:18:25 UTC); durable network rule
`vvetrov41.workers.dev:80,443`, mode allow, no expiry. Three later
sends needed no confirmation. **Coverage:** POSTs to that host only.
It does **not** cover: any other host (a call to an unlisted host is
refused); the Bridge's own host (T0 not run — §1.3); reads (no read
operation verified on that endpoint).

**Caveats from the connector docs (verified):**

- Gmail doc: «Settings cannot grant a standing Allow for sending,
  though a scheduled task the user allowed to send can carry its own
  permission.» And: «A card for a single recipient can also offer to
  always allow sends to that person from the same account, **except
  for users in the EU, whose send cards offer only Allow once or
  Deny**.» Whether the owner counts as EU for this purpose is
  **UNVERIFIED**; the lasting allow observed on this account on
  6 Dec 2026 is a fact about that account on that day, not a portable
  guarantee.
- Gmail doc: «For a reply or forward… pre-approve that one send
  before starting: connector `gmail`, method `users.messages.send`,
  and a binding with `recipients`… plus `thread_id`… Omit `thread_id`
  only for a new email: a new-email pre-approval does not cover a
  reply or forward, nor the reverse.» A lasting allow is per-recipient,
  not a blanket send permission.
- «A revoked allow would ask again» (sandbox connector doc). Lasting
  allows are revocable and must be treated as such in runbooks.
- Hook scripts «have no connector credentials»
  (`~/docs/chat/scheduling-and-watching.md`): a hook can *detect* work,
  it cannot itself call Gmail / GitHub / a custom connector. The agent
  woken by the hook performs the authenticated work under its own
  approvals/allows.

---

## 4. Limits

- **Approval on writes.** See §3.1. Every GitHub write asks fresh;
  every first-send / first-POST asks; Instagram sends ask each time
  unless allowed for the current task. There is no documented way to
  pre-approve GitHub writes in bulk.
- **GitHub rate limit — observed, not a documented number.** On
  6 Dec 2026 the GitHub MCP returned HTTP 429 partway through parallel
  diagnostics work (recorded in `~/memory/2026-12-06.md`: «GitHub MCP
  returned HTTP 429 partway through… parallel GitHub MCP calls hit
  HTTP 429 rate limits, so that provider remains a bottleneck»; and
  «a `connector_rate_limited` result with `terminal_for_attempt: true`
  ends connector work for this agent attempt»). The GitHub connector
  doc itself states **no numeric limit**. Do not quote a GitHub
  rate-limit number for Muse from this verification. The Bridge spec
  states its *own* public endpoint limit (60 requests/minute/IP → 429;
  unauthenticated GitHub polling budget 60/hour, where even 304s count
  — `~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` §3/§9), but
  that is the Bridge's limit, not GitHub MCP's.
- **Gmail per-account budget — documented.**
  `/opt/hatch/connectors/gmail/CONNECTOR.md` «Request limits»: «Gmail
  enforces a per-account budget of request units… `+triage --max N`
  costs up to `5 + 20N` units, `+read` costs 60, `+save-attachment`
  costs 60 per email plus 20 per fetched attachment… A new `+send`
  costs 101 units, and a new `+draft` costs about 11. Replies and
  forwards add 60 to read the source… a message read costs 20 with
  `"format":"metadata"` or `"minimal"` and 60 otherwise, and a thread
  read 40 or 120.» «A result with `kind: connector_rate_limited` and
  `terminal_for_attempt: true` ends Gmail work for this attempt.
  Report partial progress, and do not sleep, retry, delegate or
  schedule replacement work.» No absolute unit cap per day/hour is
  stated in the doc — the total budget size is **UNVERIFIED**.
- **Instagram limits — documented.** 429 → stop every `instagram-cli`
  call for the task; rate-limits «after a few dozen» per-post/profile
  calls; bulk reads returning HTTP 500 → stop that read
  (`/opt/hatch/connectors/instagram/CONNECTOR.md`). No numeric quota
  is stated.
- **Polling intervals.** Hook minimum 5 s / default 60 s:
  **UNVERIFIED — prior-research claim only.** Neither
  `~/docs/muse.md`, `~/docs/scheduling-and-watching.md`, nor
  `~/docs/chat/scheduling-and-watching.md` states a numeric minimum or
  default hook interval in the text read. What *is* verified: the P0
  hook polled every 900 s (15 min)
  (`~/workspace/integrations/p0-test/P0-TEST.md`); the P1 Bridge design
  polls `GET /v1/pending` every 60 s
  (`~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` §11, App. A);
  the Bridge re-signal scan runs on a Cloudflare Cron `*/15 * * * *`
  (P1-SPEC-FINAL §10). Treat «60 s» as the *designed* P1 interval, not
  as a documented platform minimum.
- **No push.** §1.1. No documented inbound trigger exists for Muse in
  the docs read.
- **Hook limits.** Hooks run «lightweight polling scripts», «have no
  connector credentials», and must have «request and execution
  timeouts, and avoid overlap»
  (`~/docs/chat/scheduling-and-watching.md`). A hook cannot fetch a
  mailbox or a DM inbox itself; it can only check local or public data
  (or a public queue endpoint like the Bridge's `/v1/pending`) and wake
  an agent.
- **Cron limits.** «You cannot set a start date, end date, or a
  fire-only-when condition. Jobs recur until you pause or remove them»
  (`~/docs/scheduling-and-watching.md`). «A run that fails or times
  out can end with no chat message at all, so its failure may show
  only there [in `cron.runs`].»

---

## 5. Latency

### 5.1 The only hard numbers (verified from the P0 test doc)

From `~/workspace/integrations/p0-test/P0-TEST.md`, table «Время
пробуждения, выполнения и отправки (оба теста)» and closing section:

| | Test 1 (`muse:p0-synthetic-1`, Issue #1521) | Test 2 (`muse:p0-synthetic-2`, Issue #1522) |
|---|---|---|
| Wake (hook poll) | 13:22:53.926 UTC | 13:28:42.770 UTC |
| Result sent (Gmail `message_sent_at`) | 13:24:12Z, message `1a24b86c0292b679` | 13:29:46Z, message `1a24b8bdc5fb7f33` |
| Wake → send | **~78 s** | **~63 s** |
| Approval on send | Required (first / initial) | **Not required — lasting allow** |
| Task creation → delivery (owner-measured) | — | 76 s (creation → delivery); wake → delivery 64 s |

These numbers cover a **trivial synthetic read-only task** (read one
Issue, recompute one SHA-256, send one short structured email) with a
hook that happened to poll within seconds of Issue creation. They are
not classification latency and must not be quoted as such.

### 5.2 End-to-end expectations (ranges, not promises)

- **Detection delay = poll interval, on average half of it, worst case
  a full interval plus scheduling slack.** With a 60 s hook poll
  (P1 design), a new queued item is typically detected within ~0–60 s
  of being queued; with the P0 900 s poll, within ~0–15 min. The docs
  warn timing is loose («give or take minutes» —
  `~/docs/scheduling-and-watching.md`), so add minutes of slack to any
  worst case. With a 15-minute cron, detection is ~0–15 min plus slack.
- **Classification work once woken:** the only measured analogue is
  63–78 s for a trivial task (§5.1). A real classification (fetch
  screened payload, apply schema, assign confidence + reason codes,
  POST the result, handle dedup) will take at least that long and
  plausibly several minutes for a batch. **No measured classification
  latency exists — UNVERIFIED.**
- **Approval latency: owner-dependent, unknowable in advance.** Any
  step that needs a fresh approval card (first send to a new recipient,
  first POST to a new host, any GitHub write, any Instagram send)
  waits for the owner to see and answer the card; a card «left
  unanswered expires with nothing sent»
  (`/opt/hatch/connectors/gmail/CONNECTOR.md`). No SLA can be stated.
  After a lasting allow is in place for that recipient/host, that step
  adds ~0 s (proven for Gmail test 2 and for the sandbox POSTs).
- **Result retrieval by the requester:** in P0, ChatGPT retrieved the
  Gmail result by subject + task ID; the time that took is owner-side
  and was not measured in the docs read — **UNVERIFIED**.
- **Overall honest range for one queued item, once the adapter and
  lasting allows exist:** roughly **2–5 minutes** from queueing to a
  recorded classification in the common case (poll ≤60 s + work
  ~1–3 min), **15+ minutes** if the poll is 15 min or the run is
  queued behind other work, and **unbounded** whenever a fresh owner
  approval is required. These are expectations, not guarantees; the
  only hard numbers are §5.1.

---

## 6. Error handling

### 6.1 The `pending_review` gate

- Per the #1554 brief (task instruction, **not verified from a source
  file read here — see §8.1**): low confidence / mixed intent / model
  timeout / invalid output / unavailable Muse → `pending_review`,
  visible, never silently hidden. The offline P0 contract for this gate
  is defined in draft PR #1555 (`specs/muse-inbound-triage/`), which
  this stream did **not** read or modify. Whether the gate's exact
  thresholds, schema, and reason codes in #1555 match the brief is
  **UNVERIFIED** in this file.
- Design consequence that *is* grounded in the docs read: the
  scheduling docs state a failed/timed-out run «can end with no chat
  message at all» (`~/docs/scheduling-and-watching.md`), and a hook
  treats a non-200 / 429 / timeout / unparsable response as `silent`
  (P1-SPEC-FINAL §9: «Ответ не-200, 429, таймаут, непарсируемый JSON →
  `silent` (никогда не wake по ошибке)»). A classification pipeline
  that relied on «no message = no problem» would silently drop
  failures. The adapter/CRM must therefore treat **absence of a
  classification record as an open item**, not as «nothing arrived»:
  every queued event must have a terminal state (`classified` or
  `pending_review` or an explicit error state), and a sweep must
  surface events with no terminal state within a bounded time.

### 6.2 Retry policy (verified patterns; adapt, do not copy blindly)

- **After an uncertain write, inspect before retrying.** GitHub doc:
  «After a timeout or an uncertain write, inspect the current state
  before trying again, because the first attempt may have succeeded.»
  Gmail doc: «When a send's outcome is uncertain, check the sent mail
  before proposing another attempt. Never repeat a write just to find
  out whether it worked.» «Never resubmit your original text through
  `+send`… on your own.» Instagram Messages doc: «Never retry an
  uncertain send.» Custom-connector skill: «After an uncertain write,
  inspect the current state before retrying. The first request may
  have completed.»
- **Dedup / idempotency (verified on the sandbox; designed for the
  Bridge).** Sandbox: repeat POST → HTTP 200, same `receipt_id`, same
  `received_at`, `duplicate: true` — no second record
  (`~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md`).
  Bridge design (P1-SPEC-FINAL §9, §16 T13/T18/T19): claim retries
  reuse the same `run_id` (up to 3, backoff 2 s / 5 s / 10 s); after
  three unknown outcomes the worker aborts (`claim-unknown`) and takes
  **no** local claim; report recovery finds the already-sent mail by
  dedup key and reports with `recovered: true` instead of re-executing.
  These Bridge behaviours are **designed, not built or tested** — the
  Bridge does not exist yet.
- **Rate-limit stops are hard stops.** GitHub 429 / Gmail
  `connector_rate_limited` with `terminal_for_attempt: true` / Instagram
  429: stop work for that provider in that attempt; «do not sleep,
  retry, delegate or schedule replacement work» (Gmail doc; same rule
  stated in the task brief for GitHub). Report partial progress.
- **Approval expiry is not a failure to retry silently.** Gmail:
  `approval_expired` means «the send was not approved in time, so
  nothing was sent. Tell the user right away… and try again only when
  they ask.» A classification whose result-send expired must land in
  `pending_review` (or an explicit error state) with the reason
  visible — not be retried automatically, and not dropped.

### 6.3 Stale context / duplicate wake

- P1-SPEC-FINAL §9 / §16: a re-signalled worker first re-reads state;
  a task already claimed with a live lease makes the second worker
  stand down without working or sending; claim conflicts return 409;
  stale revisions are ignored (`stale-rev`); a report with a stale
  fencing token returns 409. The CRM adapter needs the same
  discipline: re-read the event's current state before classifying,
  and never classify (or re-classify) an event whose revision has been
  superseded without recording that fact.
- P0 test: three consecutive silent polls confirmed no repeat
  execution for the same synthetic task
  (`~/workspace/integrations/p0-test/P0-TEST.md`).

### 6.4 No silent drops — checklist for the adapter (requirements, not verified behaviour)

- Every inbound event gets a durable record at capture, before
  classification.
- Every classification attempt ends in `classified`,
  `pending_review`, or an explicit error state with a reason code.
- A periodic sweep lists events with no terminal state older than the
  agreed bound (bound itself: owner decision, §8).
- Hook/cron failures are visible in `cron.runs` / `hooks.logs`, not
  only in chat (`~/docs/scheduling-and-watching.md`:
  «Check the run history, not the schedule»).

---

## 7. Privacy requirements

### 7.1 Verified constraints from the docs read

- **No bulk export.** Instagram Messages doc: «Refuse to bulk export,
  download, save, archive, mirror or dump message history, including
  into files, spreadsheets, databases, notes or another app, especially
  disappearing, view-once, vanish-mode or expiring messages. Narrow
  reads, searches and summaries that answer a specific question are
  fine.» This rules out «export the whole DM inbox and classify it»
  as a Muse-side operation.
- **Read only what matters.** Gmail doc: «Read bodies only for the
  messages that matter»; `+triage` lists sender/subject/date first,
  bodies last. The adapter must apply the same rule before Muse sees
  anything.
- **No secrets / one-time codes.** Custom-connector skill: «Keep keys,
  tokens, passwords and cookies out of helpers, docs, command
  arguments, environment variables and logs.» Gmail doc: «Verification
  codes in results appear as a `[credential:<id>]` placeholder. Never
  try to recover the code.» The adapter must strip OTPs, secrets, and
  payment data before classification; Muse must never be given them.
- **No client payload in GitHub / Bridge / engineering logs.**
  Owner direction (§2.1) + the public nature of the queue repo (§2.2).
  The Bridge's public endpoint returns no metadata by design
  (P1-SPEC-FINAL §0/§2). Engineering logs in this project already
  carry task IDs and hashes only (P0 test), never message content —
  keep it that way.
- **Artist isolation.** Owner direction (§2.1). No doc read describes
  a multi-artist isolation mechanism for Muse; the mechanism is an
  adapter/CRM design decision (§8).
- **No customer replies, no read/archive mutations, no auto-consent,
  no auto lead conversion, no payments.** Owner direction (§0 brief).
  Corroborated in the docs for the individual tools: Gmail archiving /
  marking and Instagram accept/send are all owner-requested, approved
  actions — none is automatic — and the classification contract
  forbids Muse from taking them. Muse's classification output must be
  data for CRM/an operator, never an action on the mailbox or inbox.

### 7.2 What must be decided by the owner before any real message content is sent (live acceptance per #1554 step 4)

The following are **decisions, not facts**. None was found decided in
the sources read:

1. The exact screened/redacted payload shape Muse receives (fields,
   truncation, attachment policy, what is never sent).
2. The retention limit for payloads and classifications in the adapter,
   in Muse's workspace, and in CRM — and the deletion rule.
3. The per-artist isolation mechanism and who can see whose queue.
4. The `pending_review` thresholds (confidence cut-off, mixed-intent
   definition) and the operator workflow for clearing it.
5. Which Gmail account(s) / Instagram account(s) / WhatsApp source
   feed the adapter, and under whose approval the adapter's connector
   is registered (including the T0-style autonomy test on the
   adapter's own host).
6. Whether a lasting allow for result delivery (Gmail recipient /
   adapter host) is granted, for which recipient/host, and the
   revocation procedure.
7. The shadow-mode exit criteria: what evidence promotes the classifier
   from shadow to live, and who signs it off.
8. The live acceptance test itself (#1554 step 4): which real (or
   realistic synthetic) messages, who observes, and what «pass» means.
   Until that acceptance is recorded, no real client content should
   flow to Muse for classification.

---

## 8. Open questions / unverified items

Everything in this section is **UNVERIFIED**. Each item states what
would verify it.

| # | Item | What would verify it |
|---|---|---|
| U1 | «Muse has no inbound API / webhook / MCP server.» | A statement in `~/docs/muse.md` or an official Muse doc, or a direct test. Currently: established by prior research only (§1.1). The docs read prove polling-only behaviour, not the absence of an inbound endpoint. |
| U2 | Hook minimum interval 5 s / default 60 s. | A platform doc or hook-tool schema stating the minimum/default. Currently: prior-research claim only; verified intervals are 900 s (P0) and 60 s (P1 design). |
| U3 | Bridge T0 (custom-connector claim/report autonomy on the Bridge's own connector/host). | Running T0 per P1-SPEC-FINAL §16 after the Bridge is deployed. The sandbox result (§1.3) supports the premise but is not T0. |
| U4 | GitHub MCP numeric rate limit. | A documented limit in the GitHub connector doc or GitHub's MCP docs, or a measured limit. Currently: only an observed 429 on 6 Dec 2026 (§4). |
| U5 | Gmail total per-account unit budget (cap size, window). | A documented cap in the Gmail connector doc or a measured exhaustion. Currently: only per-operation unit costs are documented. |
| U6 | WhatsApp ingest for the artists' customer WhatsApp. | A connector doc, a WhatsApp Business API integration design, or an adapter spec. Currently: no connector exists; the side chat is explicitly not the customer's WhatsApp (§1.6). |
| U7 | Instagram automatic classification at scale. | A connector-doc change or owner decision reconciling «never set up frequent or persistent polling» (Instagram Messages doc) with per-message triage, or an adapter-side ingest that polls Instagram outside Muse. |
| U8 | Whether ChatGPT (or Dot) can be woken by a Gmail result, and how fast. | Owner-observed outcome of the P0.3 probes (P1-SPEC-FINAL §0.2 item 9 / §16 T11–T12). Currently: outcome «still owner-observed, not yet known». |
| U9 | The #1555 P0 offline contract (schema, confidence, reason codes, `pending_review` thresholds). | Reading `specs/muse-inbound-triage/` in PR #1555. This stream did not read it; the gate in §6.1 is from the task brief only. |
| U10 | The dedicated CRM data-plane adapter (existence, host, auth, redaction, retention, isolation). | An adapter spec / deployed endpoint / connector doc. Currently: requirement list only (§2.3). |
| U11 | Retention limits for payloads/classifications. | An owner decision recorded in the #1554 spec or adapter spec. No limit found in any doc read. |
| U12 | Per-artist isolation mechanism. | Adapter/CRM design naming the mechanism (separate queues/keys/checked `artist_id`). |
| U13 | Gmail lasting allow portability (EU exception). | The Gmail connector doc's EU clause vs. the owner's account status; or a fresh test on the delivery recipient. Currently: proven only for `vvetrov41@gmail.com` on 6 Dec 2026. |
| U14 | Real classification latency (per message, per batch). | A measured run on realistic (synthetic) messages through the adapter. Currently: only the 63–78 s trivial-task numbers (§5.1). |
| U15 | Result-retrieval latency by the requesting agent/CRM. | A measured retrieval in the live acceptance test (#1554 step 4). |
| U16 | The «capture every new inbound event before client matching» guarantee. | An adapter/CRM design + test showing no event can arrive without a durable record (poll gaps, missed-between-checks behaviour per the scheduling docs). The scheduling docs state changes between checks can be missed — the guarantee must come from the source/adapter side, not from Muse polling. |
| U17 | First-time senders: any special handling (consent, spam, request folder). | Owner/CRM decision; Instagram `pending` folder handling is documented for reads/acceptance, but no triage rule for first-time senders was found. |
| U18 | Hook/cron creation approval mechanics for this project. | The hook/cron tool docs or an owner approval record. The scheduling doc states hooks start disabled and dry runs are inspected first, but no approval-card rule for creating them was found in the docs read. |

---

## 9. Sources read (all claims above cite one of these)

- `/opt/muse/skills/custom-connector-setup/SKILL.md` — custom
  connector setup, credential handling, first-call proof, secret
  hygiene.
- `/opt/hatch/connectors/github/CONNECTOR.md` — GitHub MCP: read
  allow-list, `call-tool` fresh approval per write, repo selection.
- `/opt/hatch/connectors/gmail/CONNECTOR.md` — Gmail search/read/send,
  approval and lasting-allow rules, EU exception, per-operation unit
  costs, terminal rate-limit rule.
- `/opt/hatch/connectors/instagram/CONNECTOR.md` — Instagram posts/
  comments; 429 stop rule; rate-limit after a few dozen calls.
- `/opt/hatch/connectors/instagram_messages/CONNECTOR.md` — Instagram
  DMs: inbox/thread/search, send approval, no bulk export, no
  frequent/persistent polling.
- `/opt/hatch/connectors/` directory listing — **no `whatsapp*`
  connector exists**; `messenger_read`, `threads`,
  `threads_messages` are the nearest neighbours.
- `~/docs/muse.md` — product facts; messaging channels row; no
  inbound API/webhook/MCP endpoint listed (absence noted, not proven
  by this file alone — U1).
- `~/docs/chat/scheduling-and-watching.md` — crons/hooks as polling,
  hooks have no connector credentials, new hooks start disabled.
- `~/docs/scheduling-and-watching.md` — polling not watching, loose
  timing, missed changes between checks, run-history truth.
- `~/docs/chat-connections/whatsapp.md` — WhatsApp side chat is the
  user's chat with Muse only; own-WhatsApp read/send is not part of it.
- `~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md` —
  sandbox custom-connector test: first-send approval, lasting allow,
  dedup, Cloudflare 1010 / User-Agent fix, timings.
- `~/workspace/custom-connectors/custom.vishar-data-provider-sandbox/CONNECTOR.md`
  — sandbox connector doc: host allow-list, synthetic-only, limits.
- `~/workspace/integrations/p0-test/P0-TEST.md` — P0 Bridge test:
  hook poll 900 s, Issues #1521/#1522, Gmail lasting allow
  («Always allowed for this recipient», 13:24:10 UTC, no expiry),
  wake → send 78 s / 63 s, label-scope 403.
- `~/workspace/integrations/p1-prep/P1-SPEC-FINAL.md` — §0.2 item (8)
  and §16 T0 (early blocking gate, own connector/host); §2 isolation;
  §9–§11 hook 60 s, re-signal, error handling; §16 T11–T19.
  (Only the T0 part and the cited sections were relied on; the whole
  spec was not re-litigated.)
- `~/memory/2026-12-06.md` — GitHub MCP HTTP 429 observed 6 Dec 2026
  (memory log, cited as observed, not as a documented number).

**Not read / not relied on:** PR #1555 (`specs/muse-inbound-triage/`),
PR #1556, PR #1560, and any live GitHub state. No GitHub writes were
made. No real client data was accessed.
