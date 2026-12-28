#!/usr/bin/env node
// One migration already applied in production cannot live in this public
// repository. The release runner gets it from an owner-managed environment
// secret, only so that the ledger checks see its version, and removes it again.
// Nothing here prints the SQL, and the workflow places it after the local
// database is gone, so no step executes it.
import { createHash } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CAPTION_HISTORY } from './verify-today-db-release.mjs';

const MIGRATIONS = fileURLToPath(new URL('../supabase/migrations/', import.meta.url));

export function placeHistory(encoded, history = CAPTION_HISTORY, dir = MIGRATIONS) {
  if (!/^[0-9a-f]{64}$/.test(history.sha256 ?? '')) {
    throw new Error('The sha256 of ' + history.version + ' is not pinned yet; release blocked');
  }
  const text = (encoded ?? '').replace(/\s+/g, '');
  if (!text) throw new Error('The secret holding ' + history.version + ' is not set; release blocked');
  const bytes = Buffer.from(text, 'base64');
  if (createHash('sha256').update(bytes).digest('hex') !== history.sha256) {
    throw new Error('The secret does not hold the pinned SQL of ' + history.version + '; release blocked');
  }
  writeFileSync(join(dir, history.file), bytes, { flag: 'wx', mode: 0o600 });
}

export function removeHistory(history = CAPTION_HISTORY, dir = MIGRATIONS) {
  rmSync(join(dir, history.file), { force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, ...extra] = process.argv.slice(2);
    if (extra.length || (mode !== '--place' && mode !== '--remove')) throw new Error('Expected --place or --remove');
    if (mode === '--place') placeHistory(process.env.HISTORICAL_MIGRATION_B64);
    else removeHistory();
    console.log('Private applied migration ' + (mode === '--place' ? 'placed and verified' : 'removed'));
  } catch (error) {
    console.error('::error::' + error.message);
    process.exitCode = 1;
  }
}
