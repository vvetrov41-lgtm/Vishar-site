# Personal availability privacy (#1605)

## Contract

For Vladimir, a CRM availability block with kind `personal` remains a
booking conflict but has no Google Calendar projection. Native personal Google
events are independent and must never be changed by the availability Worker.
An intentional local-only state is different from a failed or disconnected
provider projection. Explicit changes to non-personal kinds retain the existing
projection behavior. Kristina's policy and all appointment projections remain
unchanged.

For a previously projected personal hold, the existing CRM block remains
active. Cleanup is limited to the exact configured studio calendar and the
deterministic CRM availability ID with matching artist/block private properties
and version. Missing provider events are already absent. A conflicting identity,
destination or newer version must not be deleted. No native primary event
is read or written by this cleanup. There is no new automatic inbound Google
import or creation of native personal Google events.

## Acceptance

* Creation, edit, cancellation and reconnect preserve the local-only policy;
  booking overlap is enforced independently of Google connectivity.
* Legacy cleanup is scoped and idempotent; an old Worker must not receive
  current personal cleanup jobs. False synced acknowledgements are rejected.
* Other artists and ordinary appointment/availability projections remain
  unchanged. Existing provider/account, ACL and release protections remain.
