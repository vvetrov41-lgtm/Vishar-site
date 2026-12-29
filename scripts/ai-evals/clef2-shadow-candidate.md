# Clef 2 reply-state candidate, shadow source, off

The exact approved synthetic benchmark (15 cases, all three models compared on the same cases) found:
- Clef 2: 15/15, no false suppression or false unnecessary reply on 5 closure cases, 3 intended abstentions, p50 181 ms/p95 536 ms, 7615 input tokens/zero output.
- GLM 4.7 Flash: 11/15, three unsafe suppressions (new details, ambiguity, standalone emoji), no abstentions.
- Clef Flash: 5/15 correct, 13 abstentions, no unsafe suppression.
- The actual first Gemma response used a different returned model identity and is not comparable. The current configured Llama alias had no current official REST schema/rate readback; no substitution was made.
- Only 15 synthetic cases, not a production acceptance or validated real-message error rate. No model changes are authorized.

The typed decision contract is a pure module. The synthetic evaluator imports the same literal policy, questions and strict decoder. The Worker now imports it through `workers/lib/ai/clef-reply-shadow.js`, which is off (see below). The existing CRM writer, brief, summary and draft pipeline is unchanged.

## Additive enquiry/request candidate (not measured)

The historical 15-case reply-only benchmark, decoder, questions and reported scores remain byte-for-byte unchanged. A separately versioned proposal returns a six-question plan (the original two reply questions alongside four new independent typed enquiry questions) for one future admitted text request. This combined prompt and enquiry thresholds are **not** validated by the historical result; offline fixtures only test the selection/decoding contract. Future combined-call accuracy and actual cost must be measured separately before rollout.

The new axis distinguishes explicit new enquiries (including existing clients starting a new project), actionable existing-project requests (not a new lead), potential enquiries, clearly routine/non-enquiry and review. Ambiguous, invalid, contradictory or missing evidence produces review; no reply score is re-scored. Verified provider reaction metadata is an upstream fact and does not admit a model call; standalone emoji text is still text. Unknown event kind is review, not a reaction. No decision changes incumbent reply handling, closes messages or creates cards/leads. The source remains default off and only an exact current upstream claim can opt into shadow. The new enquiry output is evidence for a future separate review, not admission, business automation or an instruction to any writer.

The authoritative relationship fact must travel with the exact event/admission in a future request: `new_contact` means a verified identity with no existing client relationship; `known_client` means a verified existing relationship; missing/untrusted relationship is `unknown`. This is not an inference from a greeting or from a missing client record. A simple greeting or general studio/work/location question from a new contact is potential enquiry; an ordinary greeting from a known client is not automatically a new enquiry; a location question for an existing booking is an existing request. Unknown relationship forces enquiry review independently of reply scoring; an unadmitted account/event receives no plan at all.

## Shadow runtime (source only, off)

`processClientStateJobV2` calls `runClefReplyShadow` while the job claim is still held. A call needs all of these: Worker variable `CLEF_REPLY_SHADOW=shadow`, a fresh reading of the shared account's Neuron usage with room left, the reply-writer admission (`writer_since`) and a live pilot admission (see Budget). Evidence lives in `crm_private.clef_reply_shadow_evidence` with its own model and contract; no consumer reads it, and the incumbent brief, `p_provider`, `p_model` and reply mark are unchanged.

A message is eligible only if it is the latest inbound text, at most 2000 characters, bound by this job's writer claim, with the account recorded at ingestion. It is reserved once, before the call. One call, 3 s timeout, no retry or fallback; an invalid or late answer is stored as `unclear` / `review`.

### Context provenance

Provenance is what ingestion recorded for a message: account, and from `20261227170000` on the client, artist, conversation and channel, stamped by the database, never changed and never backfilled. The current message needs all of them to match, or there is no candidate and nothing is spent. Up to four earlier text turns go with it; one that does not match is omitted, never replaced by older history, and the context is marked incomplete. Turns dropped to fit the request size count the same way. With incomplete context a model answer closes nothing: `no_reply_needed` becomes `unclear`, and `no_new_enquiry` or a model-read `existing_request` becomes `review`.

What never qualifies:

- A message that arrived before its conversation was linked to a client. WhatsApp links a number at ingestion only when it matches exactly one client, so an unknown number does not qualify, and neither does an unlinked Instagram contact. Linking later does not change that message.
- Anything received before the migration.
- As context, CRM sends: they record no account, so a conversation the studio answered from the CRM is incomplete.

### Reservation and dispatch

The reservation takes its locks first and reads afterwards: one serialization lock, then share locks on both admission rows and the job until commit. A disable or a lower limit is either already visible or waits for that reservation. It returns `dispatch_within_ms` (at most 2000, never past the lease or the pilot expiry), and the Worker sends nothing after it; the reservation stays spent. This does not make the database and Cloudflare atomic: a call dispatched inside the window can finish after a disable, and its answer is then recorded as `stale`, with no retry.

## Bounded pilot without a usage reading (`20261228120000`, off)

The owner accepts a finite residual instead of a proven account reading, with at most US$0.10 of incremental spend. `CLEF_REPLY_SHADOW='pilot'` skips the headroom guard and reserves through `service_reserve_clef_reply_shadow_residual`: at most 6 attempts ever and 3 per UTC day, 7 days from the first enable, one artist, integration and channel, no spend on refusal. From the first enable only `enabled` can change, and the row cannot be deleted. `'shadow'` keeps the strict guard.

Cost bound. [Clef 2](https://developers.cloudflare.com/workers-ai/models/clef-2/) is $0.24 per M input tokens with a 65,536-token window; Clef models [do not charge for output](https://developers.cloudflare.com/workers-ai/concepts/decision-models/) and truncate the text state to fit. So one attempt reserves 1,430 Neurons (about $0.0157, [pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)) and six are 8,580 (about $0.0944); a seventh would pass $0.10. The response carries `usage.input_tokens`, but nothing documents it as the billed quantity, so nothing is settled downward or refunded, whether the call succeeds, fails or times out. This bounds the shadow only, not the account's bill. The owner's 21-attempt allowance is not reachable without such a receipt and a later review.

Account reader: `accountNeuronReader(env)` runs one static aggregate over `[UTC day start, now)` through the native [Analytics SQL binding](https://developers.cloudflare.com/analytics/sql-api/workers-binding/) (Wrangler 4.145+, pinned 4.153.0). `SUM` is [already sample-weighted](https://developers.cloudflare.com/analytics/sql-api/datasets/). It reports `sampling: 'adaptive'`, `completeThrough: null`, and the strict guard refuses it. Column names come from an account-specific catalog listing, not a public schema. No binding is configured; `clef2-analytics-binding.example.toml` is the unmounted example.

Next owner gate, nothing here is active:

1. Review, then release `20261228120000` through the protected database path (after `20261228060000`; re-check the order against canonical first).
2. A separate reviewed change adds `CLEF_REPLY_SHADOW = "pilot"` to `wrangler.toml` `[vars]`, then the usual Worker release. The pilot needs no analytics binding.
3. One owner-approved activation: writer admission `writer_since`; shadow admission with limits 3 / 4290 / 6 / 8580 and an expiry; residual row scope, `expires_at` (at most 7 days) and `enabled`. No activation workflow exists yet.
4. Stop: set `enabled = false` (or remove the variable).

## Combined six-question batch, contract v1

Source: run separately with the owner's authorisation and reported to this change on 2026-12-28; 15 synthetic cases, no real clients. It was not reproduced here and the raw outputs are not in this repository. It is new evidence about the combined request, and it is not the reply-only #1753 result (15/15), which stays as recorded for that request.

| Measure | Result |
|---|---|
| Reply axis | 13/15; substantive replies 8/8 |
| Enquiry axis | 9/15 |
| Both axes | 8/15 |
| New / existing / potential / routine / review | 3/4, 3/3, 0/4, 1/2, 2/2 |
| Latency p50 / p95 | 204 ms / 404 ms |
| Input tokens | 32,055, about 700 Neurons |

Reply misses: a standalone 👍 text was closed (expected unclear), and a future-project message was left unclear where no reply was expected. All four potential enquiries came back as review, as did a known client's hello. No potential enquiry was called routine.

## What contract v2 changes

- Emoji-only text never yields `no_reply_needed`, and never `no_new_enquiry`: there is no established target for it. Provider reactions are a different, upstream path.
- For a `new_contact`, a message that is only a greeting or only a whereabouts question (optionally after a greeting) is `potential_enquiry`.
- For a `known_client` with a confirmed upcoming session, a message that is only a location or directions question is `existing_request`.
- These are whole-message matches in English and Russian; anything else keeps the model's answer, and a clear `new_enquiry` is never overridden. Unknown relationship stays review.
- The enquiry prompt now says the four answers are alternatives and places vague or future intent under potential. The reply questions are unchanged.

## Budget: blocked, so no call can be made

The requirement is zero spend. Clef 2 costs 21,818 Neurons per million input tokens and the 10,000 free Neurons a day are shared by the whole account; Workers Paid bills everything above them ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)).

**Own spend, bounded in the database.** The serialized request is at most 16,384 bytes, but that is our own bound, not the vendor's. From `20261228120000` one call is reserved as the published 65,536-token context window, 1,430 Neurons (380 before it, a byte estimate). `service_reserve_clef_reply_shadow` takes it before the provider is called, in an append-only ledger with no foreign key: no error, unknown outcome or erase returns it, and one event is reserved once. The pilot admission needs all of a budget name, day and month limits for calls and Neurons (all 0 as installed; at most 5,000 Neurons a day and 155,000 a month) and an expiry no more than 14 days after the last change. Spend is counted across budget names.

**Account usage, HOLD.** `workers/lib/ai/clef-account-usage.js` defines what a reader must return: the account's UTC-day total from an unsampled aggregate, complete to within 60 s. It returns no reader, and no flag or variable can stand in for it. Checked 2026-12-28:

- The [Analytics SQL API](https://developers.cloudflare.com/analytics/sql-api/datasets/) documents no Workers AI dataset. Its catalog is per account and needs a token to list, so one may exist; its event datasets are often adaptively sampled.
- The GraphQL dataset seen for Workers AI (`aiInferenceAdaptiveGroups.totalNeurons`, from a community post, not the documentation) is adaptive, and Cloudflare says [GraphQL analytics are not a billing measure](https://developers.cloudflare.com/analytics/graphql-api/).

For a later, separately approved step: the narrowest grant is read-only Account Analytics, either an API token with only that permission on this account or the [Analytics SQL Worker binding](https://developers.cloudflare.com/analytics/sql-api/workers-binding/). Both can read every analytics dataset of the account, not only Workers AI. First use it to list the catalog; if no unsampled Neuron aggregate with a known completeness time is there, the HOLD stays.

Even with a reader, a reading lags and other traffic runs in parallel, so on Workers Paid it cannot guarantee a zero bill. No paid remainder is approved. Keep the variable unset and the limits at 0 unless the account itself cannot charge (a confirmed Workers Free plan or a hard account-side stop) or the owner approves a residual. Shadow calls would still share the allowance the incumbent writer depends on.

Model usage is not stored. Actual Neurons are read from the Workers AI dashboard, read only.

## Gates and acceptance

1. Release 20261227150000, 160000 and 170000 through the protected database path. Installed, they do nothing. They must land before any later-numbered migration on the base branch, or be renumbered.
2. Resolve the budget blocker above, with a reviewed reader.
3. Verify on the live database that new inbound and echo messages record account, client, artist, conversation and channel, and count how many inbound texts qualify.
4. Admit the writer, then the pilot limits and expiry, then the Worker variable.

Acceptance before any replacement is proposed, measured on recorded shadow rows against the artist's own judgement: zero `no_reply_needed` where a reply was owed, zero `no_new_enquiry` for a new or potential enquiry, the share of `invalid` and `stale`, p95 latency and dashboard Neurons. Count two groups separately, outside those rates: `enquiry_status = 'upstream_unknown'` (relationship not established) and rows still `reserved` (a call was admitted and no response was recorded). Contract v2 (prompt and server rules) has not been measured against the live model; the offline vectors in `clef-reply-enquiry-contract.test.mjs` check decoding and rules only. Report `server_rule` rows separately: they are not model results.

A replacement is a separate reviewed change: only `recorded` + `classified` rows with a matching identity may count; invalid, abstained, stale, missing or timed out never suppresses. Today, reminder and attention switches stay off.

Rollback: unset the variable, or set `daily_call_limit` to 0; both stop new reservations, and a lowered limit makes an in-flight answer stale. Leave the tables. Never delete or edit ledger rows. No data the CRM shows depends on them.

## Context after the bounded pilot (`20261228240000`)

The pilot returned 6 of 6 relationships `unknown` and 4 of 6 contexts incomplete.

- Account identity is a SHA256 of `vishar-provider-account:v1:<channel>:<id>`: the `phone_number_id` or professional account of a verified webhook entry, or the one in the send endpoint. It is private, append-only and never sent to the model or logged. A plain hash of a numeric id hides it from casual reading, not from guessing.
- Context is the newest five non-reaction messages. Only text proven to the current message's account is supplied; an unknown, other-account, cut or media item keeps it incomplete. Older history outside the window does not.
- A send is proven only for the claimed lease while it is live, the claimed artist, client, conversation, channel and key, and a message that ends up holding that exact receipt. An unproven current message states no relationship.
- The old RPC is retried only on PostgREST's 404 `PGRST202`; a failed hash records nothing and changes no send.
- Unstamped paths stay unknown: reactions, applied booking-card taps, Instagram booking quick replies, anything stored before the Worker release. A send whose early echo is unknown or of another account is left unproven.
- `existing_enquiry` is a relationship of its own. The model also gets open booking, deposit and follow-up booleans. A question, an actionable request, or a deferral with something open is not closed whatever the model says.
- Order: apply the migration, then release the Workers. A new Worker against the old database falls back to the old RPCs on `PGRST202` and records no account. The pilot's six calls are used up; another run needs its own admission.

## OFF release of `20261228240000`

Prerequisites, in order: the reviewed source is canonical with exact-head CI green; the photo operator has released the release window; `CRM_PRODUCTION_CLEF_CONTEXT_APPLY_APPROVAL` is unset until the apply.

1. Dry run on `release/private-crm-rc1787-backend-auth-clef-context-dry-run` (`clef_context_only`, `deploy=false`). Pin its run id and SHA in `scripts/private-clef-context-release-dry-run.json` by a reviewed change.
2. Backup on the existing VPS ref with `backup_only` and `clef_context_only`. The receipt is signed with `stage: clef_context` and the 488 ledger.
3. Restore on the owner Mac with `--vps-transfer --stage clef_context`. It checks the 488 ledger and prior manifest, applies only this migration to the RAM-only copy, checks ACL, OFF controls, unchanged row counts and the new manifest, then destroys the copy. The photo STOP rehearsal is not run and production photo is never stopped.
4. Apply on `…-clef-context-apply`. The preflight needs that restored proof; the readback needs 489, unchanged admissions, pilot OFF. On failure keep the additive SQL and the evidence. Never restore over production automatically.

### Workers

Only after the 489 readback. `scripts/clef-context-worker-closure.mjs <base> <head> <wrangler>` (Wrangler 4.153.0 dry runs, base `afa7e7b1`) finds seven production configs with different bytes and no configuration change. Calendar, Gmail and Telegram drain gain only `PGRST202` and three RPC names in shared sets (the script checks that); they are not released.

Do not use the tracked deploy routes: the WhatsApp drain and Instagram routes rewrite secrets, cron or flags, and a TattooAI deploy overwrites live settings. A build from canonical is not used either: WhatsApp and TattooAI live sources are behind or beside it.

`scripts/clef-worker-overlays.mjs` first reproduces each live module byte for byte from its source commit, then applies only what `scripts/clef-overlays/manifest.json` lists, with a SHA-256 before and after each file:

| Worker | Live source | Overlay |
| --- | --- | --- |
| `vishar-whatsapp-webhook-production` | `284ea5f3` | account helper and `whatsapp.js` as approved; transposed hunks for the webhook and RPC allow-list; `PGRST202` |
| `vishar-whatsapp-drain-production` | `f5ec5b36` | account helper, `whatsapp.js`, drain as approved; allow-list and `PGRST202` |
| `vishar-instagram-production` | `afa7e7b1` | the approved files; equals the reviewed build |
| `tattooai` | `3150ea3c` | the two Clef modules and diagnostics as approved; allow-list |

A transposed hunk may add only lines the approved diff adds. TattooAI keeps `CLEF_REPLY_SHADOW=pilot` as live. No model call follows from it: the reservation it uses stays disabled, which the database gate and this operator check before every upload and promotion.

Release, `.github/workflows/private-clef-workers-off.yml`:

1. The apply is pinned in `scripts/private-clef-workers-off-db.json`: run `52549951202`, source `6d93353a`. Merge this by a reviewed change; CI on the canonical head must be green.
2. The owner creates `release/private-crm-rc1787-backend-auth-clef-workers-off` at that head. This runs no release.
3. The owner pushes one commit with the same tree whose whole message is the line `marker()` builds: canonical SHA, approved `46589f03`, database SHA and run, overlay manifest digest.
4. The operator checks the DB run, the live 489 state and the prior versions, uploads all four with `deploy=false` and every binding inherited, and verifies them without traffic. Before each promotion it first rechecks the promoted Workers and both versions, then re-reads source, CI, database, deployment and settings, and sends nothing if those last reads are older than 30 seconds.
5. On failure it restores only promotions it confirmed and still finds as it left them, and sends every deployment with `force=false`, and owns one only when the returned id, read back by that id, is exactly the requested version at 100%. A rollback counts only when the live deployment id is that owned one. `FOREIGN deployment` means someone else already put the prior version back. `UNKNOWN state` means a lost reply or another change. Neither is overwritten: check traffic by hand.

Limits. The API never returns secret values, so their identity rests on inheritance from the exact prior version. A stopped run can leave an unpromoted version as the latest one; the operator then refuses to run again until the pins are reviewed. After an API promotion the TattooAI release workflow sees a non-Wrangler last deploy and needs that transition audited before its next release. No request is sent to a Worker, so behaviour is not exercised. The database is never rolled back.

## Separate 3-attempt trial (`20261229120000`, source only)

The consumed pilot stays as it is: 6 reservations, 8,580 Neurons, never reset. The trial has its own admission,
attempt table and RPCs, and is disabled as installed.

| Bound | Value |
| --- | --- |
| Attempts | 3 in the trial's whole life, one per message; a message of the old pilot never counts again |
| Window | 48 hours from the one enable, stamped by the database; STOP is final |
| Scope | one artist, one enabled Instagram integration. WhatsApp is refused |
| Neurons | 1,430 reserved per attempt, 4,290 at most (about US$0.047 at US$0.011 per 1,000, 2026-12-28) |
| Account | pinned by the recorded fingerprint and checked against the account id the integration is configured with, on every spend and record; a disabled integration or another account refuses before spend |
| Eligibility | received after the enable, exact live job and claim, and the newest turn sent is that message, readable and proven on the pinned account |
| Result | observation only; an unknown relationship or incomplete context never closes. An answer after STOP, expiry, rebind, lease or context change is `stale`, with no decision |

The bound is on this trial. The account is on Workers Paid, shared, and its usage figure lags, so zero spend
cannot be promised. A STOP does not recall a call already dispatched (window at most 2 s).

Watch it, as the database owner: `select crm_private.clef_reply_trial_report();` (counts only: source messages
with an account, answers by eligibility, decisions; no identifiers or text).

Next gates, each separate and none granted by merging this:

1. Protected release of migration `20261229120000`, admission disabled (needs its own exact-SHA gate).
2. Protected TattooAI Worker release from that source. The live Worker's RPC allow-list has no trial names, so
   `CLEF_REPLY_SHADOW=trial` needs this release; until then the live `pilot` mode finds its admission off.
3. Owner approval of a new budget: 3 attempts, 4,290 Neurons, the artist, integration and channel. At least one
   message with recorded account evidence must exist for that integration first.
4. Enable, one update, by the protected operator:
   `update crm_private.clef_reply_trial_admission set enabled = true, artist_id = …, integration_key = …,
   channel = 'instagram', account_fingerprint = …;` The fingerprint is copied from that evidence inside the statement, never typed from an
   account id or shown in a log.
5. STOP at any time: `update crm_private.clef_reply_trial_admission set enabled = false;`

Decision rules (`clef-reply-enquiry.2026-12-29-v4`, deterministic, towards attention only):

- a first contact's greeting or location question is `potential_enquiry` and `reply_required`; without proven
  provenance it stays unknown and visible;
- with an open enquiry, or a known client's booking or deposit on file, an explicit question about date, booking,
  payment, address, parking or design is `existing_request`; a new piece is left to the model;
- reactions are not text: the trial accepts only text, so a reaction costs no call and closes nothing.

One historical run of 10 anonymised Clef 2 v3 calls (not repeated): raw reply 9/10, raw enquiry 4/10 with six
reviews and no false routine; after the guards 8/10 and 1/10, because provenance was missing and context incomplete.
26,411 input tokens, estimated US$0.00634. The v4 rules have synthetic fixtures only; no model was called for them.

Open gaps, none closed by this source:

- WhatsApp: needs an authoritative current account id per integration (nothing in the database names one; the
  Worker that runs the trial does not hold the WhatsApp route). Instagram first is temporary.
- First contact with an unknown relationship: the database has no separate positive first-contact signal. The only
  one is `new_contact` (proven current message and no prior records); anything else stays unknown and visible.
- Reactions need no change here: a WhatsApp reaction without an exact target writes nothing
  (`reaction_unbound`), Instagram reaction events are not stored, and no stored reaction is AI context. Closure
  stays with the existing exact-own-target rule.
