# Protected release of `20261223102841` alone

Source only. Nothing here applies it, sets a variable or creates a ref. The
`do not apply this to production` line stays in the file: the recorded approval
below is the only thing that permits one apply despite it.

## The route
`deploy-private-production-database.yml`, input `checkin_snapshot_only=true`
(default off), logic in `scripts/private-checkin-release.mjs`. It moves
`20261225120000` out of the checkout, requires the ledger to be exactly 469
applied with head `20261223084100`, pushes one file, reads back and restores the
source. The image-only route is not changed.

| Ref | Admits |
|---|---|
| `release/private-crm-rc1589-backend-auth-checkin-dry-run` | owner, first attempt, `deploy=false` |
| `release/private-crm-rc1589-backend-auth-checkin-apply` | owner, first attempt, `deploy=true`, phrase `APPLY_CHECKIN_DORMANT_20261223102841_ONLY` |

Both need the branch to equal the canonical head and the five required workflows
green on it. A push to either ref releases nothing.

## Order
1. Independent review and merge of the gate. Merge SHA `M`.
2. Dry run: the owner points the dry-run ref at `M` and dispatches it.
3. A reviewed PR writes that run's id and `M` into
   `scripts/private-checkin-dry-run.json` and changes nothing else. Merge SHA `P`.
   Until then the apply fails: no dry run is pinned. Any other change to the
   migrations, manifest, gate, workflow or backup scripts needs a new dry run.
4. Backup at `P` (ledger 469) by one of the existing routes in
   `specs/1636-direct-image-read/encrypted-backup.md`, then offline restore proof.
   The protected VPS job keeps its ref, switch and secret names; point
   `CRM_PRODUCTION_VPS_BACKUP_APPROVED_SHA` at `P` and set the
   `CRM_PRODUCTION_IMAGE_BACKUP_*` values to the new receipt and proof. The 468
   backup taken before the image apply is refused.
5. Owner decision, recorded as the environment variable
   `CRM_PRODUCTION_CHECKIN_APPLY_APPROVAL`, exactly:

   ```
   APPLY 20261223102841 ONLY sha256=a6fe0744c2966483d787f3842d608dcd228f9bb646666cc446cea829ccb48d7b source=<P> despite-do-not-apply-marker
   ```

6. Apply dispatch from the apply ref at `P`, in a quiet window. Afterwards
   delete the variable and the ref.

The `crm-production` environment's branch policy was not readable from the
authoring session. If it refuses the two new refs, that is an owner decision;
this change does not widen it.

## Before and after
- Preflight (read only): approval, backup and signatures, `postgres` as migrator,
  ledger 469, none of the 13 functions, 6 tables or the sequence, no foreign
  default grants on functions, tables or sequences.
- Readback: ledger 470, head `20261223102841`, 13 functions owned by `postgres`,
  6 tables, one sequence owned by `postgres` with no grant beyond its owner, 5 writer triggers disabled, gate `enabled=false, epoch=0`, no EXECUTE
  for any API role, no table grants, function manifest equal to the image state
  plus those functions.

## Failure and rollback
- Any stale, missing or mismatched input stops before `db push`.
- A failed push is one transaction with its history row, so it leaves nothing:
  lock timeout 2 s, statement timeout 15 s. The readback prints `absent`,
  `committed` or `inconsistent`. On `inconsistent`, stop and diagnose read only.
  Never `migration repair`, never re-run the job: a new attempt is refused.
- After a commit the objects are dormant and no API role can call them. Undo is a
  new reviewed forward migration. Restoring the backup is disaster recovery only
  and loses later writes.
- Not exercised: server kill or dropped connection during the apply.
