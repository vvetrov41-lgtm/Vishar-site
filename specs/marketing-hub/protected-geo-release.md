# Protected GEO Marketing Hub schema release (default OFF)

This is one exact forward schema migration, not a registry admission, Worker or
Admin activation. #1738 canonical a03af02234aca64d9861c95609cced31274053ff
has actual disposable PG17 import/replay/authorization/concurrency success and
verified 1230-function manifest, plus ordinary CI. The existing protected
database workflow alone can apply `20261227113000_marketing_geo_aggregate_hub.sql`
SHA-256 eeefbea2c80ca41de2fac308a2aa1b24223e22081c53b1624e750fc1fce6149c.
The exact prior production ledger is 473, head 20261227100500,
SHA-256 bae8ca5d68556790ca50a5b53eaa5c000d8cd040ed1225337d9bf3136cd72d4b;
success is 474, head 20261227113000,
SHA-256 8b52bcbb5e3c69154e039210923607e7059163423fdb6e75c3d7a1cb48f21bec.
No other pending migration or source tree is admitted.

1. Normal independent review and exact canonical source CI. Protected owner
   first-attempt dry run from the dedicated GEO dry-run ref, `geo_only=true`,
   deploy false. It verifies prior manifest, exact ledger, new schema absent
   and the single exact preview. The expected postgres migration owner must exist; global and crm_private table default ACLs must have no unexpected nonowner grantee beyond the explicitly revoked roles. No database write.
2. Pin exact successful dry-run run ID/source in the same canonical branch;
   verify unchanged approved source paths, normal exact canonical CI.
3. Existing owner-authorized encrypted VPS→Mac backup route from exactly that
   final reviewed source; actual offline restore of prior ledger473. No reuse
   of the pre-attention/image backup; no raw production data/artifacts in GitHub.
4. Dedicated owner first-attempt apply ref, exact approved SHA, exact owner
   approval variable and phrase; only one GEO migration, no mixed stage flags.
   Existing backup verifier checks actual signed receipt/source, restore and live
   ledger before the single production push and second exact dry-run preview.
5. Readback even on failure: exact 474/full manifest, new private tables empty,
   RLS enabled, postgres ownership, no direct nonowner or effective API role table grants, and four narrow public wrapper ACLs.
   If absent or inconsistent, stop without retry or activation; preserve
   backup and prior working versions. No automatic destructive rollback.
6. Separate protected owner admission for real artist/project/domain mapping;
   no guessed Tattoo Guide artist binding. Worker/Admin remain OFF until
   admission readback, then existing deploy routes and one actual closed-week
   aggregate import/replay/Marketing display with no provider call. If feature
   activation fails, switch OFF while retaining private schema and data.

The existing private caption migration is materialized only for the protected
remote ledger, never executed locally. A later T07 migration must be rescheduled
strictly after this source version; any combined release requires its own
reviewed ordered ledger/source pins and one fresh source-bound backup/restore.
