# Per-occurrence lifecycle control (#1589)
Status: draft; owner request recorded in issue #1589. No production activation authorized by this specification.

## User stories
S1 (P1): As an authorized artist I can see a scheduled communication for a specific session, with purpose, planned send time, channel and delivery state, and cancel just that occurrence in the client/session card or Today, or via the CRM plugin.
S2 (P2): As an artist I want a redundant 24-hour wellbeing check skipped when a verified message from the same client reports post-session wellbeing before dispatch.
S3 (P1): As an artist I can distinguish cancelled, skipped, sent and uncertain delivery outcomes and see why; a client reporting a concern remains actionable.

## Requirements
R1. Server resolves artist, client, session, purpose and occurrence identity from trusted records. Read and cancel require existing appropriate capabilities and ownership; never expose another artist's existence or message content.
R2. Only an eligible unsent occurrence can be cancelled. Explicit confirmation, optional reason, actor/time audit, idempotent replay. No global toggle, appointment cancellation, or changes to other occurrences. Display scheduled items and final outcomes consistently.
R3. Serialize cancellation with dispatch authorization at the existing durable delivery boundary. If provider submission may have started, reject cancellation as too late or unknown; never claim delivery was stopped. Unknown provider outcome cannot be retried blindly.
R4. Cancellation/suppression survives scheduler materialization, rescheduling of the same logical occurrence, restart and retry. Future sessions remain independent. Preserve current actual-end timing and consecutive-day final-session semantics.
R5. Automatic suppression applies only to post_session_checkin. Require verified inbound author/client linkage, same artist, explicit wellbeing/healing update after the applicable last session finish and before dispatch; account for newer sessions, duplicate provider events and ambiguous links. Unrelated/ambiguous/stale/incomplete evidence does not silently suppress. Use existing inbound data and classification mechanisms if suitable; no new paid provider.
R6. Client concern remains visible for human attention; no medical judgement, automatic reassurance or automatic outbound reply. Do not suppress aftercare instructions, consultations, reminders or payment messages.
R7. UI and plugin use one server-authoritative cancellation contract. Show a distinct unknown/too-late outcome, not a success toast. Reason codes are stable and safe; no raw message bodies in logs or public artifacts.
R8. Keep existing artist isolation, provider routing, release gates and default behavior. Automatic suppression is separately gated and off until authorized, verified rollout.

## Acceptance scenarios
A1 pending job cancellation, repeated cancel, scheduler restart/retry and no outbound attempt for that occurrence.
A2 concurrent cancellation/claim, cancellation after provider boundary, unknown delivery result: only truthful outcomes; no duplicate send.
A3 same-session explicit update vs unrelated greeting, ambiguous link, old update, stale inbox, inbound duplicate and cross-artist message; only verified qualifying update skips.
A4 consecutive sessions use final-day check-in; aftercare for each session unchanged; next session unaffected.
A5 concern still appears for human attention; mobile UI and plugin agree on cancellation and delivery states.
A6 denied capabilities and cross-artist access fail closed; investigate observed permission denial separately rather than granting extra rights.
All examples synthetic. Existing client messages are never reproduced in repository artifacts.
