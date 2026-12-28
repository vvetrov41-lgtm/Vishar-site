# GEO generative AI import (`geo-hub-gsc-ai-export-v1`): HOLD, not mounted

`workers/lib/marketing-geo-gsc-ai-import.mjs` validates one exported week and merges it in memory. Nothing imports it: no route, flag, table, grant or screen. The exporter and its contract are in the GEO operations repository (`geo_gsc_ai_export.py`, `import-contract.md`, at `2e632d0d`).

## What the module decides

- Exact schema, `source` `gsc`, `surface` `generative_ai`, days of a Monday-to-Sunday Pacific week.
- `provenance` and `data_state` must say "saved by a person, not verified". `final_through`, `period_complete`, `position`, `brand_classification` and `ai_mode_vs_ai_overviews` must be `null`.
- The server supplies the artist and the admission `{ property, project, gsc_property, artist_id }`.
- `worldwide` and `gbr` are separate records, each with its `basis`. Nothing adds them. A scope that was not measured has a reason, never a zero.
- Exact resend changes nothing. A correction is the next revision and history stays. A changed reading under the same run, a missing predecessor, a held scope that turns unknown, GBR above worldwide or evidence reused from another week holds the whole file.
- The exporter writes `period.timezone: "UTC"` next to a top-level `America/Los_Angeles`. The module requires both as written and stores the week as Pacific. Changing that belongs to the producer.

## Why the current store cannot take it

`20261227113000_marketing_geo_aggregate_hub.sql` accepts only `source = websearch`, `surface = retrieval`, a UTC week and the 16-key WebSearch record. Its registry binds a property to a project, an artist and a domain set, not to a Search Console property. Putting these counts there would fake a receipt, so they have no store.

## Smallest forward migration, as a separate reviewed change

1. A binding table: `property` (references the existing registry), `gsc_property` (unique), `enabled`, its own `generation`. Its owner-only admission function checks that the Search Console host is one of the registered domains.
2. A record table: `property`, `week_start`, `scope` (`worldwide`|`gbr`), `revision`, `run_id`, the record, `file_digest`, `replaced_by`; unique on `(property, week_start, scope, revision)`. A separate evidence table ties each reference to one property and week, because both scopes may share one.
3. A snapshot and a commit function, `service_role` only, with the same owner recheck, generation check and row bounds as the WebSearch ones. The commit also refuses a week that has not ended in `America/Los_Angeles`. No browser grants until a read function is reviewed.
4. Then, each on its own: the upload path behind its own default-off flag, and a read view that shows scope, basis and "not verified" beside every count.

The WebSearch tables, functions and parser stay as they are.
