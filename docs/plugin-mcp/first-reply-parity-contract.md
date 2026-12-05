# T061: first-reply evidence boundary

Baseline: `61fbb5d27f1c50af278d78e3884db5a4d3c087fa`. This checkpoint adds a non-exposure regression, not a route, grant, deployed operation, or new approval.

| Fact | Existing CRM authority | What an operator may conclude |
| --- | --- | --- |
| First reply evidence | `get_enquiry_reply_state(uuid)`: authenticated actor, enquiry's artist, `view_enquiries` | Whether the enquiry has qualifying evidence; first observed time/source when known. A failed or denied read is unknown, not unanswered. |
| Outside-CRM attestation | `set_enquiry_reply_outside_crm(uuid,text,boolean)`: separate mutation, `manage_enquiries` | A staff-recorded external reply may count as answered without a first-reply timestamp. Do not manufacture one or send a message. |
| Latest inbound needs a reply | Existing scoped conversation facts, not first-reply evidence | Do not use even a confirmed first reply to dismiss a later inbound message. |

The inventory currently groups the two SQL contracts under the unresolved attestation row. Neither is projected into Unified GPT or the current Plugin registry. Communications and CRM Core are already at the 25-operation planning target, including the outstanding candidates; do not enlarge an existing schema merely to classify the read. Use the existing domain review to choose placement before implementing exposure.

For a later additive read, require the selected server-side artist and `view_enquiries`; do not accept artist/provider IDs or grant an attestation mutation as a side effect. Missing and out-of-context enquiries should not be distinguishable to an unauthorized caller. Return only the reply-state summary from the approved enquiry, never message bodies or credentials. Validate a known first reply, a known unanswered case, external attestation without a timestamp, partial/denied data, and a later outstanding inbound. Recheck the imported schemas and installed connector separately before claiming parity. The legacy operator APIs stay unchanged.
