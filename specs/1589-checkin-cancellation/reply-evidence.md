# Reply-aware suppression evidence contract (candidate)

Separate from manual cancellation. Exact source trace at `09b047e791fcb98eb4e5b0d7abb4830f2f6eb6fc`, live parent `f48fd04b4e5ae5ba648397eb118335e21c552322`. No new provider requests, rule activation, permissions, classifier or live suppression in this increment.

## Existing data and limits

- `0069_communications_core.sql`: `communication_messages` carries artist/conversation/channel, direction, origin, provider message ID and timestamp, and bounded text. Composite conversation/artist FK and unique artist/channel/provider ID exist. Only inbound contact-origin, correctly linked conversations in the same artist/client scope are candidates. A received timestamp must be provider sourced; a local ingest timestamp alone does not establish when the client replied.
- `20260928100000_gmail_client_email_activity.sql`: Gmail activity is metadata (latest timestamp/direction), no body or provider ID. `booking_card_conversation_evidence` intentionally accepts outbound messages, metadata and thread creation, and falls back to local timestamps. It is useful for routing but cannot be reused as wellbeing evidence.
- `20260910230000_crm_agent_contract_compat.sql` and `20261113010000_gmail_background_client_ai.sql`: bounded Gmail excerpts can include direct new inbound text. Background capture validates mailbox identity, client email, scope, provider time and activation window, accepts at most two candidates per selection and retains only five excerpts. Legacy excerpts are not equivalent to the newer capture path; verify persisted provenance and time semantics before using either. A pruned or absent excerpt does not prove no reply. Do not enlarge capture or enable a feature solely for suppression.
- `20261113153028_aftercare_once_per_consecutive_block_20261113.sql`: final completed block anchor determines eligible post-session check-in. `20261115200000_lifecycle_stale_jobs_withdrawn.sql` reconciles and withdraws stale jobs. `20261129230000_activate_clean_whatsapp_client_copy.sql` rechecks block disposition before materialization and in payload validity; `workers/lib/whatsapp-drain.js` uses `service_begin_communication_send` before provider submission. All effective channel-specific dispatch boundaries must be traced before enabling suppression; no claim that one scheduler check covers a later inbound reply.

## Candidate policy (off by default)

Only an explicit, unambiguous positive update about the current tattoo healing/wellbeing is a candidate for automatic suppression. A concern, mixed positive/negative statement, quoted earlier text, generic thanks, unrelated scheduling question, attachment-only or unclear update requires normal handling or a human decision. This is a message-routing decision, not clinical assessment. Preserve existing attention/triage pathways and manual cancellation for concerns. Do not send automatic replies. No paid model dependency.

A positive classification alone is not authorization. Require the existing server-derived artist/client/session/occurrence, purpose `post_session_checkin`, canonical completed final session, verified linked inbound origin, provider ID and provider event time strictly after the actual relevant final session end and before dispatch, no newer relevant session, and current trusted observation at the final cancellable boundary. Reject missing/ambiguous identity, body/provenance, unknown/stale revision, late evidence and conflicts. A duplicate provider event cannot create a second occurrence decision. Other lifecycle purposes remain untouched. If evidence is incomplete or a source is unavailable, do not silently suppress on that basis. The rule must not claim successful delivery cancellation after provider intent; preserve too-late/unknown semantics.

Persist only minimal internal evidence identifiers, stable reason code, classification/version and relevant occurrence revision under existing retention and access policy. Do not put client text, provider identifiers, contact details or medical interpretations into public logs. Server resolves evidence, not an arbitrary client-submitted text or timestamp. Revalidate identity, timing, latest relevant session, evidence availability and occurrence eligibility with the existing dispatch/cancel serialization. Retention/ingestion freshness must be reviewed per channel. The CRM must display manual cancellation separately from reply-aware skipping.

## Synthetic verification cases

| Case | Expected |
| --- | --- |
| Linked contact says the current tattoo is healing well after final completed session | Candidate, only if current evidence and dispatch gates pass |
| Generic thanks or a message about booking | Keep scheduled |
| Positive statement quoting an old reply, unrelated body, missing provider time, metadata only | Keep scheduled |
| Concern or mixed update | Keep existing human follow-up visible; no automatic suppression |
| Reply after earlier session before final completed day or before new session | Keep scheduled |
| Unmatched conversation, wrong artist/client, stale binding, forged client evidence | Refuse |
| Duplicate inbound provider event | At most one durable occurrence decision |
| Reply between scheduler materialization and provider send intent | Recheck at final cancellable boundary |
| Send intent already recorded or provider outcome unknown | No false cancellation |
| Other message purpose, including aftercare | Unchanged |

The model and implementation still need classifier validation with synthetic examples, per-channel provenance/retention trace, installed SQL/Worker tests, independent review and explicit rollout gate. No automatic policy is enabled by this document.
