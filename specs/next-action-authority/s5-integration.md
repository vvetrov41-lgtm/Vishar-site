# Next Action S5: draft SQL and dormant wiring

Nothing is applied, migrated, mounted by default or deployed.

## Source

`draft/next_action_queue.sql`: the S1 resolver and rule table in `crm_private`,
the S3 unit set and facts, and `public.read_next_action_queue(p_artist_id,
p_after_kind, p_after_id, p_limit 1..50, default 25)` returning
`next-action-queue.v1` (s4-queue.md). Edit it and its copy in
`425_next_action_rules_s1.sql` together; `scripts/check-next-action-draft.mjs`
(in `test:crm-agent`) checks they match.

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
2. A coordinated migration slot. The file then needs: the draft body, function
   manifest rows, and a rerun of this proof against the migrated database.
3. Before the flag: cost and indexes on realistic volume, account fingerprint
   and freshness, bank matches.

Known limits: any error other than the message bound fails the whole page, so
one inconsistent record hides the queue behind a visible read error. Cost grows
with units squared.
