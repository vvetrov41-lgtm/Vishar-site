# Autonomy — what Muse can do automatically vs what needs the user

**Scope:** Issue `vvetrov41-lgtm/Vishar-site` #1554, Draft PR #1564
(`muse/1554-inbound-classifier`). Companion to `polling-autonomy.md`,
which carries the full evidence for the polling and approval claims
summarised here.
**Date of verification:** 6 December 2026, ~22:20–22:30 UTC.
**Method:** each item cites the source and the fact that proves its
status. Items with no proof are **not** placed in either list; they are
in §3 as **UNVERIFIED**, with no status assigned.
**Data:** synthetic only. No real client data was accessed. No GitHub
writes were made. No hook, cron, or permission was created, changed, or
enabled by this stream.
**Reading note:** "automatically" means: once the one-time setup exists
(hook enabled, lasting allow granted where one is required), the step
runs with no approval card and no user action. The one-time setup itself
is listed separately where it needs the user.

**Scope warning (binding for this project):** the engineering Agent
Bridge must NOT carry client message bodies or contact details
(`interface.md` §2; `P1-SPEC-FINAL.md` §2). Autonomy proven here was
proven on **synthetic engineering tasks only**. Client payloads belong
to a separate dedicated data-plane adapter that does not exist yet
(`interface.md` §2.3, U10).

---

## A. Muse CAN do automatically

Each item: the capability, then the proof (source + fact).

1. **Poll a queue endpoint and wake a worker only when new work is
   signalled.**
   Proof: `~/workspace/integrations/p0-test/P0-TEST.md` + live
   `hooks.logs` for `vishar-bridge-p0` — hook polled the public GitHub
   API every 900 s; `wake` on Issues #1521 (invocation `d93b6865`,
   13:22:53.926 UTC) and #1522 (invocation `3e98ab2a`,
   13:28:42.770 UTC); `silent` on three repeat polls with reason "no
   new p0 synthetic tasks". No approval card and no user action at any
   poll. Hook tool schema (loaded in session): `poll_interval_secs`
   minimum 5, default 60.
2. **Read the task from GitHub (read-only) inside a woken run.**
   Proof: `P0-TEST.md` — the worker read Issues #1521 and #1522 via
   the GitHub connector, confirmed the `vishar-muse-task` block, and
   recomputed `spec_sha256` (both hashes matched in full). GitHub
   connector doc (`/opt/hatch/connectors/github/CONNECTOR.md`):
   read tools (`issue_read`, `list_issues`, …) are allow-listed for
   `call-read-tool`; only `call-tool` (writes) asks for approval.
3. **Do read-only semantic verification / classification work inside a
   woken run, with no approval card for the reasoning step itself.**
   Proof: `P0-TEST.md` — hash recomputation, Gmail duplicate check,
   and result composition all ran between wake and send with no card
   (test 1: wake 13:22:53 → send 13:24:12, ~78 s; test 2: wake
   13:28:42 → send 13:29:46, ~63 s). Staging package
   (`README.md`): the rule-based reference classifier runs locally,
   `node --test classifier-eval.test.mjs`, 7/7 pass, 120/120 category
   match — no approval is involved in the classification step.
   *Limit:* this proves the step is card-free once the payload is in
   hand. End-to-end classification latency on real messages and the
   adapter path are UNVERIFIED (§3, U-A1, U-A2).
4. **Send a structured result by Gmail to an already-approved
   recipient.**
   Proof: `P0-TEST.md` + `permissions.history` — test-1 send to
   `vvetrov41@gmail.com` decided 13:24:10 UTC "Always allowed for this
   recipient"; test-2 send 13:29:46Z, message `1a24b8bdc5fb7f33`,
   needed no card. `permissions.list_active` — durable grant "Gmail ·
   Send emails" (`users.messages.send`, no expiry). Coverage is that
   recipient only.
5. **POST a structured result / observation through a custom connector
   to an already-approved host.**
   Proof: `~/workspace/integrations/provider-p0-test/PROVIDER-P0-TEST.md`
   + `permissions.history` — first POST decided 17:18:25 UTC "Site
   always allowed"; three later sends (201, 200 `duplicate: true`,
   201) needed no confirmation; receipts
   `a6e8cffd-2162-40de-9302-c8bc48d40393` and
   `89c102c6-cff9-4db6-97a9-83c677f94488`. `permissions.list_active` —
   durable network rule `vvetrov41.workers.dev:80,443`, no expiry.
   Coverage is that host only. (Sandbox host only — see §3, U-A3 for
   any new host.)
6. **Stay quiet on repeat polls — no duplicate execution for the same
   task.**
   Proof: `hooks.logs` for `vishar-bridge-p0` — three consecutive
   `silent` outcomes on the same script and state (manual live
   13:22:55, dry run 13:28:45, manual live 13:31:55); state file
   `~/hooks/state/vishar-bridge-p0.json` reads
   `{"seen_issue_numbers":[1521,1522]}`; the script marks an issue
   seen *before* `wake`. *Correction:* the scheduled ~13:37:53 poll
   never occurred — the hook was disabled at P0 close (~13:33 UTC) —
   so quiet-poll proof is these three runs, not a scheduled 900 s
   poll (`polling-autonomy.md` §3.3).
7. **Poll on a schedule with no per-poll user action once a hook is
   enabled.**
   Proof: `~/docs/chat/scheduling-and-watching.md` — "Hooks run
   lightweight polling scripts and wake an agent on a relevant
   condition"; P0 ran for the whole test window after a single
   `hooks.enable` at 13:22:53 with no further user action
   (`P0-TEST.md`, `hooks.logs`).

---

## B. Requires user participation

Each item: what needs the user, then the proof (source + fact).

1. **First Gmail send to a new recipient (one approval card, with a
   lasting-allow offer).**
   Proof: Gmail connector doc (`/opt/hatch/connectors/gmail/CONNECTOR.md`):
   "Before any send, reply or forward, show the user the exact
   recipients, subject and body and get an explicit go-ahead." / "A
   card for a single recipient can also offer to always allow sends to
   that person from the same account, except for users in the EU, whose
   send cards offer only Allow once or Deny." Observed once:
   `permissions.history`, test-1 send requested 13:23:41, decided
   13:24:10 "Always allowed for this recipient".
2. **First POST to a new custom-connector host (one approval, with a
   lasting site-allow offer).**
   Proof: sandbox connector doc
   (`~/workspace/custom-connectors/custom.vishar-data-provider-sandbox/CONNECTOR.md`):
   "expect an approval the first time and a lasting site allow after
   it." Observed once: `permissions.history`, requested 17:18:15,
   decided 17:18:25 "Site always allowed" (`PROVIDER-P0-TEST.md`).
   A revoked allow asks again (same doc).
3. **Every GitHub write: branch, PR, comment, label — one fresh
   approval per call, no lasting allow.**
   Proof: GitHub connector doc: "`call-tool` runs writes and every new
   or unknown tool, and each call asks for fresh approval."
   `permissions.history`: two separate `issue_write` decisions, each
   "Allowed" (13:21:53 and 13:28:27 UTC) — one approval per write,
   never "always". This is why P1 removed the GitHub claim and made
   Gmail the default delivery channel (`P1-SPEC-FINAL.md` §0.1 item 1,
   §12).
4. **Creating a branch through the GitHub connector — not just
   approval-gated, but blocked (owner must do it another way).**
   Proof: project record (MEMORY.md, 6 Dec 2026): Muse's GitHub App
   cannot create branches (`create_branch` 403, "Resource not
   accessible by integration" — no contents write); branch
   `muse/1554-inbound-classifier` and PR #1564 were created via the
   browser with the owner's saved GitHub login instead.
   `permissions.history` shows the `create_branch` call itself was
   approved ("Allowed", decided 22:06:12 UTC) — the 403 came from the
   App's permissions, not from a missing approval. (The 403 was not
   re-measured in this read-only stream.)
5. **Creating / enabling a hook or cron (one-time, owner-approved
   setup step).**
   Proof: `~/docs/chat/scheduling-and-watching.md` — "New hooks start
   disabled. Inspect a `hooks.dry_run` result before `hooks.enable`."
   P0 followed this with owner involvement (registered disabled
   13:22:51, dry run, enabled 13:22:53 — `P0-TEST.md`). Whether that
   setup step produces an approval card is UNVERIFIED (§3, U-A4);
   what is proven is that the setup is a deliberate human-approved
   step, and polling is autonomous only *after* it.
6. **Sending any message to a client (no automatic replies).**
   Proof: project contract (`interface.md` §0 brief; `README.md`):
   Muse "never replies, never mutates read/archive state" — no
   customer replies by design. `P1-SPEC-FINAL.md` §11 step 6 forbids
   messages to clients in stage-1 work. Instagram Messages connector
   doc (quoted in `interface.md` §1.5/§3.1): "Muse asks the user to
   approve each send and each reaction unless they allowed that action
   for the current task." There is no automatic client-reply path in
   this project.
7. **Changing production (deploy, production CRM, live data).**
   Proof: `P1-SPEC-FINAL.md` §17 step 8 — `wrangler deploy` only "by
   explicit owner approval per deploy"; §15 isolation checklist (no
   production secrets, no touching TattooAI Worker / Supabase /
   Meta tokens / Gmail drain). `README.md`: "No runtime code, no
   production change, no live data." Nothing in this stream was
   deployed or changed.
8. **Creating / applying Gmail labels (owner action in the Gmail web
   UI).**
   Proof: `P0-TEST.md` — label creation failed with Gmail 403, scope
   `users.labels.manage` is `not_granted`. `P1-SPEC-FINAL.md` §12:
   the owner creates the label + filter in the Gmail web UI; "Muse
   метки не создаёт, не применяет, не запрашивает scope". No scope
   request is to be made.
9. **Publishing a GitHub comment as a result-delivery channel
   (`delivery: github|both`).**
   Proof: `P1-SPEC-FINAL.md` §11 step 7 and §6.7 — the worker prepares
   the comment text but publishes it only on a separate owner
   confirmation; combined with item B3 (fresh approval per write).
10. **Deploying the Bridge, setting up its webhook, secrets, and
    connector.**
    Proof: `P1-SPEC-FINAL.md` §17 steps 1, 6, 8, 9 — repository,
    secrets, `wrangler secret put`, connector setup, webhook, and
    deploy are owner steps (or Muse acting only on explicit owner
    approval per deploy). The Bridge does not exist yet, so none of
    this has happened.
11. **Frequent / persistent polling of Instagram DMs — no verified
    automatic route (owner decision + adapter-side ingest required).**
    Proof: Instagram Messages connector doc (quoted in `interface.md`
    §1.5): "**never set up frequent or persistent polling**"; "On `429
    Too Many Requests`, stop every `instagram-cli` call for the task".
    Automatic classification of every incoming Instagram DM therefore
    has no verified Muse-native route; narrow reads only, on demand.
12. **WhatsApp inbound triage for the artists' customer WhatsApp — no
    verified route at all.**
    Proof: `interface.md` §1.6 — no WhatsApp connector exists under
    `/opt/hatch/connectors/`; the WhatsApp side chat is the owner's
    chat with Muse only ("Reading, searching or sending in the user's
    own WhatsApp … is not part of it"). Any WhatsApp ingest would be a
    new, unverified component owned outside Muse.

---

## C. UNVERIFIED — no status assigned

Do not treat any item below as automatic or as requiring the user. Each
states what would verify it.

| # | Item | What would verify it |
|---|---|---|
| U-A1 | Real per-message classification latency (fetch screened payload, apply schema, POST result). | A measured run on realistic synthetic messages through the adapter. Only the 63–78 s trivial-task numbers exist (`P0-TEST.md`). |
| U-A2 | Existence, host, auth, redaction, retention, and isolation of the dedicated CRM data-plane adapter. | An adapter spec / deployed endpoint / connector doc. Currently a requirement list only (`interface.md` §2.3, U10). |
| U-A3 | Autonomous claim/report POSTs on the Bridge's own connector/host (P1 T0). | Running T0 per `P1-SPEC-FINAL.md` §16 after the Bridge is deployed. The sandbox proof (list A5) does not transfer to a new host — a call to an unlisted host is refused (`custom-connector-setup/SKILL.md`). |
| U-A4 | Whether creating/enabling a hook or cron produces an approval card, and of what kind. | A hook/cron tool doc stating the rule, or an owner approval record for a hook/cron creation. No hook/cron entry appears in the `permissions.history` readout returned in this session (8 entries, 11:21–22:09 UTC) — absence from that readout is not proof. (Confirms `interface.md` U18.) |
| U-A5 | Whether ChatGPT / Dot are woken by a Gmail result, and how fast (P0.3 outcome). | Owner-observed outcome of the P0.3 probes (`P1-SPEC-FINAL.md` §0.2 item 9, §16 T11–T12). Still owner-observed, not yet known. (Confirms `interface.md` U8.) |
| U-A6 | Gmail lasting-allow portability (EU card exception; other recipients/accounts). | The owner's account status vs the EU clause (Gmail connector doc), or a fresh test on another recipient. Proven only for `vvetrov41@gmail.com` on 6 Dec 2026. (Confirms `interface.md` U13.) |
| U-A7 | Whether unauthenticated GitHub 304 (conditional) responses count against the 60/hour budget. | GitHub Docs on conditional requests, or a measured header check. `P1-SPEC-FINAL.md` §11 asserts they count; not independently confirmed. The 15-min cadence (4/hour) is safe under either reading. |
| U-A8 | Target of the 22:09:39 UTC "Site always allowed" approval, and why the live Gmail Send grant carries `created_at_ms` 22:09:39 UTC rather than 13:24:10 as `P0-TEST.md` states. | The unavailable command behind approval `connector-attempt-061aea1e…`; or a permission-record history showing grant re-creation. The lasting allow itself is unaffected (proven by the card-free test-2 send). See `polling-autonomy.md` §4.4. |
| U-A9 | GitHub MCP numeric rate limit for Muse's connector reads (as opposed to the public unauthenticated REST 60/hour). | A documented limit in the GitHub connector doc or a measured limit. Only an observed 429 on 6 Dec 2026 exists (`interface.md` §4, U4). |

---

*End of autonomy lists. No files besides this one and
`polling-autonomy.md` were created or modified by this stream; no
permissions were requested; no GitHub writes were made.*
