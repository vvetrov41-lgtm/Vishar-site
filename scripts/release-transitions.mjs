#!/usr/bin/env node
// SHADOW PHASE: not read by the production gate. verify-today-db-release.mjs
// and its approvedTransitions literal remain the only release decision.
// Approved production migration transitions, one file per transition:
//   supabase/release-transitions/<from>.json = {"from","to","reason"[,"pr"]}
// The file is named after `from`, so two PRs that both claim the same live
// head collide in Git (a real conflict), while independent PRs never touch
// the same file. The loader is fail-closed: any malformed entry throws.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const TRANSITIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'release-transitions');
const VERSION = /^\d{14}$/;
const ALLOWED = new Set(['from', 'to', 'reason', 'pr']);
const REQUIRED = ['from', 'to', 'reason'];

export function parseTransition(name, text) {
  const match = name.match(/^(\d{14})\.json$/);
  if (!match) throw new Error(`Unexpected file in release transitions: ${name}`);
  let entry;
  try { entry = JSON.parse(text); } catch { throw new Error(`Invalid JSON: ${name}`); }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`Not an object: ${name}`);
  for (const key of Object.keys(entry)) if (!ALLOWED.has(key)) throw new Error(`Unknown field ${key}: ${name}`);
  for (const key of REQUIRED) if (!(key in entry)) throw new Error(`Missing field ${key}: ${name}`);
  const { from, to, reason, pr } = entry;
  if (typeof from !== 'string' || !VERSION.test(from)) throw new Error(`Bad from: ${name}`);
  if (typeof to !== 'string' || !VERSION.test(to)) throw new Error(`Bad to: ${name}`);
  if (from !== match[1]) throw new Error(`File name must equal from: ${name}`);
  if (to <= from) throw new Error(`Transition must move forward: ${name}`);
  if (typeof reason !== 'string' || !reason.trim()) throw new Error(`Empty reason: ${name}`);
  if (pr !== undefined && !(Number.isInteger(pr) && pr > 0)) throw new Error(`Bad pr: ${name}`);
  return { from, to };
}

export function loadApprovedTransitions(dir = TRANSITIONS_DIR) {
  const names = readdirSync(dir).sort();
  if (!names.length) throw new Error('No approved transitions; refusing production mutation');
  const map = new Map();
  const targets = new Set();
  for (const name of names) {
    const { from, to } = parseTransition(name, readFileSync(join(dir, name), 'utf8'));
    // from is unique by file name; a shared `to` would admit one migration
    // from two different heads, which the Map literal never did.
    if (targets.has(to)) throw new Error(`Duplicate target ${to}`);
    targets.add(to);
    map.set(from, to);
  }
  return map;
}

// Same algorithm as verifyTodayLineage(), with the transition table injected.
export function verifyLineageWith(source, approvedTransitions) {
  const rows = source.replaceAll('`', '').split('\n').map((line) => line.match(/^\s*(\d*)\s*\|\s*(\d*)\s*\|/)).filter(Boolean);
  if (!rows.length) throw new Error('No migration state; refusing production mutation');
  const local = rows.map((r) => r[1]).filter(Boolean);
  const remote = rows.map((r) => r[2]).filter(Boolean);
  const expectedPending = approvedTransitions.get(remote.at(-1));
  if (!expectedPending) throw new Error('Production migration head changed');
  if (remote.some((version) => !local.includes(version))) throw new Error('Production contains unknown migration history');
  const pending = local.filter((version) => !remote.includes(version));
  if (pending.length !== 1 || pending[0] !== expectedPending) throw new Error('Expected exactly the approved ordered single migration');
  if (pending[0] <= remote.at(-1)) throw new Error('Out-of-order production migration');
  return pending[0];
}

// Rollback aid: print the directory as the legacy Map literal body.
export function emitLiteral(map) {
  return [...map].map(([from, to]) => `    ['${from}', '${to}'],`).join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--emit-literal') console.log(emitLiteral(loadApprovedTransitions()));
  else console.log(`Loaded ${loadApprovedTransitions().size} approved transitions`);
}
