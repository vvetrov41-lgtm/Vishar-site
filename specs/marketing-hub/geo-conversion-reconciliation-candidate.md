# GEO conversion reconciliation: bounded prospective source candidate

Engineering GEO roadmap issue #17; this is deliberately unmounted source, not a
new migration, endpoint, scheduler, credential, provider integration or second
funnel. Do not execute the SQL against production. No real IDs, aggregates or
customer data are stored here.

## Reuse and evidence

- `supabase/migrations/20261015120000_statistics_core.sql`: canonical eligible
  enquiries, channel reporting, distinct enquiry cohort with tattoo booking,
  not session count, no excluded/archived/incomplete enquiries. Reuse the
  definition; existing artist-level Statistics remains unchanged.
- `supabase/migrations/0078_booking_source_registry.sql`: public selector,
  source key and artist immutable; exact observed HTTPS origin server-resolved
  but allowed_origin can change. `public.enquiries.booking_source_id` references
  the internal source row, NOT the public selector.
- `20261227113000_marketing_geo_aggregate_hub.sql`: current admitted
  property/project/domain and owner capability. No fake Guide/BodyMap artist.
- Public website GA4 `generate_lead` occurs after server-confirmed save with
  analytics consent and no client PII. It has method/form_version but no event
  identity shared with CRM. Event count and GA users are NOT unique enquiries
  or clients; retry duplicates, test events and consent gaps are unknown.
  Do not substitute all key events, GA4 form starts, GSC clicks, Meta Leads or
  Claude WebSearch retrieval for saved leads. GSC clicks are a distinct
  aggregate (GSC reporting dates can be Pacific, not UK/UTC).

## Smallest safe path

1. An existing protected owner flow records one confirmed property, artist,
   website public selector, exact observed origin and observation timestamp.
   Store it privately as a protected mapping receipt. The later server wrapper,
   not browser input, must supply this receipt to the candidate; the receipt is
   not implemented or admitted here. Verify GA4 numeric property, reporting
   timezone and actual stream/hostname before accepting an aggregate-only
   `generate_lead` report. Prefer exact event/hostname/method filter when
   available; otherwise label property-events context. No fake origin filter.
2. For prospective closed reporting dates, SQL resolves the public selector to
   its internal source within the admitted artist/property and exact origin.
   It requires an observation at or before the period start and the source
   created/updated timestamps no later than that observation. Repointed or
   changed sources, historical pre-observation periods and missing evidence
   remain unknown. An owner audit may establish separate earlier evidence,
   never silently backfill. Use UK-local midnight -> UTC bounds including DST;
   never pretend UTC/Pacific/UK windows are identical.
3. One existing protected read-only CRM wrapper can later expose aggregate
   counts only after source review, exact PG17 plan, current permissions and
   normal release. Set transaction lock timeout 2s and statement timeout 15s;
   do not allow caller-generated mapping receipts. Function remains revoked
   from all API roles in this source template. No writes; no historical
   conversion record changes. Enquiries use unique retained intake rows,
   distinct known clients separately (legitimate repeat enquiries allowed),
   booked cohort is the number of those enquiries with at least one non-draft,
   non-cancelled tattoo/touch-up session by snapshot time, not bookings made in
   that date window. One selected source cannot claim whole property totals.
4. The candidate pure comparator validates exact property/provider ID,
   source-selector hash, origin, mapping observation, UK reporting dates and
   UTC bounds, rejects mismatches and preserves unknown versus measured zero.
   It accepts only aggregate receipts. A report cannot infer duplicate/test
   counts from event/users arithmetic. CRM eligibility uses existing analytic
   exclusion markers, not a claim that every test was discovered. Keep counts
   side-by-side, no subtraction, rate, customer-level join or causal claim.
   Existing GEO panel may eventually display this separate context; no new UI
   until actual receipt/aggregate producer and authorized scope exist.

Approval of this draft is source-only. The SQL has not been exercised on a
real or disposable database here; an actual scoped PG17 check, protected
mapping receipt and matching GA4 filtered aggregate remain release gates.
