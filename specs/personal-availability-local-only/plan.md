# Implementation and release plan

Base: `agent/platform-telegram-self-service` at
`f48fd04b4e5ae5ba648397eb118335e21c552322`.

The existing studio route is shared by appointments and availability. Use a
server-owned personal policy scoped to Vladimir's artist slug. Persist an
explicit suppression marker; do not fake a successful Google event. Fresh
holds and previously suppressed holds need no outbox job. Other legacy
personal blocks use the existing versioned outbox to clean exact verified
studio copies. The claim compatibility marker prevents old Worker versions
from taking personal cleanup jobs. A verified ETag and provider version guard
protect deletes. Failed verification remains a visible failed job.

Release through the protected exact-SHA database and Calendar Worker paths.
First verify deployed schema lineage, CI and independent review. Coordinate
with #1595 (same Worker and test plus shared function manifest). Preserve its
credential-generation/destination fencing when combining changes. Before
database release, confirm the old Calendar drain has no in-flight personal
lease or unresolved provider request; the migration also rejects active
personal leases. Keep the Calendar compatibility gate in force until the new
Worker is verified. Do not roll the schema back ad hoc or restore an old
Worker that can export personal events. After release read back existing
legitimate blocks and their outbox state, studio copies, and unchanged native
personal events and appointments. No synthetic production events.
