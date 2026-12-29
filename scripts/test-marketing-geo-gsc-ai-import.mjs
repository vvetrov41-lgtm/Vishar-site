import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  currentGeoGscAiRecords, mergeGeoGscAiExport, parseGeoGscAiExport,
} from '../workers/lib/marketing-geo-gsc-ai-import.mjs';
import { geoDigest, parseGeoHubExport } from '../workers/lib/marketing-geo-import.mjs';

// The four fixtures were written by the real exporter (Vishar-GEO-Operations
// geo_gsc_ai_export.py: v1 at 2e632d0d, v2 at candidate a6ec4831) from the same
// made-up counts for an invented project; each correction revises its first file.
const read = (name) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const firstText = read('geo-hub-gsc-ai-export-v1.synthetic');
const first = await parseGeoGscAiExport(firstText);
const second = await parseGeoGscAiExport(read('geo-hub-gsc-ai-export-v1.correction'));
const firstV2 = await parseGeoGscAiExport(read('geo-hub-gsc-ai-export-v2.synthetic'));
const secondV2 = await parseGeoGscAiExport(read('geo-hub-gsc-ai-export-v2.correction'));
assert.deepEqual([firstV2.records, secondV2.records], [first.records, second.records], 'records carry no timezone');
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

// Coercion may not stand in for the exact strings, however well the file is sealed.
for (const change of [{ not_measured: [['pages'], ['queries']] }, { not_measured: ['queries', 'pages'] },
  { not_measured: ['pages,queries'] }, { schema: ['geo-hub-gsc-ai-export-v2'] }]) {
  await assert.rejects(parseGeoGscAiExport(JSON.stringify(await seal({ ...first, ...change }))),
    (error) => ['file_altered', 'file_shape'].includes(error.code));
}
for (const unknown of [{ 'gbr,worldwide': 'missing' }, { gbr: 'missing' }, { gbr: ['missing'], worldwide: 'missing' }]) {
  await refuses('file_scopes', parseGeoGscAiExport(JSON.stringify(await seal({ ...first, records: [], unknown }))));
}

// Only the three exact schema and timezone triples.
for (const [document, zone] of [[first, 'America/Los_Angeles'], [firstV2, 'UTC']]) {
  await refuses('file_period', mergeGeoGscAiExport(new Map(),
    await seal({ ...document, period: { ...document.period, timezone: zone } }), allowed));
}

let store = new Map();
const load = async (text) => {
  const { held, ...done } = await mergeGeoGscAiExport(store, await parseGeoGscAiExport(text), allowed);
  store = held;
  return done;
};

const added = await load(firstText);
assert.deepEqual(added, { added: 2, same: 0, replaced: 0 });
assert.ok([...store.values()].every((entry) => entry.file_digest === first.digest && !entry.seen_v2));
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

// v1 then v2 of the same reading: nothing is counted again, and from then on the
// legacy form can replay what is held but cannot change it.
const load2 = async (held, document) => mergeGeoGscAiExport(held, document, allowed);
let mixed = (await load2(new Map(), first)).held;
const crossed = await load2(mixed, firstV2);
assert.deepEqual([crossed.added, crossed.same, crossed.replaced], [0, 2, 0]);
mixed = crossed.held;
assert.ok([...mixed.values()].every((entry) => entry.seen_v2 && entry.file_digest === first.digest));
assert.equal((await load2(mixed, first)).same, 2);
await refuses('legacy_after_v2', load2(mixed, second));
mixed = (await load2(mixed, secondV2)).held;
assert.equal(mixed.size, 4, 'history is kept');
assert.equal((await load2(mixed, second)).same, 2, 'an exact legacy replay stays a no-op');
const later = await edit(second, 'worldwide',
  { revision: 3, run_id: '2026-12-21.worldwide.r3', supersedes: '2026-12-21.worldwide.r2', impressions: 99 });
await refuses('legacy_after_v2', load2(mixed, later));
// A v2 sighting of an older record marks the current one too.
const marked = (await load2((await load2((await load2(new Map(), first)).held, second)).held, firstV2)).held;
await refuses('legacy_after_v2', load2(marked, later));

// Unknown stays unknown: no record, and never a zero.
const gap = await mergeGeoGscAiExport(new Map(), await only(first, 'gbr', 'no_gbr_row'), allowed);
assert.deepEqual(currentGeoGscAiRecords(gap.held, { artistId: A, property: 'studio-1' }).map((e) => e.record.scope), ['worldwide']);

console.log('marketing GEO generative AI import: ok');
