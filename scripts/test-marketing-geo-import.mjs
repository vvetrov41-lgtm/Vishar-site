import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  currentGeoRecords, geoDigest, importGeoHubExport, mergeGeoHubExport, parseGeoHubExport,
} from '../workers/lib/marketing-geo-import.mjs';

// Both files were written by the real exporter (Vishar-GEO-Operations geo_export.py)
// from its synthetic test workspace; the second is its correction of the first.
const read = (name) => readFileSync(new URL(`./fixtures/geo-hub-export-v1.${name}.json`, import.meta.url), 'utf8');
const firstText = read('synthetic');
const first = await parseGeoHubExport(firstText);
const second = await parseGeoHubExport(read('correction'));
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const admission = { property: 'studio-1', project: 'p0', artist_id: A };
const allowed = { artistId: A, admission };
const refuses = (code, work) => assert.rejects(work, (error) => error.code === code, code);
const seal = async (value) => ({ ...value, digest: await geoDigest(value) });
const withRecords = async (document, ...changes) =>
  seal({ ...document, records: await Promise.all(changes.map((change) => seal({ ...document.records[0], ...change }))) });

// The file is read strictly.
await refuses('duplicate_key', parseGeoHubExport(firstText.replace('"property": "studio-1"', '"property": "x", "property": "studio-1"')));
await refuses('invalid_json', parseGeoHubExport(firstText.replace('"days": 7', '"days": 7.0')));
await refuses('file_altered', parseGeoHubExport(firstText.replace('"studio-1"', '"studio-2"')));
await refuses('file_altered', parseGeoHubExport(firstText.replace('{', '{"__proto__": 1,')));
// Unknown is null, not zero, even in a correctly resealed file.
const zero = structuredClone(first.records[0].classes);
zero.ambiguous.results.our_address = { yes: 0, of: 0 };
await refuses('record_denominator', mergeGeoHubExport(new Map(), await withRecords(first, { classes: zero }), allowed));

// Import, exact replay, correction, replay of the replaced file.
const empty = new Map();
const imported = await mergeGeoHubExport(empty, first, allowed);
assert.deepEqual([imported.added, empty.size, imported.held.size], [1, 0, 1]);
const replay = await mergeGeoHubExport(imported.held, first, allowed);
assert.deepEqual([replay.added, replay.same, replay.held], [0, 1, imported.held]);
await refuses('not_a_correction', mergeGeoHubExport(empty, second, allowed));
const corrected = await mergeGeoHubExport(imported.held, second, allowed);
assert.equal(corrected.replaced, 1);
assert.deepEqual((await mergeGeoHubExport(corrected.held, first, allowed)).held, corrected.held);
const scope = { artistId: A, property: 'studio-1' };
assert.deepEqual(currentGeoRecords(corrected.held, scope).map((entry) => entry.record.revision), [2]);
assert.deepEqual(currentGeoRecords(corrected.held, { ...scope, artistId: B }), []);
const changed = await withRecords(first, { coverage: { ...first.records[0].coverage, attempted: 2 }, locale: 'other' });
await refuses('changed_without_revision', mergeGeoHubExport(imported.held, changed, allowed));
const moved = await withRecords(second, { locale: 'other' });
await refuses('not_a_correction', mergeGeoHubExport(imported.held, moved, allowed));

// All or none: one good new record next to a bad one stores nothing.
const otherRun = { evidence: `e-${'0'.repeat(32)}`, run_id: `2026-12-14.${'0'.repeat(32)}` };
const mixed = await withRecords(first, otherRun, { locale: 'other' });
await refuses('changed_without_revision', mergeGeoHubExport(imported.held, mixed, allowed));
assert.equal(imported.held.size, 1);

// Admission is the server's; projects and artists do not cross.
for (const wrong of [
  { artistId: B, admission },
  { artistId: A, admission: { ...admission, project: 'p1' } },
  { artistId: A, admission: undefined },
]) await refuses('not_admitted', mergeGeoHubExport(empty, first, wrong));
await refuses('property_of_another_project', mergeGeoHubExport(imported.held, first,
  { artistId: B, admission: { ...admission, artist_id: B } }));
const elsewhere = await seal({ ...first, property: 'studio-2' });
await refuses('evidence_of_another_scope', mergeGeoHubExport(imported.held, elsewhere,
  { artistId: A, admission: { ...admission, property: 'studio-2' } }));

// The store seam commits the returned state or nothing.
let stored = new Map();
const store = {
  artistId: A,
  admissionFor: async (property) => (property === admission.property ? admission : undefined),
  transact: async (_keys, apply) => { stored = await apply(stored); },
};
assert.deepEqual(await importGeoHubExport(firstText, store), { added: 1, same: 0, replaced: 0 });
// A refused admission never reaches the store: nothing is read or locked.
let reached = 0;
const spy = { ...store, transact: async () => { reached += 1; } };
for (const wrong of [
  { artistId: B },
  { admissionFor: async () => undefined },
  { admissionFor: async () => ({ ...admission, project: 'p1' }) },
]) await refuses('not_admitted', importGeoHubExport(firstText, { ...spy, ...wrong }));
assert.equal(reached, 0);
assert.equal(stored.size, 1);

console.log('marketing geo import tests passed');
