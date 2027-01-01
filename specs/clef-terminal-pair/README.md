# Clef contiguous terminal-pair evidence — draft, not an activation

At canonical 5fa56574, the existing clef_reply_turns returns only proven rows
plus the current message, and marks incomplete if another of up to five rows
is unproven/truncated. The last returned studio turn is therefore **not** proof
that it directly preceded the client reply. The actual reserve and record RPC
also keep incomplete-context closure on hold.

The draft SQL retains the existing reserve signature, admission, budget,
watermark, expiry, ledger and ACL, adding only a private boolean. It examines
the latest **raw** three rows in the exact conversation, requiring the current
event as uniquely newest, a strictly earlier proven sent studio text as its
immediate predecessor, no timestamp tie at that predecessor, identical
immutable account fingerprints and exact artist/client/conversation/channel/
integration tuple. Any intervening reaction, attachment, failed or unproven
message, later row, other account, clipped text or timestamp ambiguity denies
the fact. No backfill or identity/text disclosure; do not send the fact to a model.

This fact alone cannot close a dialogue. The current Worker **does not consume
it for closure**, and record RPC stays unchanged. Current server evidence only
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
manifest then reserve a new migration slot. No SQL executed for this draft.

The separate v4.2-attention Worker source addresses clear positive asks and
payment notifications without any closure changes or model threshold changes.
Shadow only; no paid call, no replay or auto-hide.
