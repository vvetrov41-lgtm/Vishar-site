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
  client. No list, search or wildcard. Unknown, foreign and wrong-kind ids get
  the same `42501`.
- Read-only (`stable`), `security definer`, `search_path = pg_catalog, pg_temp`.
  Execute revoked from `public`, `anon`, `authenticated`, `service_role`.
- More than 2000 messages in scope raises `54000` instead of truncating.
- Returns `version`, `artist_id`, `unit`, `facts` (S1 shape), `unresolved` and
  `unknown`. An `unresolved` entry is `kind`, `reason`, `count` with no id,
  because the record may be another client's. No message text, subject, name, contact or amount.
  Deposit and receipt facts only with `can_view_artist_finance`.

Semantics are S2's (`s2-adapter.md`): recorded identity or NULL, no provider
account, no freshness, the Today acknowledgement listed and never applied. A
message recorded for this client but now in another client's conversation is
counted as `relinked`. A client whose only record was that conversation is no
longer a unit (`42501`); the messages then show under the new client.

## Before admission

- **Slot:** after the protected photo migration and the canonical queue, newer
  than `230000`. Unassigned; do not pick a timestamp here.
- **Owner:** must be `postgres` in production. The definer then bypasses row
  policies, so the filters in the body are the only scope control.
- **Grant:** `authenticated` only after a separate review of the endpoint.
- **Tenant:** relies on `guard_client_workspace_link`; `public.clients` is not read.
- **Callers:** a queue needs a separate, reviewed way to enumerate units. This
  function cannot, and a unit nobody asks about is not shown.
- **Cost:** not measured. Indexes for the artist-and-client reads are unchecked.

## Not exercised

Reactions, operator marks, Gmail, receipts and refunds, failed email and the
message bound have source only. The last fixture lifts forced row policies on
`public` tables to imitate the production definer; `crm_private` tables have no
forced policies.
