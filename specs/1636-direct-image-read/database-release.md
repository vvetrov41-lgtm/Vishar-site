# Database release of 20261223084100 (source only)

This adds the release route. It applies nothing and enables nothing.

## What the migration changes

Two `stable security definer` functions, `gpt_resolve_private_image` and
`gpt_list_conversation_images`, installed dormant: `EXECUTE` is revoked from
`public`, `anon`, `authenticated` and `service_role`, so no API caller can run
them. No table, data, policy, bucket or grant on an existing object changes.
Turning image reading on takes a later migration that grants `EXECUTE`, then
`MCP_PRIVATE_IMAGE_READ_ENABLED`; both need the owner's decision.

The resolver also requires an image MIME type and, for messages,
`message_type = 'image'`. Existing constraints and the single media writer
already hold both; these are a second barrier.

## Condition before any apply

This file was edited in place because production has never applied it. That is
not proven for other environments. Before an apply, someone with access must
confirm from each environment's migration list that `20261223084100` was never
applied there. Where it was, that history stays as it is: do not repair or
reapply it, and handle that environment with its own reviewed forward change.

## Order

1. `20261223084100` private image read: this route.
2. `20261223102841` dormant check-in cancellation: deferred and **not to be
   applied**. The file says `do not apply this to production`; that stays until
   the marker's source is resolved and reviewed.
   Source: the line was written in the rollback-only prototype
   `supabase/tests/1589_lifecycle_manual_cancel_candidate.sql` and carried into
   the migration. #1590 left first deployment and production out of its scope,
   and no decision to release it is recorded. `20261225120000` follows it in the
   ledger, so the AI reply evidence cannot ship while this stands.
3. `20261225120000` AI reply evidence: deferred, needs its own transition.

## Dry run (`deploy=false`), after merge

1. Take the merge SHA `M`. The canonical branch must still equal `M`, with the
   five workflows the database workflow requires green on `M`.
2. The owner creates `release/private-crm-rc1636-backend-auth-image-dry-run` at
   `M`. No release starts from creating it.
3. The owner dispatches it:

   ```bash
   gh workflow run deploy-private-production-database.yml --ref release/private-crm-rc1636-backend-auth-image-dry-run -f approved_sha=M -f deploy=false -f image_snapshot_only=true
   ```

4. Expect: the image snapshot is materialized, the lineage check names only
   `20261223084100`, `db push --dry-run` lists only that file, the apply step is
   skipped, the full source is restored.

The dry run does not compare production function definitions; that check runs
only with `deploy=true`.

## Rollback

A dry run changes nothing. After an apply there is no data to restore and no
role can call the functions. Removing them takes a new forward migration. It
sorts after the two deferred files, so it needs its own reviewed snapshot route.

## Apply

Only after the owner's explicit decision. Merging the route applies nothing and
admits nothing: the variable below is unset.

The run is refused unless all of these hold:

- ref `release/private-crm-rc1636-backend-auth-image-apply`, the owner's own
  first-attempt `workflow_dispatch`, `image_snapshot_only=true`, `deploy=true`;
- `approval_phrase` = `APPLY_PRIVATE_IMAGE_20261223084100_ONLY`;
- `CRM_PRODUCTION_DB_DEPLOY_ENABLED` = `true` and
  `CRM_PRODUCTION_IMAGE_APPLY_APPROVED_SHA` = the exact canonical SHA;
- the five required workflows green on that SHA, which is canonical head;
- dry run 51820832154 (`168e788c`) still reads as a successful owner dry run,
  and migrations, manifest and release checks are unchanged since that SHA;
- production before the push: 468 applied, neither function exists, and the
  push preview names this one file.

Readback, also after a failed push: 469 applied with head `20261223084100`,
both functions present, no role but the owner holds `EXECUTE`. The function
manifest and ledger checks follow.

### Owner checklist

1. Record the decision with the exact canonical SHA.
2. Confirm in the Supabase dashboard that a recent backup exists. The migration
   touches no data, so this guards against operator error only.
3. Set the variable, create the ref at that SHA, dispatch once.
4. After the run, whatever its result, delete the variable and the ref.

### If something goes wrong

- Failed before the push: nothing changed. Fix, then a new decision.
- Push failed: read the readback. The file has no explicit transaction, so do
  not assume the CLI left nothing. If a function exists, do not repair history
  or re-run; a reviewed forward change decides.
- Applied and unwanted: no role can call the functions. Removal is a new
  forward migration; it sorts after the two deferred files and needs its own
  snapshot route.

If the dry-run record expires or any pinned input changes, run a new dry run and
change the pin in a reviewed commit.
