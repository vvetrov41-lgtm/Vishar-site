# GEO conversion: prospective CRM aggregate producer for the existing reconciler

Engineering GEO roadmap issue #17. The existing GEO Operations
`conversion_reconcile.py`, `geo_leads.py`, `crm_lead_aggregate.py`,
`ga4_lead_aggregate.py`, `conversion_handoff.py`, `conversions.md` and
`leads-inbox.md` already implement the aggregate comparison/report. Do not
duplicate these. This unmounted source candidate fills only the **private
server-side CRM aggregate producer** gap: no raw client/enquiry rows exported.

No migration, route, grant or production execution. No actual IDs, client data
or provider report values in this branch.

## Existing evidence and scope

- `0078_booking_source_registry.sql`: immutable public selector/source key/
  artist; exact observed HTTPS origin server-resolved, but allowed_origin can
  be changed. `enquiries.booking_source_id` is the INTERNAL source row ID, not
  the public selector. Owner UI presents public selector and current origin.
- `20261227113000_marketing_geo_aggregate_hub.sql`: existing admitted
  property/domain/artist and exact owner capability. No Guide/BodyMap fake
  artist.
- `20261015100000_statistics_projection_attribution.sql`: the existing
  RLS-preserving statistics_enquiries view excludes analytics-marked rows.
  Existing CRM lead producer counts complete intake (including retained
  archived history). Distinct clients are across the whole window and cannot
  be summed across days. Separately use canonical Statistics session/project
  lineage for the number of cohort enquiries which have a non-draft,
  non-cancelled tattoo/touch-up session as of the snapshot; that is NOT
  booking-date count, money or conversion causality.
- Public GA4 generate_lead only after confirmed save/analytics consent; method
  booking_form and form_version but no shared event/enquiry identity. GA4
  events/GA users are not CRM unique enquiries/clients. Duplicate/test/consent
  gaps cannot be inferred from counts. GSC click or AI retrieval metrics are
  separate sources, not a join.

## Reuse the existing handoff

1. The protected owner route privately verifies one source mapping (artist,
   admitted property, canonical domain, public selector, exact observed
   origin, observation timestamp), resolves the INTERNAL source row, and
   captures the existing private `geo-lead-source-v1` config. This candidate
   supports exactly one booking_source_id in that config. No caller-supplied
   receipt from a browser; the future protected wrapper must verify the exact
   receipt and GA4 property/stream metadata. Store privately, never in GitHub
   or raw logs. The config exact UTF-8 bytes are shared with the existing GA4
   producer; their SHA-256 binds both saved aggregates.
2. The candidate SQL uses UK reporting dates converted to exact UTC instants
   (including DST); requires closed days and a mapping observation no later
   than period start, source created/updated no later than observation. Any
   changed/missing/repointed source or historical pre-observation period
   returns unknown with no aggregate. No retroactive attribution. Owner audit
   may establish earlier evidence under a separate verified route, not guess.
3. The SQL matches the existing `geo-lead-aggregate-v1` CRM schema:
   daily counts, exact site/timezone/window/definition, whole-window
   distinct_clients and the exact private config byte hash. One source scope,
   not a whole artist. Marked analytic exclusions are removed as in the
   existing CRM producer; unmarked tests are not inferred. On unknown do not
   create or import a zero file. `booking_cohort` stays separately labelled
   in the private operator report; it is deliberately not passed to the lead
   comparator. No new report/UI.
4. Existing `ga4_lead_aggregate.py` already requires saved exact Data API
   runReport (date x eventCount, exact generate_lead and customEvent:method
   booking_form filters, property ID), full row count, matching metadata
   timezone and 72-hour late-data allowance. Confirm the event-scope custom
   method dimension and exact property/stream site ownership before comparing.
   A property-only browser event count is evidence of events, not an accepted
   filtered daily aggregate. Do not substitute all key events or synthesize
   daily counts from a period total.
5. After protected mapping verification and actual scoped PG17 check, invoke
   the existing GEO leads-import/handoff/report with the aggregate object,
   not the envelope or source config. Existing comparator handles missing
   days/zero/source-config mismatch and never attributes causes. Do not add
   another comparison module.

The function is unmounted and revoked from all API roles. Future protected
execution must set local lock_timeout=2s and statement_timeout=15s, verify the
current owner and reviewed receipt/config, and not return raw identifiers.
Actual isolated PG17 and authorized existing GA4 Data API route remain gates.
