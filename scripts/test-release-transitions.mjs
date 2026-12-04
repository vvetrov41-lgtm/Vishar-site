// PROTOTYPE tests: the per-file transition registry must give exactly the
// same release decision as the legacy approvedTransitions Map literal.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyTodayLineage } from './verify-today-db-release.mjs';
import { loadApprovedTransitions, verifyLineageWith, emitLiteral, parseTransition } from './release-transitions.mjs';
import { extractLegacyTransitions } from './migrate-release-transitions.mjs';

const legacy = extractLegacyTransitions();
const legacyMap = new Map(legacy.map((e) => [e.from, e.to]));
const registry = loadApprovedTransitions();

// 1. Parity of the tables themselves.
assert.equal(legacyMap.size, legacy.length, 'legacy literal has duplicate from keys');
assert.deepEqual([...registry].sort(), [...legacyMap].sort());

// 2. Every target is a committed migration file.
const migrations = new Set(readdirSync('supabase/migrations').map((n) => n.slice(0, 14)));
for (const to of registry.values()) assert.ok(migrations.has(to), `no migration file for ${to}`);

// 3. Decision equivalence: same return value or same error, case by case.
const outcome = (fn) => { try { return { ok: fn() }; } catch (e) { return { err: e.message }; } };
const ledger = (local, remote) => [' Local | Remote | Time',
  ...[...new Set([...local, ...remote])].sort().map((v) => ` ${local.includes(v) ? v : ''} | ${remote.includes(v) ? v : ''} | t`)].join('\n');
let cases = 0, accepted = 0;
function same(source) {
  const a = outcome(() => verifyTodayLineage(source));
  const b = outcome(() => verifyLineageWith(source, registry));
  assert.deepEqual(b, a, `decision differs for:\n${source}`);
  cases++; if ('ok' in a) accepted++;
}
const bump = (v, s) => String(Number(v) + s).padStart(14, '0');
for (const [from, to] of registry) {
  same(ledger([from, to], [from]));                       // approved next
  same(ledger([from, to, bump(to, 1)], [from]));          // extra pending
  same(ledger([from, bump(to, 1)], [from]));              // wrong next
  same(ledger([from], [from]));                           // nothing pending
  same(ledger([from, to], [from, bump(from, -1)]));       // unknown remote history
  same(ledger([bump(from, -1), from, to], [bump(from, -1), from])); // longer history
  same(ledger([from, to].map((v) => `\`${v}\``), [`\`${from}\``])); // markdown ledger
}
// Seeded fuzz over real versions plus near misses.
const versions = [...new Set([...registry.keys(), ...registry.values()])].sort();
const pool = [...versions, ...versions.slice(0, 20).map((v) => bump(v, 1))];
let seed = 20261204;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
for (let i = 0; i < 20000; i++) {
  const remote = [...new Set(Array.from({ length: 1 + rnd(3) }, () => pool[rnd(pool.length)]))].sort();
  const head = remote.at(-1);
  const extra = rnd(4) ? [registry.get(head) ?? pool[rnd(pool.length)]] : [];
  if (!rnd(5)) extra.push(pool[rnd(pool.length)]);
  const local = rnd(10) ? [...remote, ...extra] : [...remote.slice(1), ...extra];
  same(ledger(local, remote));
}
same(''); same(' Local | Remote | Time');
assert.ok(accepted >= registry.size, 'fuzz must also cover accepted releases');

// 4. Loader is fail-closed.
const good = { from: '20261204111400', to: '20261204160000', reason: 'x' };
assert.deepEqual(parseTransition('20261204111400.json', JSON.stringify(good)), { from: good.from, to: good.to });
for (const [name, body] of [
  ['20261204111400.json', '{'],
  ['20261204111400.json', '[]'],
  ['20261204111400.json', JSON.stringify({ ...good, extra: 1 })],
  ['20261204111400.json', JSON.stringify({ from: good.from, to: good.to })],
  ['20261204111400.json', JSON.stringify({ ...good, reason: ' ' })],
  ['20261204111401.json', JSON.stringify(good)],
  ['20261204111400.json', JSON.stringify({ ...good, to: good.from })],
  ['20261204111400.json', JSON.stringify({ ...good, to: '2026120416' })],
  ['20261204111400.json', JSON.stringify({ ...good, pr: '1465' })],
  ['README.md', JSON.stringify(good)],
]) assert.throws(() => parseTransition(name, body), undefined, `${name} ${body}`);
const dir = mkdtempSync(join(tmpdir(), 'transitions-'));
try {
  assert.throws(() => loadApprovedTransitions(dir), /No approved transitions/);
  writeFileSync(join(dir, '20261204111400.json'), JSON.stringify(good));
  writeFileSync(join(dir, '20261204111500.json'), JSON.stringify({ ...good, from: '20261204111500' }));
  assert.throws(() => loadApprovedTransitions(dir), /Duplicate target/);
} finally { rmSync(dir, { recursive: true }); }

// 5. Rollback aid round-trips to the same table.
const literal = new Map([...emitLiteral(registry).matchAll(/\['(\d{14})', '(\d{14})'\]/g)].map((m) => [m[1], m[2]]));
assert.deepEqual(literal, registry);

console.log(`Release transitions registry: ${registry.size} transitions, ${cases} decision cases (${accepted} accepted) identical to the Map literal`);
