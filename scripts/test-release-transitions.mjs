// Shadow-phase tests: the per-file transition registry must give exactly the
// same release decision as the legacy approvedTransitions Map literal.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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

// 3. Decision equivalence on a FROZEN case set built from the 89 legacy
// transitions only, so later transition files do not change it. The golden
// digest was written once from the unchanged legacy gate on f5ec5b3; in the
// gate switch phase the same digest must come from verifyTodayLineage itself.
const goldenPath = 'scripts/release-transitions-golden.json';
const outcome = (fn) => { try { return { ok: fn() }; } catch (e) { return { err: e.message }; } };
const ledger = (local, remote) => [' Local | Remote | Time',
  ...[...new Set([...local, ...remote])].sort().map((v) => ` ${local.includes(v) ? v : ''} | ${remote.includes(v) ? v : ''} | t`)].join('\n');
const bump = (v, s) => String(Number(v) + s).padStart(14, '0');
function frozenCases(table) {
  const out = [];
  for (const [from, to] of table) {
    out.push(ledger([from, to], [from]));                       // approved next
    out.push(ledger([from, to, bump(to, 1)], [from]));          // extra pending
    out.push(ledger([from, bump(to, 1)], [from]));              // wrong next
    out.push(ledger([from], [from]));                           // nothing pending
    out.push(ledger([from, to], [from, bump(from, -1)]));       // unknown remote history
    out.push(ledger([bump(from, -1), from, to], [bump(from, -1), from])); // longer history
    out.push(ledger([from, to].map((v) => `\`${v}\``), [`\`${from}\``])); // markdown ledger
  }
  const versions = [...new Set([...table.keys(), ...table.values()])].sort();
  const pool = [...versions, ...versions.slice(0, 20).map((v) => bump(v, 1)), ...versions.slice(-20).map((v) => bump(v, 1))];
  let seed = 20261204;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 20000; i++) {
    const remote = [...new Set(Array.from({ length: 1 + rnd(3) }, () => pool[rnd(pool.length)]))].sort();
    const extra = rnd(4) ? [table.get(remote.at(-1)) ?? pool[rnd(pool.length)]] : [];
    if (!rnd(5)) extra.push(pool[rnd(pool.length)]);
    out.push(ledger(rnd(10) ? [...remote, ...extra] : [...remote.slice(1), ...extra], remote));
  }
  out.push('', ' Local | Remote | Time');
  return out;
}
const sha = (x) => createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex');
function digest(cases, decide) {
  const outcomes = cases.map((c) => outcome(() => decide(c)));
  return { cases: cases.length, accepted: outcomes.filter((o) => 'ok' in o).length, outcomesSha256: sha(outcomes) };
}

if (process.argv[2] === '--write-golden') {
  // Run once, on the unchanged legacy gate, before any gate switch.
  const pairs = [...legacyMap].sort();
  const cases = frozenCases(legacyMap);
  writeFileSync(goldenPath, JSON.stringify({ source: 'verifyTodayLineage Map literal @ f5ec5b3',
    legacyPairs: pairs.length, legacyPairsSha256: sha(pairs), ...digest(cases, verifyTodayLineage) }, null, 2) + '\n');
  console.log('Golden written'); process.exit(0);
}
const golden = JSON.parse(readFileSync(goldenPath, 'utf8'));
// Legacy history is frozen: the registry must still contain all 89 pairs.
const legacyFroms = [...legacyMap.keys()];
const frozen = new Map(legacyFroms.map((f) => [f, registry.get(f)]));
assert.equal(sha([...frozen].sort()), golden.legacyPairsSha256, 'legacy transitions were edited or removed');
const cases = frozenCases(frozen);
// Legacy gate (phase 1) and registry-driven decision both reproduce the golden.
assert.deepEqual(digest(cases, verifyTodayLineage), { cases: golden.cases, accepted: golden.accepted, outcomesSha256: golden.outcomesSha256 });
assert.deepEqual(digest(cases, (c) => verifyLineageWith(c, frozen)), { cases: golden.cases, accepted: golden.accepted, outcomesSha256: golden.outcomesSha256 });
// Diagnostics: first differing case, if any, against the live registry.
for (const c of cases) assert.deepEqual(outcome(() => verifyLineageWith(c, registry)), outcome(() => verifyTodayLineage(c)), `decision differs for:\n${c}`);
const accepted = golden.accepted;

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

console.log(`Release transitions registry: ${registry.size} transitions; ${golden.cases} frozen decision cases (${accepted} accepted) match the golden from the legacy gate`);
