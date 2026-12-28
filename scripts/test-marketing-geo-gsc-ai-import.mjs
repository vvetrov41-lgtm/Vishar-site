import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  currentGeoGscAiRecords, importGeoGscAiExport, mergeGeoGscAiExport, parseGeoGscAiExport,
} from '../workers/lib/marketing-geo-gsc-ai-import.mjs';
import { geoDigest, parseGeoHubExport } from '../workers/lib/marketing-geo-import.mjs';

// The first two files were written by the real exporter (Vishar-GEO-Operations
// geo_gsc_ai_export.py at 2e632d0d) from made-up counts for an invented project;
// the second is its correction of the first.
const read = (name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const firstText = read('geo-hub-gsc-ai-export-v1.synthetic');
const first = await parseGeoGscAiExport(firstText);
const second = await parseGeoGscAiExport(read('geo-hub-gsc-ai-export-v1.correction'));
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const admission = { property: 'studio-1', project: 'p0', gsc_property: 'sc-domain:studio.example', artist_id: A };
const allowed = { artistId: A, admission };
const refuses = (code, work) => assert.rejects(work, (error) => error.code === code, code);
const seal = async (value) => ({ ...value, digest: await geoDigest(value) });
const edit = async (document, scope, change) => seal({ ...document, records: await Promise.all(document.records.map(
  (record) => (record.scope === scope ? seal({ ...record, ...change }) : record))) });
const only = async (document, scope, reason) => seal({ ...document, unknown: { [scope]: reason },
  records: document.records.filter((record) => record.scope !== scope) });

// The two contracts stay apart.
await refuses('file_altered', parseGeoHubExport(firstText));
await refuses('file_altered', parseGeoGscAiExport(read('geo-hub-export-v1.synthetic')));

// Strict reading: duplicates, alteration, size, and nothing claimed beyond the contract.
await refuses('duplicate_key', parseGeoGscAiExport(firstText.replace('"property": "studio-1"', '"property": "x", "property": "studio-1"')));
await refuses('file_altered', parseGeoGscAiExport(firstText.replace('"studio-1"', '"studio-2"')));
await refuses('file_size', parseGeoGscAiExport(`${firstText}${' '.repeat(20_000)}`));
for (const change of [{ source: 'websearch' }, { surface: 'retrieval' }, { timezone: 'UTC' },
  { provenance: 'verified' }, { data_state: 'final' }, { final_through: '2026-12-27' }, { period_complete: true },
  { position: 4 }, { brand_classification: 'branded' }, { ai_mode_vs_ai_overviews: 0 },
  { gsc_property: 'studio.example' }, { profile: 'audit-x' }]) {
  await refuses('file_shape', mergeGeoGscAiExport(new Map(), await seal({ ...first, ...change }), allowed));
}
await refuses('file_altered', mergeGeoGscAiExport(new Map(), await seal({ ...first, query: 'x' }), allowed));
await refuses('file_period', mergeGeoGscAiExport(new Map(),
  await seal({ ...first, period: { ...first.period, start: '2026-12-22', end: '2026-12-28' } }), allowed));
await refuses('file_scopes', mergeGeoGscAiExport(new Map(), await seal({ ...first, records: [first.records[0]] }), allowed));
await refuses('record_counts', mergeGeoGscAiExport(new Map(), await edit(first, 'gbr', { impressions: null }), allowed));
await refuses('record_revision', mergeGeoGscAiExport(new Map(), await edit(first, 'gbr', { run_id: '2026-12-21.gbr.r2' }), allowed));
await refuses('gbr_above_worldwide', mergeGeoGscAiExport(new Map(), await edit(first, 'gbr', { impressions: 91 }), allowed));

// Only the server's own binding admits a file, Search Console property included.
for (const bad of [{ artistId: B, admission }, { artistId: A, admission: { ...admission, artist_id: B } },
  { artistId: A, admission: { ...admission, project: 'other' } },
  { artistId: A, admission: { ...admission, gsc_property: 'sc-domain:other.example' } },
  { artistId: A, admission: null }]) {
  await refuses('not_admitted', mergeGeoGscAiExport(new Map(), first, bad));
}

let store = new Map();
const transact = async (_, apply) => { store = await apply(store); };
const load = (text) => importGeoGscAiExport(text, { artistId: A, admissionFor: async () => admission, transact });

const added = await load(firstText);
assert.deepEqual(added, { added: 2, same: 0, replaced: 0, file_digest: first.digest, unknown: {} });
assert.deepEqual(await load(firstText), { ...added, added: 0, same: 2 }, 'an exact resend changes nothing');
assert.equal((await load(read('geo-hub-gsc-ai-export-v1.correction'))).replaced, 2);
assert.equal(store.size, 4, 'history is kept');
assert.equal((await load(firstText)).same, 2, 'an older file cannot roll a correction back');
assert.deepEqual(currentGeoGscAiRecords(store, { artistId: A, property: 'studio-1' })
  .map(({ record, period }) => [record.scope, record.basis, record.impressions, period.timezone]), [
  ['gbr', 'country_row_of_unfiltered_request', 11, 'America/Los_Angeles'],
  ['worldwide', 'request_totals', 95, 'America/Los_Angeles'],
]);

// A contradiction holds: a changed reading under the same run, a correction with
// no lineage, a held number that turns unknown, and evidence from another week.
const changed = await edit(second, 'worldwide', { impressions: 96 });
await refuses('changed_without_revision', mergeGeoGscAiExport(store, changed, allowed));
await refuses('missing_lineage', mergeGeoGscAiExport(new Map(), second, allowed));
const third = await edit(second, 'worldwide',
  { revision: 3, run_id: '2026-12-21.worldwide.r3', supersedes: '2026-12-21.worldwide.r2', impressions: 99 });
await refuses('held_scope_now_unknown', mergeGeoGscAiExport(store, await only(third, 'gbr', 'no_totals'), allowed));
const nextWeek = await seal({ ...first, period: { ...first.period, start: '2026-12-28', end: '2027-01-03' },
  records: await Promise.all(first.records.map((record) => seal({ ...record, run_id: `2026-12-28.${record.scope}` }))) });
await refuses('evidence_of_another_scope', mergeGeoGscAiExport(store, nextWeek, allowed));

// Unknown stays unknown: no record, and never a zero.
const gap = await mergeGeoGscAiExport(new Map(), await only(first, 'gbr', 'no_gbr_row'), allowed);
assert.deepEqual(currentGeoGscAiRecords(gap.held, { artistId: A, property: 'studio-1' }).map((e) => e.record.scope), ['worldwide']);

console.log('marketing GEO generative AI import: ok');
