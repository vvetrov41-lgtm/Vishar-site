# S3: next-action facts interface (candidate, not installed)

`crm_private.next_action_facts(p_artist_id uuid, p_unit_kind text, p_unit_id uuid)
returns jsonb`. The source is the block between `BEGIN proposed migration` and
`END proposed migration` in `supabase/tests/425_next_action_rules_s1.sql`. The
test creates it inside a rolled-back transaction. There is no file in
`supabase/migrations`, no manifest entry and no caller.

## Contract

- Caller: JWT role `authenticated`, active profile, active artist, an active
  `artist_memberships` row for exactly that artist, and `can_access_artist`.
  Checked before any CRM record is read.
- Scope: one `client` with records for that artist, or one `conversation` with no
  client, taken from `next_action_unit_set`. No search or wildcard. Unknown, foreign and wrong-kind ids get
  the same `42501`.
- Read-only (`stable`), `security definer`, `search_path = pg_catalog, pg_temp`.
  Execute revoked from `public`, `anon`, `authenticated`, `service_role`.
- More than 2000 messages in scope raises `54000` instead of truncating.
- Returns `version`, `artist_id`, `unit`, `facts` (S1 shape), `unresolved` and
  `unknown`. An `unresolved` entry is `kind`, `reason`, `count`, `urgent` with no id,
  because the record may be another client's. No message text, subject, name, contact or amount.
  Deposit and receipt facts only with `can_view_artist_finance`.

Semantics are S2's (`s2-adapter.md`): recorded identity or NULL, no provider
account, no freshness, the Today acknowledgement listed and never applied. A
message recorded for this client but now in another client's conversation is
counted as `relinked`, and a client whose only record that was stays a unit.

`urgent` counts only records whose own `client_id` is the selected client, so
another client's link stays a plain review count.

## Enumeration

`crm_private.next_action_units(artist, after_kind, after_id, limit 1..200)` pages
the unit set by `(kind, id)`: every client named by an enquiry, project, session,
conversation, follow-up, email, Gmail activity or recorded message of the artist,
and every conversation without a client. Same gate, ids only. The cursor is both
values or neither, kind `client` or `conversation`; anything else is `22023`. `complete` covers
one sweep: a unit created behind the cursor during paging waits for the next one.

## Queue candidate (test only)

`pg_temp.sweep` pages, reads and resolves each unit, and returns one row per unit.
The resolver is still test SQL, so this composer is not part of the migration.

| Case | Row |
|---|---|
| resolver has an action | its primary rule; `review` set if records are unplaced |
| unplaced move request or unconfirmed date in 7 days, naming this client | `unplaced_urgent`, rank 10 |
| unplaced failed email or due follow-up, above anything resolved | `unplaced_urgent`, rank 30 or 70 |
| only unplaced records | `record_unplaced`, review |
| over the message bound | `fact_bound`, review |
| nothing open, nothing unplaced | `nothing_open` |

## Before admission

- **Slot:** unassigned. Canonical now ends at `20261228240000`; a future file
  must be newer than whatever the base branch ends at. Do not pick one here.
- **Owner:** must be `postgres` in production. The definer then bypasses row
  policies, so the filters in the body are the only scope control.
- **Grant:** `authenticated` only after a separate review of the endpoint.
- **Tenant:** relies on `guard_client_workspace_link`; `public.clients` is not read.
- **Cost:** not measured, and it matters: each facts call rebuilds the artist's
  unit set, so a sweep grows with units squared. Indexes are unchecked.
- **Account identity:** canonical `20261228240000` now records a per-message
  account fingerprint. This interface does not read it, so `provider_account`
  stays unknown. A conversation-side account and freshness are still missing.
- **Payments:** bank matches are not read, so `payment_unconfirmed` never appears.

## Not exercised

Studio reactions, operator marks, failed email and Gmail message content have
source only. The owner-bypass fixture lifts forced row policies on
`public` tables to imitate the production definer; `crm_private` tables have no
forced policies.
