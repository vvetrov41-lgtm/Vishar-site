// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3).
// SQLite store: schema, state transitions (contract §2–§5 as amended phase 3),
// re-signal sweep (§5.5), health counters (§7.4).
// Every multi-row transition runs in a single SQLite transaction.
// Lease timing uses ADAPTER SERVER time only; client timestamps are ignored.
import { DatabaseSync } from 'node:sqlite';
import { bumpGeneration, countCounter, getGeneration } from './intake.mjs';

export const LEASE_SECONDS = 2700; // 45 minutes, contract §2.1
export const RESIGNAL_SCHEDULE_MIN = [60, 120, 180]; // contract §5.5, max 3
export const VERSION = '0.3.0-phase3-candidate';

export function openDb(path) {
  const db = new DatabaseSync(path ?? ':memory:');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      dedup_key TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      rev INTEGER NOT NULL,
      spec_sha256 TEXT NOT NULL,
      payload_sha256 TEXT NOT NULL,
      kind TEXT NOT NULL,
      repo TEXT NOT NULL,
      branch TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      delivery TEXT NOT NULL,
      scope TEXT NOT NULL,
      deliverable TEXT NOT NULL,
      status TEXT NOT NULL,
      artist TEXT NOT NULL,
      channel TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      claimed_by TEXT,
      lease_until TEXT,
      claim_epoch INTEGER NOT NULL DEFAULT 0,
      phase TEXT,
      signal_count INTEGER NOT NULL DEFAULT 0,
      signalled_at TEXT,
      result_json TEXT,
      routing TEXT,
      routing_reason TEXT,
      reported_at TEXT,
      redactions_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_artist_status ON tasks (artist, status);
    CREATE INDEX IF NOT EXISTS idx_tasks_task_id ON tasks (task_id, rev);
    CREATE TABLE IF NOT EXISTS receipts (
      dedup_key TEXT PRIMARY KEY,
      received_by TEXT NOT NULL,
      received_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      delivery_id TEXT PRIMARY KEY,
      dedup_key TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS crm_admissions (
      artist TEXT NOT NULL, event_id TEXT NOT NULL, input_digest TEXT NOT NULL,
      dedup_key TEXT NOT NULL UNIQUE REFERENCES tasks(dedup_key),
      PRIMARY KEY(artist,event_id)
    );
    CREATE TABLE IF NOT EXISTS provider_map (
      local_ref TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      dedup_key TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS counters (
      name TEXT PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedup_key TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT NOT NULL,
      actor TEXT NOT NULL,
      at TEXT NOT NULL
    );
  `);
  return db;
}

export function nowIso() {
  return new Date().toISOString();
}

// Lazy lease expiry: a claimed task whose lease has passed returns to `queued`.
// Runs inside the caller's transaction when one is open, else its own.
// Returns the (possibly updated) task row.
export function expireLeaseIfNeeded(db, task) {
  if (!task) return null;
  if (task.status === 'claimed' && task.lease_until && task.lease_until <= nowIso()) {
    db.prepare("UPDATE tasks SET status = 'queued', claimed_by = NULL, lease_until = NULL, phase = NULL, updated_at = ? WHERE dedup_key = ?")
      .run(nowIso(), task.dedup_key);
    audit(db, task.dedup_key, 'claimed', 'queued', 'adapter');
    return { ...task, status: 'queued', claimed_by: null, lease_until: null, phase: null };
  }
  return task;
}

export function getTask(db, dedupKey) {
  const task = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
  return expireLeaseIfNeeded(db, task);
}

export function audit(db, dedupKey, fromState, toState, actor) {
  db.prepare('INSERT INTO audit (dedup_key, from_state, to_state, actor, at) VALUES (?,?,?,?,?)')
    .run(dedupKey, fromState, toState, actor, nowIso());
}

// Re-signal sweep (contract §5.5): queued tasks unclaimed for >60 min get a
// generation bump + signal_count++ at 60/120/180 min after queueing, max 3;
// after the 3rd exhausted signal the task becomes `stale`. Called by the
// adapter infrastructure timer in production; in the candidate it is a
// plain function the tests (and the runbook's manual step) invoke.
// Returns { signalled: [dedup_key...], staled: [dedup_key...] }.
export function resignalSweep(db, at = new Date()) {
  const signalled = [];
  const staled = [];
  const rows = db.prepare("SELECT * FROM tasks WHERE status = 'queued'").all();
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const task of rows) {
      const queuedAt = new Date(task.created_at);
      const ageMin = (at - queuedAt) / 60000;
      const nextSignalAt = RESIGNAL_SCHEDULE_MIN[task.signal_count];
      if (nextSignalAt === undefined) {
        // All 3 signals exhausted with no claim -> stale.
        db.prepare("UPDATE tasks SET status = 'stale', updated_at = ? WHERE dedup_key = ?").run(nowIso(), task.dedup_key);
        audit(db, task.dedup_key, 'queued', 'stale', 'adapter');
        countCounter(db, 'stale_tasks');
        bumpGeneration(db);
        staled.push(task.dedup_key);
        continue;
      }
      if (ageMin >= nextSignalAt) {
        db.prepare('UPDATE tasks SET signal_count = signal_count + 1, signalled_at = ?, updated_at = ? WHERE dedup_key = ?')
          .run(nowIso(), nowIso(), task.dedup_key);
        bumpGeneration(db);
        signalled.push(task.dedup_key);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  return { signalled, staled };
}

// Health counters (contract §7.4): counts only, no IDs, no metadata.
export function healthCounters(db) {
  const byStatus = db.prepare('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all();
  const c = { queued: 0, claimed: 0, reported: 0, done: 0, pending_review: 0, stale: 0, revoked: 0, superseded: 0 };
  for (const row of byStatus) {
    if (row.status === 'claimed') c.claimed = row.n;
    else if (Object.hasOwn(c, row.status)) c[row.status] = row.n;
  }
  const reportedUnconfirmed = db.prepare(
    "SELECT COUNT(*) AS n FROM tasks WHERE status IN ('reported','pending_review') AND dedup_key NOT IN (SELECT dedup_key FROM receipts)",
  ).get().n;
  const named = db.prepare('SELECT name, value FROM counters').all();
  const counters = { ...c, reported_unconfirmed: reportedUnconfirmed };
  const names = [
    'duplicates', 'hash_mismatch_total', 'invalid_spec_total', 'secret_in_payload_total',
    'claim_unknown_total', 'stale_tasks', 'artist_mismatch_total', 'oversize_total',
    'forbidden_field_total', 'payload_digest_mismatch_total', 'report_conflict_total',
  ];
  for (const n of names) counters[n] = 0;
  for (const row of named) counters[row.name] = row.value;
  return counters;
}

// --- TEST-ONLY helpers ------------------------------------------------------
// These are exported for the test suite only. They are NEVER exposed as HTTP
// endpoints. Lease expiry is tested by moving the stored lease, never by
// waiting 45 minutes (see README §6).
export function __testExpireLease(db, dedupKey) {
  db.prepare('UPDATE tasks SET lease_until = ? WHERE dedup_key = ?')
    .run(new Date(Date.now() - 1000).toISOString(), dedupKey);
}
export function __testAgeTask(db, dedupKey, minutesAgo) {
  const at = new Date(Date.now() - minutesAgo * 60000).toISOString();
  db.prepare('UPDATE tasks SET created_at = ? WHERE dedup_key = ?').run(at, dedupKey);
}
export { getGeneration };
