# GEO aggregate import (`geo-hub-export-v1`)

`workers/lib/marketing-geo-import.mjs` validates one exported week and merges it. It is a pure module: nothing calls it yet, and nothing is stored or live.

The exporter and its import contract live in the GEO operations repository. The two fixtures under `scripts/fixtures/` were written by that exporter from synthetic data (an import and its correction).

## What the module decides

- Strict JSON (duplicate keys and non-integers refused), exact fields, record and file digests.
- The server supplies the acting artist and the property's admission `{ property, project, artist_id }`. The file's `property` is only a claim.
- Whole file or nothing. Exact resend is a no-op; a changed record under the same run is refused; a correction is the next revision of the same measurement.
- An unmeasured result is `null` over `0`. Records keep their own scope; the module adds no totals or rates.

## Not built

A real import needs, each as its own reviewed change:

1. an admitted store for entries and a server-owned property registry (schema, grants, RLS);
2. a transaction that satisfies `transact({ property, evidence }, apply)`: all entries of the property and of those evidence references, serialised against concurrent imports;
3. an authenticated upload path. Digests detect damage, not authorship;
4. a screen that shows each record's scope and coverage beside its counts.
