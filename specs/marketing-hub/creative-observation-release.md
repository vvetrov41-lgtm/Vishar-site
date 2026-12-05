# Creative observation release sequence

The current integration release installs dormant code and an additive migration only.
No retention task or deletion is enabled. Initial UI history requires a known
ad listed in spend detail; the UI explicitly explains that limitation.

1. Recheck canonical branch, exact-head CI, review gates and production migration ledger.
2. Apply only the approved migration through the protected database release.
   Verify function manifest, private table ACLs, current artist-scoped read and no cleanup grants.
3. Release the CRM receiver with collection off and verify deployed version.
   Deploy the Meta producer after the receiver. Preserve current spend configuration.
4. Provision fresh dedicated per-account key bindings in the secret store, not repository
   variables or logs. Bind the exact artist/actor, registry epoch, account and permitted ads;
   never reuse a key after owner/epoch change. Verify only safe metadata.
5. Use protected Worker configuration to enable the receiver then producer, and verify
   a bounded real observation run and signed acknowledgement. Never create fake clients,
   change ads or spend, or enable deletion for acceptance.
6. Activate the existing scheduler only after consumer and producer acceptance. The
   ordinary deploy preflight preserves its live value and rejects a state transition.
7. Set the protected crm-production environment variable
   `CRM_PRODUCTION_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED` to literal `true`
   only after DB/receiver acceptance. Both authorized CRM builds use this persistent
   setting, defaulting to false. They refuse to deploy artifacts whose compiled history
   markers do not match the requested state. Database RPC permissions remain the
   authorization boundary. Verify on the actual authenticated CRM.
8. Roll back in reverse order: disable UI via the same protected build setting,
   stop scheduler, stop producer and receiver. Do not drop collected facts.
   A separate reviewed maintenance policy is required before enabling retention.

No ordinary release is permission to change a live activation flag. Record exact
SHAs, deployment versions, aggregate acceptance and rollback evidence without secrets.

## First receiver activation

Track the receiver switch in `wrangler.toml` so a normal release cannot silently remove it. The first protected receiver release accepts only an absent prior flag or the exact tracked enabled value; it refuses activation without the dedicated secret. Before writing secrets, confirm the already-deployed receiver and producer versions, current account epoch, actor grant and provider-verified ad IDs. `scripts/prepare-creative-observation-bindings.mjs` constructs matching maps without printing credentials. The helper does not install secrets; provision via a separately authorized configuration operation and read back binding metadata only. Do not enable the producer or scheduler before the receiver acceptance. A rollback must explicitly change the tracked value with a reviewed prior-value transition; keep stored facts. Initial scope is one verified account, at most two ads.
