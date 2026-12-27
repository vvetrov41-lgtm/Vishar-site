# GEO aggregate store candidate (not mounted)
The existing `workers/lib/marketing-geo-import.mjs` remains the strict parser, canonical digest and merge authority.
These new files are outside migrations and runtime. No real property mapping, grant, route, UI, schedule or deployment.
The candidate uses the existing private PostgreSQL/artist membership architecture. The eventual existing CRM Worker
must verify the current owner session using Supabase Auth, take the actor ID from the verified JWT, and choose the artist
through existing CRM scope. Only its narrow service RPC wrapper may invoke these private candidates. Never expose a
generic service key or let browser callers supply actor identity. No new account credential or queue is proposed.
An explicit disabled server-owned property registry binds project and **exact domain set** to a real artist.
No automatic registration, no public audit or TattooGuide-to-artist inference. The separate private owner admission function rejects noncanonical domains, domain/subdomain overlap (even disabled properties), duplicate identity and any rebind; the global registry lock and absent table grants serialize admissions. No public registry API is present. Registry updates require a reviewed
owner action; immutable history prevents silently rebinding data after an import.
Snapshot is read only after owner, property, project and exact domains match. Commit locks the property, checks its
monotonic generation, rechecks/locks active owner membership and globally binds opaque evidence under sorted
transaction locks. One SQL commit applies all changes; concurrent stale generations fail, no automatic retry,
no external send. Full snapshots preserve historic revisions and cannot delete or rewrite prior aggregate facts.
The existing strict JS parser rejects raw keys/invalid digests and scope; SQL additionally rejects unrelated scope,
invalid week, nonaggregate nested shapes and foreign evidence. No client rows, URLs, prompt text or raw captures.
DB snapshot bounds 5,000 rows/8MB **before aggregation**. A separate candidate authenticated read function uses the actual existing `view_enquiries` artist capability, ≤93 dated days, ≤100 rows and 1MB pre-aggregation page bound, keyset cursor and current revisions only. The candidate commit receipt is checked against property plus exact generation before/after and counts; a mismatch is unconfirmed, no retry.
The focused Node test exercises the real JS parser and merge with mock RPC only. The included SQL fixture is intended
for an empty disposable PostgreSQL 17 database named `geo_candidate_*`; run `psql -X -f test-geo-import-storage-candidate.sql`.
It checks actual store/replay/CAS/correction/global evidence and rolls back. The preceding initial source (809a1be6) SQL fixture ran in isolated in-memory PGlite 0.6.2 (PostgreSQL 19 WASM) from offline cache: PASS.
This refined registry/readback and generation-receipt delta is source-only and awaits the ordinary PostgreSQL 17 concurrent/authorization fixture; no repeat PGlite, Docker or VPS run.
Next after actual SQL acceptance and current protected CRM batch: allocate ordinary forward migration slot,
narrow service-only wrappers and actor-verified existing Worker upload/read route; then existing Marketing tab
with scope, source, coverage, current revisions. One actual closed-week admitted own-property export→import→exact replay
and readback, no production write or new registration before its own normal gates.

## Unmounted read client / presentation candidate
`geo-read-client-candidate.ts` reads only the eventual authenticated narrow RPC, with a
single explicitly admitted property/project/domain-set and actual artist (supplied by the
future registry-aware parent, not guessed from an export or a UI "all" scope). Whole closed
UTC weeks only, at most 93 days; exact page identity and generation are checked, current
rows are validated and projected to covered counts without raw evidence/digests. No rows
means no saved measurement, null means unknown. Each record's class denominator remains
separate; no aggregation across captures or claim about Google rank, AI answers or spend.
`geo-read-panel-candidate.tsx` is deliberately unmounted in specs/; the current Marketing
Hub remains unchanged. Generation change on a later page discards prior pages and offers
an explicit reload. The parent also supplies a non-secret auth-session epoch, not a token.
Late responses after scope/RPC/session change or unmount cannot overwrite the
new view; mismatched prior state is hidden immediately. Existing authenticated CRM client is injected; no browser service credential.
A future exact authenticated read RPC wrapper and trusted admitted-property registry
selection are required before mounting; the current private read function has no public
grant. Empty readback does not independently prove domains: they must originate in that
future owner-maintained registry, not user text. No upload, worker route, migration,
registry exposure, live data or production change in this delta.
One focused Node synthetic test uses the actual #1729 parser/merge fixture and current
candidate page shape to validate scope mismatch, real zero versus null, empty state,
generation restart and no pre-admission call; no claim of actual mounted React or PG17
readback. The TS client typechecks against existing modern browser APIs.
