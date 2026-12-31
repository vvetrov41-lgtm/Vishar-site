# Next Action S5: additive SQL and dormant wiring

Candidate migration 20261231110000 is prepared and the route remains OFF. Nothing has been applied to production.

## Source

`draft/next_action_queue.sql`: the S1 resolver and rule table in `crm_private`,
the S3 unit set and facts, and `public.read_next_action_queue(p_artist_id,
p_after_kind, p_after_id, p_limit 1..50, default 25)` returning
`next-action-queue.v1` (s4-queue.md). The canonical candidate migration is byte-identical to this source; `scripts/check-next-action-draft.mjs` checks the equality. `425_next_action_rules_s1.sql` exercises the installed migration against synthetic fixtures.

- Caller: `auth.uid()` with role `authenticated`, active profile, artist and
  membership of exactly that artist, checked before any argument or record.
- ACL: every `crm_private` object is revoked from all API roles. The RPC is the
  only grant, to `authenticated`. It is `stable`, `security definer`, fixed
  `search_path`, and returns codes and ids, no names, text or figures.
- Gmail: the facts use a `gmail:<client>` pseudo-conversation. The queue returns
  `target` and `conversation_id` as null for it; the client unit and the duty stay.
- UI: route `/next-actions` exists only with
  `VITE_CRM_NEXT_ACTION_QUEUE_ENABLED=true`. No navigation entry. OFF renders
  nothing and calls nothing.

## Next gate

1. Independent review of the draft SQL and its ACL.
2. Candidate slot follows the current 493 migrations; function manifest generated from local PostgreSQL. Verify standard CI and coordinate the migration release before activation.
3. Before the flag: cost and indexes on realistic volume, account fingerprint
   and freshness, bank matches.

Known limits: any error other than the message bound fails the whole page, so
one inconsistent record hides the queue behind a visible read error. Cost grows
with units squared.
