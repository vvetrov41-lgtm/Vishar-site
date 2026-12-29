# Next Action S4: queue shape and dormant client

Source only. No screen imports the component, no RPC serves it, no migration.

## Shape `next-action-queue.v1`

Page: `version`, `artist_id`, `rows`, `complete`, `next_after` (`{kind,id}` or null).
Row: `unit {kind,id}`, `rule`, `rank`, `block` (`act|to_confirm|review|waiting|clear`),
`review`, `also` (other open rules), `unplaced`, `target`, `conversation_id`,
`evidence`, `missing`. Absent knowledge is `null`, never a default.

`pg_temp.queue_page` in `425_next_action_rules_s1.sql` produces it from the S3
functions. `admin/src/lib/next-action-queue.ts` reads it and derives no rule.
It refuses another artist's page, units not strictly after the cursor in
`(kind, id)` order, an incomplete page that is empty or whose cursor is not its
last unit, and malformed ids, ranks (1 to 99) and counts. A capped read is marked
incomplete. A row is `clear` only as `nothing_open`, rank 98, no review, empty
`also`, zero `unplaced`; unknown codes are shown for checking. When
`unplaced_urgent` outranks a placed duty, that duty moves to `also`. `admin/src/components/NextActionQueue.tsx` shows a failed
or incomplete read as such. Flag `VITE_CRM_NEXT_ACTION_QUEUE_ENABLED`, off.

## Migration needed before any mounting

One forward file, newer than the base branch head at the time, containing:

1. the block between `BEGIN` and `END proposed migration: next_action_facts`;
2. the S1 rule table and `na_*` functions moved from `pg_temp` to `crm_private`,
   with `queue_page` as their only caller;
3. `public.read_next_action_queue(p_artist_id uuid, p_after_kind text,
   p_after_id uuid, p_limit integer)` returning the shape above, `security
   definer`, fixed `search_path`, caller checked by `next_action_caller`,
   revoked from `public`, `anon`, `service_role`; `authenticated` only after
   its own review;
4. manifest entries for the new functions, once the slot is coordinated.

Also open: unit-set and artist-client indexes (cost grows with units squared),
client names for `labelFor`, account fingerprint and freshness, bank matches.
