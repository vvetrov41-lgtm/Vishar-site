# Next-action authority: delivery plan

Status: plan only. Nothing here is authorised to run. Each slice needs its own
approval, PR, exact-head review and CI.

## Rules for every slice

- One slice per PR, from the then-current head of
  `agent/platform-telegram-self-service`.
- A migration version must be newer than every migration on the base. At this
  revision the latest is `20261228210000`; choose the version when the slice starts.
- New functions are `security definer` with a fixed `search_path`, and
  `revoke all ... from public, anon, authenticated, service_role` before any grant.
- Internal functions stay in `crm_private` without grants. New tables enable RLS,
  have no policies and no direct grants.
- Existing functions are not replaced before S6.
- Rollback is a flag first, then a forward migration. Applied migrations are never
  edited or removed.
- Production schema goes only through the protected release workflows.

## Slices

| Slice | Contents | Database | Visible change |
|---|---|---|---|
| S0 | This documentation | none | none |
| S1 | Rule table as a pure SQL function over synthetic facts, plus the acceptance matrix as fixtures in the test suite | none in production | none |
| S2 | Resolver over real rows | migration 1 | none |
| S3 | Owner-only comparison with Today | migration 2 | none; read by the owner on request |
| S4 | Append-only overrides | migration 3 | none until S5 |
| S5 | Admin display behind a flag, beside Today | Admin only | only for admitted artists |
| S6 | Point Today, Telegram and the enquiry page to the resolver and retire duplicates | migration 4+ | yes, separate owner decision |

### S1: contract

- Input: a set of typed facts. Output: obligations and the primary one.
- Facts carry their evidence: reply origin, recorded seen messages, receipt time,
  attestation, turn record, agreement version. Missing evidence is a value, not a
  default.
- Covers every row of the acceptance matrix that does not need storage. Override
  facts are supplied as synthetic input.
- **Exit:** all fixtures pass; each rule has a positive and a negative case; removing
  any one piece of evidence never closes a message or makes a unit ready; random
  input order gives the same `decision_version`.

### S2: resolver

- `crm_private.next_action_admission`: one row, `shadow_enabled`,
  `overrides_enabled`, `display_enabled`, all `false`, with constraints
  `overrides => shadow` and `display => overrides`.
- `crm_private.next_action_facts(artist)` collects facts per unit;
  `crm_private.resolve_next_actions(artist)` applies the S1 rules.
- Calls the reused functions within the limits in the spec. It reads `not_crm`
  conversations and messages before the latest reply itself, because
  `resolve_conversation_attention` leaves both out.
- Evidence that is not stored yet (seen messages, turn, agreement) is read as
  absent. S2 adds no columns for it.
- Reads conversations as a set, as
  `20261128194714` does, not one query per row.
- **ACL:** no grants. **Rollback:** nothing calls it; drop it in a later migration.
- **Exit:** pgTAP on the installed schema, including tenant isolation; plan and
  timing on a synthetic volume at least as large as production; the slice does not
  proceed if a read exceeds the current pulse's own time by more than half.

### S3: shadow comparison

- `public.get_next_action_shadow_report(artist)`: requires an authenticated owner
  with access to the artist, and `shadow_enabled`. Granted to `authenticated` only.
- Returns counts by Today kind, state and rule code. An owner may request unit ids
  for one difference class; never names, text or amounts.
- Read-only. No schedule, job or stored report.
- Classes: `same`, `split` (one row became several units), `added`, `reordered`,
  `lost` (Today has a row, the resolver has no obligation).
- `needs_review` is split by rule code, so missing evidence (`answer_unproven`,
  `next_step_unknown`, `agreement_unproven`) is not confused with a rule error.
- `personal_new_signal` is counted on its own: Today shows none of these.
- Clef agreement is a separate count and appears only if evidence already exists.
- **Rollback:** `shadow_enabled = false`.
- **Exit is evidence, not a waiting period:**
  - zero unexplained `lost` and zero `no_rule`;
  - tenant isolation proven by denial tests, and no cross-artist result;
  - every rule seen on real cases, or listed as not seen and covered by a fixture;
  - each `split`, `added` and `reordered` class reviewed on examples;
  - the owner accepts the size of the "To confirm" group.

  Fourteen days is only an illustration. The period may be shorter if the evidence
  is complete, and longer if it is not. A rule change restarts the affected classes.

### S4: overrides

- `crm_private.next_action_overrides`, append-only by trigger. Unit columns are
  separate nullable foreign keys with an "exactly one" check, plus an artist
  consistency check. Unique `(artist, unit, sequence)` and `(author, request_key)`.
- `public.record_next_action_override(...)` with `decision_version` and request
  key. Requires artist access and `manage_notifications`, the capability current
  acknowledgements use. `confirm_agreement` is owner only. `no_contact` and
  `bind_unit` need an owner decision on capability.
- Attestation stores the exact message ids, not a time. The server refuses it if a
  newer message changed the version.
- `public.get_next_action_history(unit)`: same artist access.
- Existing `attention_acknowledgements` stay authoritative for Today and are read,
  not copied. Nothing is written to both.
- The client deletion path is extended in the same migration.
- **Rollback:** `overrides_enabled = false` stops writes and makes the resolver
  ignore overrides. Rows are kept.
- **Exit:** concurrency tests I1-I4 with two real sessions; denial tests for anon,
  service role, other artist and missing capability; deletion test.

### S5: display

- A separate view beside Today for admitted artists. Today's list, order, counts,
  acknowledgements and Telegram messages do not change.
- One action can attest an answer and record the next turn. Recording seen messages
  and the next turn at CRM send is a separate, small PR in this slice, with its own
  migration.
- If the read fails, the view says so. It never shows "nothing to do" on error.
- **Rollback:** `display_enabled = false`.
- **Exit:** owner uses it on real work for an agreed period and approves S6.

### S6: one authority

- Order: enquiry page, then Today, then Telegram. One consumer per PR, each with
  its own flag. The old code stays until its replacement is accepted.
- Reminder claims are not moved in this plan. They keep
  `20261227120000` and `unanswered_waiting_since`.
- Then retire `nextEnquiryAction` rules, and the browser fallback becomes an
  explicit "unavailable" state.
- **Rollback:** each flag returns its consumer to the previous source.

## Order of dependencies

```text
S0 -> S1 -> S2 -> S3 -> (owner gate) -> S4 -> S5 -> (owner gate) -> S6
```

S2 depends on the #1639 functions as they are on the base at that time. Recheck
#1755, #1723 (legacy deposit markers) and any new migration first.

## Decisions for the owner

| # | Question | Default in this design |
|---|---|---|
| Q1 | Should `message_unclear` rank above visits and payments? | Yes, because it may be a question |
| Q2 | Which later messages in a `not_crm` chat are routine? | Only recognised thanks, short acknowledgements and reactions; the rest is shown for review |
| Q3 | Who may set `no_contact`? | Owner and booking manager |
| Q4 | Who may record that scope and price are agreed? | Owner only |
| Q5 | Is a wait limit of 366 days right? | Yes, same as current snooze |

## Assumptions to check before S2

1. Which flags and versions are active in production. They were not read.
2. How many conversations belong to clients with several active units. Stored
   links cannot prove an operator chose the enquiry, so each needs one `bind_unit`
   or stays `needs_review`.
3. That a price and scope version can be derived for `confirm_agreement` without a
   new project column. If not, S4 adds one.
4. That a sent date can be tied to the current session version. If not,
   `date_unconfirmed` stays `artist_turn`.
5. How often one client has several active units. That sets the size of `+N` and
   of `needs_review`.
6. That CRM sends can record the messages the author had on screen. Until they do,
   every reply without an attestation is `answer_unproven` (C13).
7. That no lawful deletion path other than client deletion has to reach overrides.
