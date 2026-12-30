// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3).
// Local seed CLI: the candidate's ONLY intake path.
//
//   node adapter/seed.mjs --db <sqlite-file> --fixtures <file.jsonl>
//
// Each input line is one intake object (see intake.mjs validateIntake()).
// The CLI loads fixtures through the SAME intake-validation code path the
// contract §1.3 specifies, writes accepted tasks into the SQLite DB, and
// prints one JSON result per line to stdout:
//
//   accepted:  {"accepted": true, "task_id": "...", "dedup_key": "cls:...",
//               "artist": "vladimir", "envelope_bytes": 1234, "redactions": {...}}
//   rejected:  {"dropped": "<reason>"}            (reason code ONLY, never payload)
//   duplicate: {"dropped": "duplicate", "duplicate": true, "dedup_key": "cls:..."}
//
// There is deliberately NO POST /v1/intake HTTP endpoint in this candidate:
// the CRM -> adapter intake transport remains a build decision per contract
// U-A6. The seed CLI is the candidate's stand-in for that transport, not a
// production intake API. It runs locally, takes no network input, and never
// wakes Muse: a rejection creates no task row and produces no wake signal —
// the rejection receipt IS the CRM's signal to keep the message visible as
// pending_review (contract §1.3 as amended phase 3).
//
// Synthetic data only. No real client data, no production writes.
import { readFileSync } from 'node:fs';
import { openDb } from './db.mjs';
import { validateIntake, insertTask, countCounter } from './intake.mjs';

function usage() {
  console.error('usage: node adapter/seed.mjs --db <sqlite-file> --fixtures <file.jsonl>');
  process.exit(2);
}

const args = process.argv.slice(2);
const dbIdx = args.indexOf('--db');
const fxIdx = args.indexOf('--fixtures');
if (dbIdx < 0 || fxIdx < 0) usage();
const dbPath = args[dbIdx + 1];
const fixturesPath = args[fxIdx + 1];
if (!dbPath || !fixturesPath) usage();

const db = openDb(dbPath);
const lines = readFileSync(fixturesPath, 'utf8').split('\n').filter((l) => l.trim().length > 0);
let accepted = 0;
let dropped = 0;
for (const line of lines) {
  let input;
  try {
    input = JSON.parse(line);
  } catch {
    console.log(JSON.stringify({ dropped: 'invalid-json' }));
    countCounter(db, 'invalid_spec_total');
    dropped++;
    continue;
  }
  const result = validateIntake(input, { db });
  if (!result.ok) {
    // Reason code only — never payload content (contract §1.3).
    console.log(JSON.stringify(result.duplicate
      ? { dropped: 'duplicate', duplicate: true, dedup_key: result.dedup_key }
      : { dropped: result.dropped }));
    if (result.dropped === 'hash-mismatch') countCounter(db, 'hash_mismatch_total');
    else if (result.dropped === 'secret-in-payload') countCounter(db, 'secret_in_payload_total');
    else if (result.dropped === 'oversize-payload') countCounter(db, 'oversize_total');
    else if (result.dropped === 'duplicate') countCounter(db, 'duplicates');
    else countCounter(db, 'invalid_spec_total');
    dropped++;
    continue;
  }
  insertTask(db, result, input.delivery_id);
  console.log(JSON.stringify({
    accepted: true,
    task_id: result.block.task_id,
    dedup_key: result.dedup_key,
    artist: result.payload.artist,
    envelope_bytes: result.envelope_bytes,
    redactions: result.redactions,
  }));
  accepted++;
}
console.error(`[seed] accepted=${accepted} dropped=${dropped} db=${dbPath}`);
db.close();
