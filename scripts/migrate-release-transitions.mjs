#!/usr/bin/env node
// Shadow phase: export the approvedTransitions Map literal from
// verify-today-db-release.mjs into supabase/release-transitions/<from>.json.
// Comment lines directly above a pair become its `reason`; "PR #N" -> `pr`.
// Re-runnable: --check exits 1 if the directory differs from the literal.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRANSITIONS_DIR } from './release-transitions.mjs';

const GATE = resolve(dirname(fileURLToPath(import.meta.url)), 'verify-today-db-release.mjs');

export function extractLegacyTransitions(gateSource = readFileSync(GATE, 'utf8')) {
  const start = gateSource.indexOf('const approvedTransitions = new Map([');
  const end = gateSource.indexOf(']);', start);
  if (start < 0 || end < 0) throw new Error('approvedTransitions literal not found');
  const entries = [];
  let comment = [];
  for (const raw of gateSource.slice(start, end).split('\n').slice(1)) {
    const line = raw.trim();
    if (line.startsWith('//')) { comment.push(line.replace(/^\/\/\s?/, '')); continue; }
    const pair = line.match(/^\['(\d{14})',\s*'(\d{14})'\],?$/);
    if (pair) {
      const reason = comment.join(' ').trim() || 'Legacy transition without a comment in the Map literal.';
      const pr = reason.match(/PR #(\d+)/);
      entries.push({ from: pair[1], to: pair[2], reason, ...(pr ? { pr: Number(pr[1]) } : {}) });
      comment = [];
    } else if (line) throw new Error(`Unparsed line in literal: ${line}`);
  }
  return entries;
}

const render = (e) => JSON.stringify(e, null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const entries = extractLegacyTransitions();
  if (process.argv[2] === '--check') {
    const want = new Map(entries.map((e) => [`${e.from}.json`, render(e)]));
    const have = existsSync(TRANSITIONS_DIR) ? readdirSync(TRANSITIONS_DIR) : [];
    const diff = [...want].filter(([n, t]) => !have.includes(n) || readFileSync(join(TRANSITIONS_DIR, n), 'utf8') !== t)
      .map(([n]) => n).concat(have.filter((n) => !want.has(n)));
    if (diff.length) { console.error('Shadow registry differs from the approvedTransitions literal:', diff.join(', '));
      console.error('Add the same pair to both, then run: node scripts/migrate-release-transitions.mjs');
      process.exit(1); }
    console.log(`Directory matches literal (${entries.length} transitions)`);
  } else {
    mkdirSync(TRANSITIONS_DIR, { recursive: true });
    for (const e of entries) writeFileSync(join(TRANSITIONS_DIR, `${e.from}.json`), render(e));
    console.log(`Wrote ${entries.length} transitions`);
  }
}
