# Database release of 20261223084100 (source only)

This adds the release route. It applies nothing and enables nothing.

## What the migration changes

Two `stable security definer` functions with execute for `authenticated` only:
`gpt_resolve_private_image` and `gpt_list_conversation_images`. No table, data,
policy, bucket or grant on an existing object changes.

After an apply, a registered GPT/MCP OAuth client acting for an active CRM user
can call both RPCs directly, for the artist that user manages.
`MCP_PRIVATE_IMAGE_READ_ENABLED` gates the MCP tool, not the RPCs. The resolver
returns object metadata (bucket, path, type, size), not file bytes; Storage
policies still decide the download. Browser sessions are refused (no
`client_id` claim). Decide on this before any apply.

## Order

1. `20261223084100` private image read: this route.
2. `20261223102841` dormant check-in cancellation: deferred, needs its own transition.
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

A dry run changes nothing. After an apply there is no data to restore and the
flag stays off. Removing the functions takes a new forward migration. It sorts
after the two deferred files, so it needs its own reviewed snapshot route.

## Apply

Disabled. The database workflow refuses every `-image-apply` ref, and
`image_snapshot_only` is admitted only from the dry-run ref with
`deploy=false`. Enabling an apply needs the owner's decision and a separate
reviewed change. The retired caption refs are refused too.
