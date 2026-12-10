# Offline M08 binding before batch validation

Complements [M08 #1539](https://github.com/vvetrov41-lgtm/Vishar-site/pull/1539) without changing its validator or D1 candidate. The trusted authentication adapter must supply an authenticated credential identity and the trusted registry must supply the grant list. A caller must not construct either from request JSON. The resolver admits exactly one currently approved, enabled, non-revoked Muse write grant and selects its server-owned artist/account. Revocation, expiry, ambiguity, missing approval and scope inconsistencies fail closed. The downstream validator remains responsible for the entire metric/time policy and for rejecting payload account substitution. This example authenticates nothing itself and knows no token values.

Run `node --test specs/marketing-hub/muse-provider-binding/binding.test.mjs`. Real credential verification, atomic revocation vs write, storage wiring, staging, and source authorization remain separate. No route, deployment, scheduler, credentials, CRM projection or production data is touched.

The optional `resolveMuseAdmissionGrant` fixture makes the adapter's D1 storage
alias explicit without assuming that it equals the validator's wire account
reference. Both must come from a verified mapping in the same provider/artist
scope. The fixture refuses missing, ambiguous (including reverse alias
collisions), unverified, expired, or revoked entries. The #1539 adapter still
validates the wire account against its policy before any storage call.

This is a synthetic contract, not a decision that production uses separate
aliases, and not proof that a registry read and subsequent write are atomic.
No new production grants, secrets or routes are created.

The synthetic adapter now requires one active, verified ownership row for a
stable provider account ID (not either display or storage alias). The current
artist, both scoped aliases and effective time must agree. The authenticated
grant must itself pin the stable account identity as well as the binding epoch;
reusing an alias and epoch for a different account does not migrate a grant. Reassigning A→B→A does not revive A's original grant.
Independent external accounts can still use the same display alias. This is
only an admission snapshot: whole-window civil-time eligibility and atomic
ownership verification at the write boundary remain required in #1539.

## Receipt replay boundary (offline)

Resolve a single trusted admission snapshot. For an existing receipt, only matching versioned binding provenance permits readback as a duplicate. Missing, legacy, or different provenance means reconciliation, not a new receipt, rewrite or historical reattribution. Use the comparison inside the existing admission transaction, with an authoritative registry recheck and coverage of the full reporting period; this candidate does not implement either persistence or that transaction.
