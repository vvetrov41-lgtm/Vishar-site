# Clef contiguous terminal-pair evidence — draft, not an activation

At canonical 5fa56574, the existing clef_reply_turns returns only proven rows
plus the current message, and marks incomplete if another of up to five rows
is unproven/truncated. The last returned studio turn is therefore **not** proof
that it directly preceded the client reply. The actual reserve and record RPC
also keep incomplete-context closure on hold.

The original v4.2 draft SQL retained the existing reserve signature, admission, budget,
watermark, expiry, ledger and ACL, adding only a private boolean. It examines
the latest **raw** three rows in the exact conversation, requiring the current
event as uniquely newest, a strictly earlier proven sent studio text as its
immediate predecessor, no timestamp tie at that predecessor, identical
immutable account fingerprints and exact artist/client/conversation/channel/
integration tuple. Any intervening reaction, attachment, failed or unproven
message, later row, other account, clipped text or timestamp ambiguity denies
the fact. No backfill or identity/text disclosure; do not send the fact to a model.

This original v4.2 fact alone could not close a dialogue. The v4.2 Worker did not consume it for closure, and record RPC was unchanged. Current server evidence only
says that *some* future session for the artist/client is confirmed; it does
not bind the artist's stated slot to a specific session. A future closure
candidate needs exact booked-slot evidence (or an independently proven
unambiguous booking context), no outstanding deposit/payment request, pending
booking, studio promise or open follow-up, and strict courtesy-only current
text. Recheck all facts and terminal-pair at the exact record boundary;
otherwise keep review. Do not relax the incomplete-context hold globally,
infer payment, suppress an existing request or revise old evidence.

Before mounting the SQL: isolated fixture of an exact two-turn same-account
pair with older unproven history (true), then immediately preceding unproven,
other account, intervening reaction/audio/failed outbound, later row, equal
timestamp, wrong artist/client/route and truncated studio text (all false).
Check private helper ACL and unchanged exact reservation scope, generate
manifest then reserve a new migration slot. No SQL executed for the v4.2 draft.

The separate v4.2-attention Worker source addresses clear positive asks and
payment notifications without any closure changes or model threshold changes.
Shadow only; no paid call, no replay or auto-hide.

## V4.3 source-only exact terminal-booking exception

The revised draft `candidate.sql` adds a private strict closure fact, not an
activated disposition. Only the latest two raw, consecutive, attachment-free
text turns with matching immutable account evidence qualify. The whole studio
message must be explicit positive booking confirmation containing an ordinal
and exact 12-hour clock time. The ordinal binds to the first occurrence on or
after the studio message's London-local day, within 31 days, and the clock must
match the unique future confirmed session exactly. The artist's authoritative
timezone must be Europe/London; daytime only avoids ambiguous DST hours. The
whole client turn must be a narrow courtesy/reciprocal greeting/see-you-then
sequence, optionally a trailing thumbs-up; questions, additional detail,
healing ambiguity and unrecognized variants remain review. Pending booking,
project or enquiry deposit, payment request or follow-up deny closure. This
proof does not infer funds received or new appointment facts from text alone.
The unique confirmed session must bind to its own active unarchived project;
any unrelated unarchived draft/active/on_hold project or nonterminal enquiry
blocks the fact.

The additive fact stays local to the Worker, not in model state. Only authoritative DB-claim incomplete older-context (never model request
clipping alone), known-client, confirmed-booking shadow candidates with the
proof and no contradictory positive model classification can become
`no_reply_needed/no_new_enquiry` via the server rule. Record RPC independently
rechecks exact current event and proof, accepting only the new contract with
both server-rule statuses. Existing reservation/record signatures, ACL, budget,
lease, writer and auto-hide are unchanged. No mount, migration slot, provider
call, real sample, activation or production change.

`fixture.sql` is one disposable canonical PG17 fixture (pure date/time, exact
own synthetic raw pair with older unproven turn, deposit/second booking/raw
reaction denial, private ACL); source only until the approved isolated DB route
is available. A physical database fixture run was unavailable in this session
(Docker socket permission denied, no native psql). No retry or bypass.

### Canonical mount preparation (504, source only)
Exact reviewed draft copied without changes to
`20270101200700_clef_terminal_booking_shadow.sql`; canonical disposable test
`436_clef_terminal_booking_shadow.sql` runs only after migrations. The 503→504
lineage guard and existing role fixture are extended narrowly. The base
manifest (1353 functions) is intentionally unchanged in this preparation
commit: actual normal canonical PG17 CI must supply the exact 3 new and 2
changed function hashes before the manifest pin commit. Never invent hashes or
skip the existing manifest comparison. No merge/deploy/activation until the
actual generated manifest is pinned, ordinary CI and pgTAP prove the exact
mounted migration, and separate protected owner release is authorized.
