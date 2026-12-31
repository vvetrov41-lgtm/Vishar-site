# Next-action authority: S1 contract

Implements slice S1 of ADR 0008 as reviewed at
`364d5aae91d1ec7cc023299b12399446e9642261` (`claude/crm-next-action-adr`:
`docs/crm/adr/0008-deterministic-next-action-authority.md`,
`specs/next-action-authority/{spec,plan,tasks}.md`).

The rules are pure SQL in `pg_temp`, inside
`supabase/tests/425_next_action_rules_s1.sql`. The file rolls back. It adds no
migration, installed function, grant or caller.

```bash
CRM_TEST_FILES=$PWD/supabase/tests/425_next_action_rules_s1.sql bash scripts/run-crm-db-tests.sh
```

## Call

`pg_temp.na_resolve(facts jsonb, p_now timestamptz) returns jsonb`

The fact types are the `pg_temp.na_*` composite types at the top of the file.
No field carries message text or contact details; deposit amount is read only to
tell "not requested" (null) from "waived" (0) and is never returned.

Refused with an error: unknown collection or field, duplicate identity, a
reference that does not resolve within the same artist, a record with no target,
two projects for one enquiry. `seen_ids`, attested and settled ids must name
exactly one message or enquiry of the same artist and the same client (or, for an
unknown sender, the same conversation).

## Exact targets

A message carries `integration_key`, `provider_account` and `channel` **as it was
received**; S2 must not fill them from the conversation row. A reaction closes
only when its own three values and `conversation_id` match the message, and the
conversation still has that identity and is fresh. A CRM `seen_ids` record needs
the same of both messages. Otherwise the message stays open with
`missing = account_binding`. An attestation closes only on the message's
conversation or current unit; a booking settlement names `enquiry_id` or
`project_id` and closes only on that unit.

A recognised closing or short agreement closes itself only on such a bound
message. A short agreement also needs the latest studio message before it in the
same conversation to carry the same three values.

**Open S2 gap.** The existing Today acknowledgement is unchanged: it closes by
conversation and `observed_at`, without account identity, so after a rebind it can
still close a message received on the earlier account. Operator attestation also
stays identity-independent: it names exact message ids.

Output: `units[]` (`primary`, every surviving `obligations[]`, `candidates`,
`restricted`, `decision_version`, `valid_until`) and `rows[]` (one per artist and
client; one per unknown conversation). Each obligation names its basis, evidence
kind and, where proof is absent, `missing[]`.

`model_verdicts` is accepted and never read.

Rule set `next-action-s1.2`: when a unit is `on_hold` and its only other
obligation is `agreement_unproven`, the hold is primary (the review drops to rank
89, stays listed, and the row waits). Any other obligation keeps the table order.

## What S2 must supply

| Fact | Source |
|---|---|
| `has_question`, `closing` | message text; `closing` = `crm_private.is_closing_message` |
| `short_ack` | the existing 24-hour short-acknowledgement rule |
| `bare_agreement` | a fixed agreement-word list; **not yet a SQL function** |
| message and reaction identity | captured at receipt; unknown is NULL |
| `seen_ids`, turn records, scope/price versions | not stored yet: send NULL |
| `source_state` | `ok` only when positively fresh |
| `finance_access`, override `author_role` | the caller's verified capabilities |

## Where S1 differs from the ADR

Each needs a decision before S2.

1. **Studio promise.** The Supersession section ends any turn decision on a new
   message; rule 72 ends `studio_owes` only by a mark or a new turn decision. S1
   follows rule 72: a new question is added beside the promise.
2. **Snooze.** Supersession ends a snooze on any new message; matrix C9 keeps a
   snoozed deposit. S1 ends a snooze only when it was set on a message.
3. **Client unit.** A follow-up or email naming only a client sits on an extra
   `client:<id>` unit. The unit table has none.
4. **`reviewing` enquiries** still owe the form answer (`answer_unproven`, or
   `first_reply` with no known reply), because any outbound sets that status.
5. **Unknown intake flag** keeps the form open.
6. **`source_stale`** has no rank in the table; S1 uses 62.
7. **Sort** has no consequence tier: no fact carries it.
8. **Booking evidence** is stricter than `attention_confirm_booking_ready`: a
   `paid` flag needs a receipt. An accepted date without deposit evidence shows
   as `date_unconfirmed` with `missing = deposit_evidence`.
9. **Contradictory deposit records** withhold all deposit-derived readiness.
10. **`set_turn`** is a turn record with `override_seq`, so `revoke` reaches it.
11. **Gmail** messages always stay on the Gmail unit.
12. **`restricted`** is true whenever finance access is absent, whether or not
    anything was omitted.

Kept literally, but worth a look: `agreement_unproven` (61) outranks `on_hold`
(88) on a paused project.

## Not covered by S1

H2, I1-I3 and J5 need storage, access control or runtime. I5 (title edit) has no
fact, so it cannot end an override. Capability checks beyond owner-only
`confirm_agreement` belong to S4.
