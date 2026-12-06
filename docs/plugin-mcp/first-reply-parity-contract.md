# T061: first-reply evidence boundary

Baseline: `61fbb5d27f1c50af278d78e3884db5a4d3c087fa`. This checkpoint adds a non-exposure regression, not a route, grant, deployed operation, or new approval.

| Fact | Existing CRM authority | What an operator may conclude |
| --- | --- | --- |
| First reply evidence | `get_enquiry_reply_state(uuid)`: authenticated actor, enquiry's artist, `view_enquiries` | Whether the enquiry has qualifying evidence; first observed time/source when known. A failed or denied read is unknown, not unanswered. |
| Outside-CRM attestation | `set_enquiry_reply_outside_crm(uuid,text,boolean)`: separate mutation, `manage_enquiries` | A staff-recorded external reply may count as answered without a first-reply timestamp. Do not manufacture one or send a message. |
| Latest inbound needs a reply | Existing scoped conversation facts, not first-reply evidence | Do not use even a confirmed first reply to dismiss a later inbound message. |

The inventory currently groups the two SQL contracts under the unresolved attestation row. Neither is projected into Unified GPT or the current Plugin registry. Communications and CRM Core are already at the 25-operation planning target, including the outstanding candidates; do not enlarge an existing schema merely to classify the read. Use the existing domain review to choose placement before implementing exposure.

For a later additive read, require the selected server-side artist and `view_enquiries`; do not accept artist/provider IDs or grant an attestation mutation as a side effect. Missing and out-of-context enquiries should not be distinguishable to an unauthorized caller. Return only the reply-state summary from the approved enquiry, never message bodies or credentials. Validate a known first reply, a known unanswered case, external attestation without a timestamp, partial/denied data, and a later outstanding inbound. Recheck the imported schemas and installed connector separately before claiming parity. The legacy operator APIs stay unchanged.

## Scoped read candidate

Choose Projects (18 planned operations at the canonical baseline, 19 after the separate filtered history candidate, 20 with this read; target 25). The read concerns the lifecycle evidence of one enquiry, not sending or attesting a communication. Keep CRM Core and Communications at their existing limits.

Proposed GET /v1/enquiries/{enquiry_id}/reply-state, operation getEnquiryReplyState, calls a new named read-only wrapper gpt_get_enquiry_reply_state(uuid). The wrapper first uses the existing require_gpt_enquiry_context() (registered OAuth client, can_read_enquiries ceiling, active Artist membership and view_enquiries); then checks enquiry id, selected Artist and complete intake using the same predicate as gpt_get_enquiry. Both foreign and absent/incomplete records return the identical 23503 refusal. Delegate summary to public.get_enquiry_reply_state, which rechecks view_enquiries. Never call the mutation or expose provider bodies. Ordinary CRM tokens must not call the GPT wrapper. No new capabilities or grants to anonymous/service roles.

The 55 rollback-only assertions passed on the disposable candidate. Promoted to CLI-allocated migration `20261206014137_gpt_enquiry_reply_state.sql` for installed-local-database verification. The existing non-exposure test remains until the separately reviewed API/schema change. Do not merge this migration until filtered history `20261205230516` is confirmed live; no additional production pending migration during that release. Validate using the canonical first-reply evidence fixture plus scoped caller tests. The read is evidence of the first reply, never the decision that a later inbound needs no action. No production installation.
