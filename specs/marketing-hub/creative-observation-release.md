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
be literal false. The configured timestamp is the canonical UTC slot boundary.
RC1517 production evidence showed scheduledTime +10 seconds on two natural
ticks. Accept only a forward offset of less than 30 seconds from that boundary,
and require actual time at or after the event and before slot + 300000 ms.
All terminal records retain the canonical slot. A missing, malformed or expired
value is inert; no catch-up or retry loop. Ordinary hourly scheduling is unchanged
and remains disabled until separately verified against real scheduledTime. The provider's existing durable
per-ad six-hour cooldown and idempotent storage still apply.

Deploy this code dormant through the protected scheduler release first. Before
arming, prove the exact deployed code, both enabled Worker versions and
dedicated secret binding metadata, unchanged spend/other bindings, current
account/epoch and at most two verified ads. Set the slot by a separately
authorized, audited configuration-only operation, preserving all other
settings. Do not create a new cron or public route. Read only sanitized aggregate terminal evidence and scoped stored-fact counts.
This initial two-ad pilot requires exactly two results: two positive signed
acknowledgements and zero failed/throttled, plus per-ad readback. Ordinary
collection retains its separate four-ad bound. A mixed or all-throttled result
is limited, not accepted. An empty fact set cannot demonstrate a per-ad write.
Restore the prior config or clear the pilot binding after readback; never
delete facts on rollback. Ordinary deployment preflight must not silently
remove a live pilot binding; clear it by the same guarded config operation
before another release. A missed slot expires without invoking Meta.

## Exact-slot evidence and acceptance (read-only)

Use the standalone observation-only entrypoint `scripts/observe-creative-pilot.mjs` documented in [the dedicated observer runbook](creative-observation-observer-runbook.md), not the normal backend-auth workflow or its Supabase search filter. **Live authorization remains unconfirmed; do not arm.** In a separately authorized protected
observation session (not the ordinary release), set
`CREATIVE_OBSERVATION_EVIDENCE_SLOT` and
`CREATIVE_OBSERVATION_EVIDENCE_VERSION` to the exact armed slot and scheduler
version; also supply the two exact pinned Worker versions via
`CREATIVE_OBSERVATION_EVIDENCE_PRODUCER_VERSION` and
`CREATIVE_OBSERVATION_EVIDENCE_RECEIVER_VERSION`. The observer verifies both
active/latest versions, source tags and the required settings/version binding
metadata before and after capture, and includes only safe version metadata.
The standalone entrypoint requires exact approved/deployed source SHA, a separately verified read/tail credential, an isolated session and /dev/null log sink. The runbook documents all required inputs and the offline reproduction. Start 2–10 minutes before the slot;
the observer keeps its bounded 20-minute window and requires complete capture,
with unchanged exact version and pilot binding before/after. It writes only
sanitized terminal records and a closed capture status. No automatic retry,
arming or configuration mutation. The dedicated mode selects the exact scheduler version
and the fixed `creative_observation_pilot_v1` event. Match the worker name,
explicit scriptVersion ID, cron and scheduledTime (same bounded forward offset)
to the pinned slot; reject
missing identity, adjacent ticks, duplicate terminal records and malformed or
extra fields. The terminal outcomes are accepted (2/2), limited (1/2 or 0/2
accepted with the remainder throttled), skipped (an observed pinned tick did
not dispatch), and error. Missing/ambiguous evidence is unverified, never a
skipped or accepted result. A generic green cron outcome is insufficient.

Before arming, record the intended two distinct string ad IDs, account, artist,
registry epoch and timezone privately from the authoritative provisioning
record and provider membership. The dedicated secret is write-only: never
attempt to extract it from Cloudflare. Tie the verified provisioned scope to
its unchanged producer version/secret binding; if scope provenance cannot be
established, stop. Read back exact active/latest producer and receiver versions,
expected flags and secret metadata before and after the slot; require unchanged
versions, configuration and registry identity. Read back the exact scheduler
version and pinned slot with the ordinary history flag false. Do not publish
account/ad/artist identifiers, keys, raw log frames, or provider payloads in CI.

For private database readback, query `crm_private.marketing_creative_observation_facts`
using the verified artist, unprefixed account, registry epoch, timezone and
both intended ad IDs as bound parameters. Group by ad_id and filter
`last_observed_at >= slot AND last_observed_at < slot + interval '5 minutes'`.
Include explicit zero rows for missing ads using a left join on the two
expected IDs. Before the slot require zero scoped rows in that future window;
after it require a positive count for EACH intended ad. A zero-event snapshot
can legitimately receive an acknowledgement without creating facts: do not
pretend that it establishes an individual persisted import. No synthetic facts,
no writes or retries to manufacture acceptance. The offline acceptance helper
requires the exact scope, unchanged before/after readbacks, a unique 2/2
terminal record and nonzero per-ad counts in the exact slot. Failure to obtain
any one of these leaves permanent activation blocked.

The private fact-count query can be prepared with bound parameters only:

```sql
select expected.ad_id,
       count(f.ad_id)::integer as fact_count,
       max(f.last_observed_at) as latest_observed_at
from unnest($1::text[]) as expected(ad_id)
left join crm_private.marketing_creative_observation_facts f
  on f.ad_id = expected.ad_id
 and f.artist_id = $2::uuid
 and f.ad_account_id = $3::text
 and f.verified_at = $4::timestamptz
 and f.timezone_name = $5::text
 and f.last_observed_at >= $6::timestamptz
 and f.last_observed_at < $6::timestamptz + interval '5 minutes'
group by expected.ad_id
order by expected.ad_id;
```

Bind the two verified string IDs, artist, unprefixed account, exact registry
epoch, timezone and UTC slot, in that order. Re-read the authoritative CRM
identity and provider membership on both sides of the run. This query is
for later authorized read-only acceptance only, not a migration or a new RPC.
