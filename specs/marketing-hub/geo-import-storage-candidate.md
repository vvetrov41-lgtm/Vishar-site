# GEO aggregate store + gated existing CRM integration (branch only)
The existing `workers/lib/marketing-geo-import.mjs` remains the strict parser, canonical digest and merge authority.
The SQL is outside migrations. The draft now includes actual default-off existing Worker/UI wiring, but no real property mapping, grant, configuration, schedule or deployment.
The candidate uses the existing private PostgreSQL/artist membership architecture. The eventual existing CRM Worker
must verify the current owner session using Supabase Auth, take the actor ID from the verified JWT, and choose the artist
through existing CRM scope. Only its narrow service RPC wrapper may invoke these private candidates. Never expose a
generic service key or let browser callers supply actor identity. No new account credential or queue is proposed.
An explicit disabled server-owned property registry binds project and **exact domain set** to a real artist.
No automatic registration, no public audit or TattooGuide-to-artist inference. The separate private owner admission function rejects noncanonical domains, domain/subdomain overlap (even disabled properties), duplicate identity and any rebind; the global registry lock and absent table grants serialize admissions. A candidate authenticated read-only registry list is present; no public registration or grant. Registry updates require a reviewed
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
Next after actual SQL acceptance and current protected CRM batch: allocate ordinary forward migration slot and reviewed exact EXECUTE grants; prepare existing Worker and Admin release. One actual closed-week admitted own-property export→import→exact replay
and readback, no production write or new registration before its own normal gates.

## Default-off read client / presentation
`geo-read-client-candidate.ts` reads only the eventual authenticated narrow RPC, with a
single explicitly admitted property/project/domain-set and actual artist (supplied by the
authenticated admitted-property registry, not guessed from an export or a UI "all" scope). Whole closed
UTC weeks only, at most 93 days; exact page identity and generation are checked, current
rows are validated and projected to covered counts without raw evidence/digests. No rows
means no saved measurement, null means unknown. Each record's class denominator remains
separate; no aggregation across captures or claim about Google rank, AI answers or spend.
`admin/src/components/GeoReadPanelCandidate.tsx` is mounted only in the existing Marketing
GEO tab if `VITE_MARKETING_GEO_ENABLED=true` at build time; current production remains unchanged. Generation change on a later page discards prior pages and offers
an explicit reload. The parent also supplies a non-secret auth-session epoch, not a token.
Late responses after scope/RPC/session change or unmount cannot overwrite the
new view; mismatched prior state is hidden immediately. Existing authenticated CRM client is injected; no browser service credential.
Candidate public read/list wrappers remain revoked from every API role. The actual UI selects a single property from the trusted list, not user text or export. Existing authenticated CRM API exposes only those two exact read calls. Empty readback does not independently prove domains: they originate in that registry.
One focused Node synthetic test uses the actual #1729 parser/merge fixture and current
candidate page shape to validate scope mismatch, real zero versus null, empty state,
generation restart and no pre-admission call; no claim of actual mounted React or PG17
readback. The TS client typechecks against existing modern browser APIs.

## Existing protected route and upload (branch only)
The existing tattooai Worker serves `api.vishartattoo.com`; the exact browser route
`/crm/marketing-geo-import` is dispatched only through its current entrypoint and returns
404 unless `MARKETING_GEO_IMPORT_ENABLED=true`. No new service, scheduled job, API key,
shared service-client allowlist expansion or fallback. Only the two existing CRM origins
are allowed. The actor comes from actual Supabase Auth `/auth/v1/user`, never from client
JSON, with the existing publishable key and current session token. Artist/property/week
selection headers constrain the strict raw export; both service RPC transactions recheck
owner and exact domain membership. Bounded body, rate limiter must be present, exact
two-name service RPC adapter using existing backend config, no automatic POST replay.
No raw capture/customer/link data passes the parser; no provider body returned.
The existing Marketing page now has a build-default-OFF GEO tab, separate from recipient
and advertising metrics. Select an explicit actual artist, then an admitted property and
closed UTC week. Owner upload is explicit, one JSON file, exact same selected scope.
Unconfirmed commit never claims rollback and blocks immediate repeat; refresh readback.
The actual source path is in the draft; no flag changes, grants, DB data or deployment.
One focused route fixture (real parser/merge with synthetic Auth/RPC) passed. Required
before release: actual PostgreSQL17 fixture against canonical helpers, real two-session
CAS/auth checks and normal Admin build/CI; reviewed grants only to the two authenticated
read wrappers and two service write wrappers after protected CRM release. Register only
explicit real owner-approved project/artist/domain bindings (no TattooGuide artist guess).
Then one actual existing closed-week export import→exact replay→Marketing Hub readback.

## Forward migration preparation (not released)
The exact reviewed SQL body is staged as forward migration
`20261227113000_marketing_geo_aggregate_hub.sql` with only bounded DDL settings and
four exact public-wrapper grants. All private helpers/tables remain revoked; zero
registry seeds. Actual canonical integration basis `417d8dd368cd1c5d16e59646e068c0c84ba00335`,
prior production ledger 473, exact local canonical source ledger 472 (private historical caption migration separately custodied), manifest 1220. The temporary draft-only existing CRM validation
job checked exact head/base, starts its unique local PG17 Supabase stack with no linked
project, resets to prior canonical migrations, applies the candidate once, uses actual
canonical Auth and membership helpers, then verifies a real two-session lock wait with
stale 40001 and exact authorized readback. It emits only 10 function signature/hash lines
if every prior manifest entry is unchanged. Temporary private admission permission is
restored before manifest emission, only in disposable stack. Actual hosted run 52107072403/job 161121211854 at 12:17:52 UTC
confirmed canonical PG17 auth, exact registry/import/replay/readback and observed concurrent
lock wait/stale 40001, final authorized readback; every old 1220 manifest entry byte-identical
and 10 new signatures emitted. The committed 1230-entry manifest SHA-256 is
632d2cfa072ddbea57a63cbe1183fb87dafc4c304f0b9dc66cdfea5d76ea8147. The temporary lane
is removed; ordinary CI remains unchanged. This is disposable proof, not production permission.
Current production must still go through protected exact release and real owner registration/activation.
