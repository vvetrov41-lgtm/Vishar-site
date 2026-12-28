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
- Covers every row of the acceptance matrix that does not need storage.
- **Exit:** all fixtures pass; each rule has a positive and a negative case; random
  input order gives the same `decision_version`.

### S2: resolver

- `crm_private.next_action_admission`: one row, `shadow_enabled`,
  `overrides_enabled`, `display_enabled`, all `false`, with constraints
  `overrides => shadow` and `display => overrides`.
- `crm_private.next_action_facts(artist)` collects facts per unit;
  `crm_private.resolve_next_actions(artist)` applies the S1 rules.
- Calls the reused functions listed in the spec. Reads conversations as a set, as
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
- Clef agreement is a separate count and appears only if evidence already exists.
- **Rollback:** `shadow_enabled = false`.
- **Exit, proposed for the owner to confirm:** 14 consecutive days; zero
  unexplained `lost`; zero `no_rule`; every `split` and `added` class reviewed on
  examples; the `needs_review` share accepted by the owner; no cross-artist result.

### S4: overrides

- `crm_private.next_action_overrides`, append-only by trigger. Unit columns are
  separate nullable foreign keys with an "exactly one" check, plus an artist
  consistency check. Unique `(artist, unit, sequence)` and `(author, request_key)`.
- `public.record_next_action_override(...)` with `decision_version` and request
  key. Requires artist access and `manage_notifications`, the capability current
  acknowledgements use. `no_contact` and `bind_unit` need an owner decision on
  capability.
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
| Q2 | Should a new message bring back a `not_crm` conversation? | No, as now; only the count is shown |
| Q3 | Who may set `no_contact`? | Owner and booking manager |
| Q4 | When is a project "agreed" and ready for a deposit request? | Enquiry `accepted`, or a project exists |
| Q5 | Is a wait limit of 366 days right? | Yes, same as current snooze |

## Assumptions to check before S2

1. Which flags and versions are active in production. They were not read.
2. How many conversations belong to clients with several active units. Stored
   links cannot prove an operator chose the enquiry, so each needs one `bind_unit`
   or stays `needs_review`.
3. That a sent date can be tied to the current session version. If not,
   `date_unconfirmed` stays `artist_turn`.
4. How often one client has several active units. That sets the size of `+N` and
   of `needs_review`.
5. That CRM sends can carry the last message the author had on screen. Until they
   do, C6 falls back to time order and cannot pass.
6. That no lawful deletion path other than client deletion has to reach overrides.
