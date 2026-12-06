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

The tracked TattooAI template does not pin a history flag. Ordinary protected releases generate only that flag from the exact live settings: absent stays absent, false stays false, and true stays true with a dedicated secret. A separate owner-triggered release ref `release/private-crm-rc<N>-creative-history-enable-tattooai-worker` permits the explicit off-to-on transition; `...-creative-history-disable-tattooai-worker` permits on-to-off. Both require the existing protected deploy switch, exact canonical CI and current live binding readback. Before either transition, confirm the actual account epoch, actor grant and provider-verified ad IDs. Provision matching dedicated secret maps without printing values. No producer or scheduler activation until receiver acceptance. Retain stored facts on rollback. Initial scope: one verified account, at most two ads.

## Bounded real-data pilot

The ordinary hourly scheduler must remain off until real producer/receiver
acceptance. The existing natural five-minute scheduler may perform a separate
one-slot pilot with `MARKETING_CREATIVE_OBSERVATION_PILOT_AT` set to one exact
13-digit UTC epoch millisecond boundary divisible by 300000. It is configuration
only; never commit a live timestamp or a secret. The ordinary history flag must
be literal false. The pilot accepts only that scheduledTime and only within
the five minutes beginning at that instant. A missing, malformed or expired
value is inert; no catch-up or retry loop. The provider's existing durable
per-ad six-hour cooldown and idempotent storage still apply.

Deploy this code dormant through the protected scheduler release first. Before
arming, prove the exact deployed code, both enabled Worker versions and
dedicated secret binding metadata, unchanged spend/other bindings, current
account/epoch and at most two verified ads. Set the slot by a separately
authorized, audited configuration-only operation, preserving all other
settings. Do not create a new cron or public route. Read only aggregate
accepted/failed/throttled results and scoped stored-fact counts. Require
positive signed acknowledgement and live database readback before permanent
activation; zero accepted (including throttled-only) is not acceptance.
Restore the prior config or clear the pilot binding after readback; never
delete facts on rollback. Ordinary deployment preflight must not silently
remove a live pilot binding; clear it by the same guarded config operation
before another release. A missed slot expires without invoking Meta.
