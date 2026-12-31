# Reel insights: draft database contract

`candidate.sql` is a draft. It is not in `supabase/migrations`, reserves no
migration number and changes no release manifest. Nothing here is deployed.

It stores the published Reels of each artist and one reading per Reel at 24, 72
and 168 hours, for the scheduled path in the Instagram Worker
(`runInsightsSchedule`) and for Reels Lab to read back.

## Functions

All are `service_role` only and check `crm_private.is_service_backend()`.

| Function | Contract |
| --- | --- |
| `service_register_reel_post(artist, media, published_at, placement, variant_id, render_sha256)` | Adds a publication receipt. The account comes from the artist's enabled Instagram integration, never from the caller. Same receipt again: `false`. Different receipt for the same Reel or variant: refused. |
| `service_record_reel_graduation(artist, media, graduated_at)` | When a trial Reel was opened to followers. Set once. |
| `service_delete_reel_post(artist, media)` | Removes one Reel and its readings. |
| `service_claim_reel_insights(limit)` | Removes what is past retention, leases open slots and returns `claim_token`, artist, account, media and age. |
| `service_record_reel_insights(claim_token, graph_version, bundle)` | Stores the reading of a live claim. Same bundle again: `false`. |
| `service_list_reel_insights(artist)` | Every slot of the newest 300 Reels of the artist's current, enabled account, with status, provenance and the stored bundle, which Reels Lab `import` accepts as is. |

## Rules

- **Isolation.** The account is fixed at registration. After a reconnect to a
  different account the post is no longer claimed. A Reel belongs to one artist.
- **One reading per Reel and age.** It is never overwritten.
- **Claims.** Recording needs an unexpired lease and the same account still
  connected, enabled and active. A lease lasts 4 minutes, so the next five-minute tick retries an
  unfinished one with a new token; the old token stops working. Slots with fewer
  attempts go first.
- **No backfill.** Meta returns only lifetime totals, so a slot is open from its
  exact age for 2 hours. A later claim, or a reading taken outside the window or
  before its claim, is refused. An unread slot is reported as `missed`.
- **Retention.** 90 days after publication. Older rows are not listed, and the
  next claim deletes them. Nothing is deleted while the schedule is off.
- **Deletion.** Deleting an artist deletes their Reels and readings; these tables
  never block it. Disconnecting Instagram hides them until the same account is
  reconnected; they can still be deleted, and retention still applies.
- **Provenance.** Reels Lab variant and render hash, account, Graph version, time
  of the read, and the exact bundle.
- **No secrets.** A bundle with any key outside the contract is refused, so a
  token or paging URL cannot be stored.
- **Proof of Reel.** The bundle must contain `reels_skip_rate`, with or without a
  value. A missing value stays unknown, and a bundle with no values is refused.
- **24 hours is `preliminary`**, because Meta's data can lag by up to 48 hours.
- **Audience is computed on read:** `non_followers` for a trial Reel,
  `mixed_after_graduation` for a reading taken at or after graduation, `regular`
  otherwise. Graduation noted late still reclassifies earlier readings. Lifetime
  totals cannot be split back into followers and non-followers, and an
  unreported graduation cannot be detected.

## Check

```bash
bash specs/reel-insights/run-candidate.sh
```

It applies all tracked migrations, the draft and its test to a throwaway local
PostgreSQL 16 cluster. Two concurrent sessions and hosted PostgreSQL 17 are not
covered.

## Before this becomes a migration

1. Agree a version after transfer proof (`20261231140000`), which took 498.
2. Move the SQL under a fresh version, convert the test to pgTAP, and update the
   function and release manifests.
3. Add the claim and record functions to the Worker's allow-list and its test.
   Add the register, graduation, delete and list functions for the route
   `/v1/insights/reels`, which is already in the Worker and off.
