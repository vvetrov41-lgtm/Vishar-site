# Next Action S4: queue shape and dormant client

Source only. No RPC serves it, no migration.

## Shape `next-action-queue.v1`

Page: `version`, `artist_id`, `rows`, `complete`, `next_after` (`{kind,id}` or null).
Row: `unit {kind,id}`, `rule`, `rank`, `block` (`act|to_confirm|review|waiting|clear`),
`review`, `also` (other open rules), `unplaced`, `target`, `conversation_id`,
`evidence`, `missing`. Absent knowledge is `null`, never a default.

`public.read_next_action_queue` in the S5 draft produces it from the S3 functions. `admin/src/lib/next-action-queue.ts` reads it and derives no rule.
It refuses another artist's page, units not strictly after the cursor in
`(kind, id)` order, an incomplete page that is empty or whose cursor is not its
last unit, and malformed ids, ranks (1 to 99) and counts. A capped read is marked
incomplete. A row is `clear` only as `nothing_open`, rank 98, no review, empty
`also`, zero `unplaced`; unknown codes are shown for checking. When
`unplaced_urgent` outranks a placed duty, that duty moves to `also`. `admin/src/components/NextActionQueue.tsx` shows a failed
or incomplete read as such. Flag `VITE_CRM_NEXT_ACTION_QUEUE_ENABLED`, off.

The server side is now drafted: see s5-integration.md.
