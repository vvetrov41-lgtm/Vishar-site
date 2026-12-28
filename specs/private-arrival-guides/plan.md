# Plan

1. **Database** `20261228160000_private_arrival_guides.sql`: four closed tables, one-way cutover,
   admission trigger, cohort decision, issuance, revocation, one backend-only read function.
2. **Messages.** Email through one insert trigger on `email_messages`, after the HTML decorators.
   Instagram and the WhatsApp fallback through three one-fragment patches of current functions;
   the migration stops if a fragment is not found exactly once. WhatsApp payload inserts have a
   guard with an allow-list, so an unknown template counts as unsafe.
3. **Worker.** A read-only route in the existing service runtime, forwarded by the booking host
   without browser headers. The privileged call has its own allow-list entry.
4. **Content.** Existing private buckets hold client files and have client-scoped access, so they
   are not reused. The Worker accepts an optional `PRIVATE_ARRIVAL_CONTENT` binding with the shape
   of an R2 bucket. It is not declared anywhere. Creating it is an owner step.

Migration order: after `20261228120000` (#1763) and `20261228140000` (#1766). Nothing here
changes their files' logic; the manifest is regenerated on rebase.
