// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3).
// Real HTTP service (Node http, no external dependencies). SQLite storage.
// Synthetic data only. No GitHub, no Gmail, no Bridge anywhere in the path.
// Endpoints (exactly these, no others):
//   GET  /v1/pending  (public, metadata-free signal, contract §2.7)
//   GET  /v1/next     (authenticated discovery, phase-3 amendment F6)
//   GET  /v1/task     (claim-gated payload fetch, req. 2)
//   POST /v1/claim, /v1/ack, /v1/report, /v1/receipt, /v1/admin/revoke
//   GET  /v1/health   (public, anonymised counters only, contract §7.4)
// Auth: per-artist Bearer keys (req. 1). Keys come from env vars
//   ADAPTER_KEY_VLADIMIR, ADAPTER_KEY_KRISTINA, ADAPTER_CRM_KEY, ADAPTER_ADMIN_KEY.
// If an env var is absent the candidate falls back to a clearly-marked
// TEST-ONLY synthetic key and warns on stderr. Those fallbacks are NOT secrets
// and MUST NEVER be used outside local synthetic testing. T0-adapter (proof of
// lasting-allow autonomy on the adapter's own host) is still UNVERIFIED:
// the candidate has no host, no connector registration, no deployment.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { openDb, nowIso, getTask, audit, healthCounters, LEASE_SECONDS, VERSION, __testExpireLease, __testAgeTask } from './db.mjs';
import { bumpGeneration, countCounter, getGeneration, computeSpecSha256, computePayloadSha256, canonicalJson } from './intake.mjs';
import { applyGate } from './gate.mjs';
import { admitCrmEvent, readCrmResult, receiptCrmResult } from './crm-port.mjs';

export { VERSION };

const TEST_ONLY_KEYS = {
  vladimir: 'TEST-ONLY-vladimir-adapter-key-0001',
  kristina: 'TEST-ONLY-kristina-adapter-key-0002',
  crm: 'TEST-ONLY-crm-receipt-key-0003',
  admin: 'TEST-ONLY-admin-key-0004',
};

export function resolveKeys(env = process.env) {
  const keys = {};
  const pick = (name, fallback) => {
    const v = env[name];
    if (v) return { key: v, testOnly: false };
    console.error(`[adapter] WARNING: ${name} not set; using TEST-ONLY synthetic fallback key. Never use outside local synthetic testing.`);
    return { key: fallback, testOnly: true };
  };
  keys.vladimir = pick('ADAPTER_KEY_VLADIMIR', TEST_ONLY_KEYS.vladimir);
  keys.kristina = pick('ADAPTER_KEY_KRISTINA', TEST_ONLY_KEYS.kristina);
  keys.crm = pick('ADAPTER_CRM_KEY', TEST_ONLY_KEYS.crm);
  keys.admin = pick('ADAPTER_ADMIN_KEY', TEST_ONLY_KEYS.admin);
  return keys;
}

const FORBIDDEN_REPORT_FIELDS = ['action', 'send', 'delete', 'reply', 'archive', 'hide', 'convert', 'label', 'assign'];
const ALLOWED_REPORT_KEYS = ['dedup_key', 'run_id', 'fencing_token', 'result', 'error', 'recovered', 'payload_sha256'];
const ERROR_CODES = ['model_timeout', 'invalid_output', 'muse_unavailable', 'context_stale', 'hash_mismatch', 'claim_unknown'];
const PHASES = ['working', 'awaiting-model', 'reporting'];
const DEDUP_KEY_RE = /^cls:[^:]+:rev[0-9]+:[0-9a-f]{64}$/;

function hashKey(key) {
  return createHash('sha256').update(key, 'utf8').digest();
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body-too-large'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('invalid-json'), { status: 400 });
  }
}

// Expire every lapsed lease; a lease expiry changes the pending set, so a
// generation bump is due when at least one task returned to `queued`.
function expireAllLeases(db) {
  const rows = db.prepare("SELECT dedup_key FROM tasks WHERE status = 'claimed' AND lease_until IS NOT NULL AND lease_until <= ?").all(nowIso());
  if (rows.length === 0) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      db.prepare("UPDATE tasks SET status = 'queued', claimed_by = NULL, lease_until = NULL, phase = NULL, updated_at = ? WHERE dedup_key = ?").run(nowIso(), row.dedup_key);
      audit(db, row.dedup_key, 'claimed', 'queued', 'adapter');
    }
    bumpGeneration(db);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  return rows.length;
}

export function createAdapter(options = {}) {
  const keys = options.keys ?? resolveKeys();
  const keyByHash = new Map();
  const register = (entry, role, artist) => {
    if (!entry || typeof entry.key !== 'string' || entry.key.length < 24 ||
        !/^[!-~]+$/.test(entry.key) || typeof entry.testOnly !== 'boolean')
      throw Error('invalid_adapter_key_configuration');
    const digest = hashKey(entry.key).toString('hex');
    if (keyByHash.has(digest)) throw Error('duplicate_adapter_key_configuration');
    keyByHash.set(digest, { role, artist, testOnly: entry.testOnly });
  };
  register(keys.vladimir, 'worker', 'vladimir');
  register(keys.kristina, 'worker', 'kristina');
  register(keys.crm, 'crm', null);
  register(keys.admin, 'admin', null);
  // New CRM admission/recovery is opt-in, synthetic-only and per artist.
  // No environment auto-enable; no fallback credentials for this port.
  const crmPort = options.syntheticCrmPort === true;
  if (crmPort) {
    for (const artist of ['vladimir','kristina']) {
      const entry = options.crmArtistKeys?.[artist];
      if (!entry || typeof entry.key !== 'string' || entry.key.length < 24 ||
          entry.testOnly !== true || keyByHash.has(hashKey(entry.key).toString('hex'))) {
        throw Error('invalid_crm_port_key_configuration');
      }
      register(entry,'crm_artist',artist);
    }
  }

  const db = openDb(options.dbPath ?? ':memory:');

  const rateLimitPerMin = options.rateLimitPerMin ?? Number(process.env.ADAPTER_RATE_LIMIT_PER_MIN ?? 60);
  const buckets = new Map(); // `${ip}:${bucket}` -> { count, windowStart }
  function rateLimited(ip, bucket, limit) {
    if (!Number.isFinite(limit) || limit <= 0) return false;
    const now = Date.now();
    const k = `${ip}:${bucket}`;
    const cur = buckets.get(k);
    if (!cur || now - cur.windowStart >= 60000) {
      buckets.set(k, { count: 1, windowStart: now });
      return false;
    }
    cur.count += 1;
    return cur.count > limit;
  }

  function authenticate(req) {
    const auth = req.headers.authorization ?? '';
    const m = /^Bearer (.+)$/.exec(auth);
    if (!m) return null;
    const entry = keyByHash.get(hashKey(m[1]).toString('hex'));
    return entry ?? null;
  }

  // Returns an error response object when the caller may not proceed, else null.
  function requireWorker(req, res, taskArtist) {
    const auth = authenticate(req);
    if (!auth || auth.role !== 'worker') { sendJson(res, 401, { error: 'unauthorized' }); return null; }
    if (taskArtist !== undefined && taskArtist !== null && auth.artist !== taskArtist) {
      countCounter(db, 'artist_mismatch_total');
      sendJson(res, 409, { error: 'artist-mismatch' });
      return null;
    }
    return auth;
  }

  function checkLiveClaim(task, runId, token) {
    if (task.status !== 'claimed') return { error: task.status, status: 409 };
    if (task.claimed_by !== runId) return { error: 'already-claimed', status: 409 };
    if (task.lease_until && task.lease_until <= nowIso()) return { error: 'lease-expired', status: 409 };
    if (Number(token) !== task.claim_epoch) return { error: 'stale-fencing-token', status: 409 };
    return null;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const ip = req.socket.remoteAddress ?? 'unknown';
      const isPublic = (path === '/v1/pending' || path === '/v1/health') && req.method === 'GET';
      if (rateLimited(ip, isPublic ? 'public' : 'authed', isPublic ? rateLimitPerMin : Math.max(rateLimitPerMin, 30))) {
        sendJson(res, 429, { error: 'rate-limited' });
        return;
      }

      if (path.startsWith('/v1/crm/')) {
        if (!crmPort) { sendJson(res,404,{error:'not-found'}); return; }
        const auth=authenticate(req);
        if (!auth || auth.role!=='crm_artist') { sendJson(res,401,{error:'unauthorized'}); return; }
        let response;
        if (path==='/v1/crm/intake' && req.method==='POST')
          response=admitCrmEvent(db,auth.artist,await readJsonBody(req,32768),options.crmHeadSha);
        else if (path==='/v1/crm/result' && req.method==='GET')
          response=readCrmResult(db,auth.artist,url.searchParams.get('event_id'));
        else if (path==='/v1/crm/receipt' && req.method==='POST')
          response=receiptCrmResult(db,auth.artist,await readJsonBody(req,2048));
        else response={status:404,body:{error:'not-found'}};
        sendJson(res,response.status,response.body);return;
      }

      // ---- GET /v1/pending (public, metadata-free) ----
      if (req.method === 'GET' && path === '/v1/pending') {
        expireAllLeases(db);
        const keysSorted = db.prepare("SELECT dedup_key FROM tasks WHERE status = 'queued' ORDER BY dedup_key").all().map((r) => r.dedup_key);
        const digest = createHash('sha256').update(canonicalJson(keysSorted), 'utf8').digest('hex').slice(0, 12);
        sendJson(res, 200, { v: 1, generation: getGeneration(db), digest, has_pending: keysSorted.length > 0 });
        return;
      }

      // ---- GET /v1/health (public, counters only) ----
      if (req.method === 'GET' && path === '/v1/health') {
        sendJson(res, 200, { ok: true, version: VERSION, adapter_ok: true, counters: healthCounters(db) });
        return;
      }

      // ---- GET /v1/next (authenticated discovery, F6) ----
      // Returns ONLY routing: dedup_key + artist + channel + rev. Never payload.
      if (req.method === 'GET' && path === '/v1/next') {
        const auth = authenticate(req);
        if (!auth || auth.role !== 'worker') { sendJson(res, 401, { error: 'unauthorized' }); return; }
        expireAllLeases(db);
        const row = db.prepare("SELECT dedup_key, artist, channel, rev FROM tasks WHERE status = 'queued' AND artist = ? ORDER BY created_at ASC, dedup_key ASC LIMIT 1").get(auth.artist);
        if (!row) { sendJson(res, 200, { next: null }); return; }
        sendJson(res, 200, { next: { dedup_key: row.dedup_key, artist: row.artist, channel: row.channel, rev: row.rev } });
        return;
      }

      // ---- GET /v1/task (claim-gated payload fetch) ----
      if (req.method === 'GET' && path === '/v1/task') {
        const dedupKey = url.searchParams.get('dedup_key') ?? '';
        const runId = url.searchParams.get('run_id') ?? '';
        const token = url.searchParams.get('fencing_token') ?? '';
        if (!DEDUP_KEY_RE.test(dedupKey)) { sendJson(res, 400, { error: 'invalid-dedup-key' }); return; }
        const raw = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!raw) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        const auth = requireWorker(req, res, raw.artist);
        if (!auth) return;
        // Precise lease-expired reason before lazy expiry rewrites the row.
        if (raw.status === 'claimed' && raw.lease_until && raw.lease_until <= nowIso()) {
          expireAllLeases(db);
          sendJson(res, 409, { error: 'lease-expired' });
          return;
        }
        const task = getTask(db, dedupKey);
        if (task.status === 'revoked') { sendJson(res, 409, { error: 'revoked' }); return; }
        const claimErr = checkLiveClaim(task, runId, token);
        if (claimErr) { sendJson(res, claimErr.status, { error: claimErr.error }); return; }
        const payload = JSON.parse(task.payload_json);
        // Server-side re-verification at fetch (contract §1.2).
        const block = {
          branch: task.branch, deliverable: task.deliverable, delivery: task.delivery,
          head_sha: task.head_sha, kind: task.kind, repo: task.repo,
          requested_by: task.requested_by, rev: task.rev, scope: task.scope, task_id: task.task_id,
        };
        if (computeSpecSha256(block) !== task.spec_sha256 || computePayloadSha256(payload) !== task.payload_sha256) {
          countCounter(db, 'hash_mismatch_total');
          sendJson(res, 409, { error: 'hash-mismatch' });
          return;
        }
        sendJson(res, 200, {
          task_id: task.task_id, rev: task.rev, spec_sha256: task.spec_sha256,
          payload_sha256: task.payload_sha256, kind: task.kind, repo: task.repo,
          branch: task.branch, head_sha: task.head_sha, requested_by: task.requested_by,
          delivery: task.delivery, scope: task.scope, deliverable: task.deliverable,
          status: task.status, payload,
        });
        return;
      }

      // ---- POST /v1/claim ----
      if (req.method === 'POST' && path === '/v1/claim') {
        const body = await readJsonBody(req);
        const dedupKey = body.dedup_key ?? '';
        const runId = body.run_id ?? '';
        if (!DEDUP_KEY_RE.test(dedupKey) || typeof runId !== 'string' || runId.length === 0) {
          sendJson(res, 400, { error: 'invalid-request' });
          return;
        }
        const raw = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!raw) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        const auth = requireWorker(req, res, raw.artist);
        if (!auth) return;
        expireAllLeases(db);
        const fresh = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        db.exec('BEGIN IMMEDIATE');
        try {
          const task = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
          if (task.status === 'queued') {
            const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
            const epoch = task.claim_epoch + 1;
            db.prepare("UPDATE tasks SET status = 'claimed', claimed_by = ?, lease_until = ?, claim_epoch = ?, phase = NULL, updated_at = ? WHERE dedup_key = ?")
              .run(runId, leaseUntil, epoch, nowIso(), dedupKey);
            audit(db, dedupKey, 'queued', 'claimed', runId);
            bumpGeneration(db);
            db.exec('COMMIT');
            sendJson(res, 200, { claimed: true, lease_until: leaseUntil, fencing_token: epoch, lease_seconds: LEASE_SECONDS });
            return;
          }
          if (task.status === 'claimed' && task.claimed_by === runId && task.lease_until > nowIso()) {
            const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
            db.prepare('UPDATE tasks SET lease_until = ?, updated_at = ? WHERE dedup_key = ?').run(leaseUntil, nowIso(), dedupKey);
            db.exec('COMMIT');
            sendJson(res, 200, { claimed: true, duplicate: true, lease_until: leaseUntil, fencing_token: task.claim_epoch, lease_seconds: LEASE_SECONDS });
            return;
          }
          db.exec('COMMIT');
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
          throw err;
        }
        if (fresh.status === 'claimed') { sendJson(res, 409, { claimed: false, reason: 'already-claimed' }); return; }
        sendJson(res, 409, { claimed: false, reason: fresh.status });
        return;
      }

      // ---- POST /v1/ack ----
      if (req.method === 'POST' && path === '/v1/ack') {
        const body = await readJsonBody(req);
        const { dedup_key: dedupKey, run_id: runId, fencing_token: token, phase } = body;
        if (!DEDUP_KEY_RE.test(dedupKey ?? '') || typeof runId !== 'string' || !PHASES.includes(phase)) {
          sendJson(res, 400, { error: 'invalid-request' });
          return;
        }
        const raw = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!raw) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        const auth = requireWorker(req, res, raw.artist);
        if (!auth) return;
        if (raw.status === 'claimed' && raw.lease_until && raw.lease_until <= nowIso()) {
          expireAllLeases(db);
          sendJson(res, 409, { error: 'lease-expired' });
          return;
        }
        const task = getTask(db, dedupKey);
        const claimErr = checkLiveClaim(task, runId, token);
        if (claimErr) { sendJson(res, claimErr.status, { error: claimErr.error }); return; }
        const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
        db.prepare('UPDATE tasks SET lease_until = ?, phase = ?, updated_at = ? WHERE dedup_key = ?').run(leaseUntil, phase, nowIso(), dedupKey);
        sendJson(res, 200, { acked: true, lease_until: leaseUntil, fencing_token: task.claim_epoch, phase });
        return;
      }

      // ---- POST /v1/report ----
      if (req.method === 'POST' && path === '/v1/report') {
        const body = await readJsonBody(req);
        // Forbidden action fields: the whole report is rejected (contract §3.2).
        for (const f of FORBIDDEN_REPORT_FIELDS) {
          if (Object.hasOwn(body, f)) {
            countCounter(db, 'forbidden_field_total');
            sendJson(res, 400, { error: 'forbidden-field', field: f });
            return;
          }
        }
        for (const k of Object.keys(body)) {
          if (!ALLOWED_REPORT_KEYS.includes(k)) {
            countCounter(db, 'forbidden_field_total');
            sendJson(res, 400, { error: 'forbidden-field', field: k });
            return;
          }
        }
        const { dedup_key: dedupKey, run_id: runId, fencing_token: token, result, error, recovered, payload_sha256: payloadSha } = body;
        if (!DEDUP_KEY_RE.test(dedupKey ?? '') || typeof runId !== 'string' || runId.length === 0) {
          sendJson(res, 400, { error: 'invalid-request' });
          return;
        }
        const hasResult = result !== undefined;
        const hasError = error !== undefined;
        if (hasResult === hasError) { sendJson(res, 400, { error: 'invalid-report' }); return; }
        const raw = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!raw) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        const auth = requireWorker(req, res, raw.artist);
        if (!auth) return;
        // Report is bound to the stored payload digest (req. 3).
        if (typeof payloadSha !== 'string' || payloadSha !== raw.payload_sha256) {
          countCounter(db, 'payload_digest_mismatch_total');
          sendJson(res, 409, { error: 'payload-digest-mismatch' });
          return;
        }
        // Scoped deliveries retain no arbitrary model output or error detail.
        const scoped = Boolean(db.prepare('SELECT 1 FROM crm_admissions WHERE dedup_key=?').get(dedupKey));
        const reportDigest = scoped ? createHash('sha256').update(canonicalJson(
          hasResult ? {result} : {error}),'utf8').digest('hex') : null;
        // Idempotent repeat / conflict handling for already-reported tasks.
        if (raw.status === 'reported' || raw.status === 'pending_review') {
          const stored = raw.result_json ? JSON.parse(raw.result_json) : null;
          const sameBody = stored && (scoped ? stored.report_digest === reportDigest : JSON.stringify(stored.body) === JSON.stringify(hasResult ? result : error))
            && stored.run_id === runId && stored.fencing_token === Number(token);
          if (sameBody) {
            sendJson(res, 200, { reported: true, duplicate: true, routing: raw.routing, reason: raw.routing_reason ?? undefined });
            return;
          }
          countCounter(db, 'report_conflict_total');
          sendJson(res, 409, { error: 'report-conflict' });
          return;
        }
        if (raw.status === 'done') { sendJson(res, 409, { error: 'done' }); return; }
        if (raw.status === 'claimed' && raw.lease_until && raw.lease_until <= nowIso()) {
          expireAllLeases(db);
          sendJson(res, 409, { error: 'lease-expired' });
          return;
        }
        const task = getTask(db, dedupKey);
        const claimErr = checkLiveClaim(task, runId, token);
        if (claimErr) { sendJson(res, claimErr.status, { error: claimErr.error }); return; }
        let routing;
        let reason;
        let storedBody;
        if (hasResult) {
          const payload = JSON.parse(task.payload_json);
          const verdict = applyGate(result, payload.context_fresh);
          if (verdict.state === 'shadow_suggestion') {
            routing = 'shadow_suggestion';
            reason = undefined;
          } else {
            routing = 'pending_review';
            reason = verdict.reason;
          }
          storedBody = scoped && routing !== 'shadow_suggestion' ? null : result;
        } else {
          if (!error || typeof error !== 'object' || !ERROR_CODES.includes(error.code)) {
            sendJson(res, 400, { error: 'invalid-report' });
            return;
          }
          routing = 'pending_review';
          reason = error.code;
          storedBody = scoped ? {code:error.code} : error;
        }
        const toStatus = routing === 'shadow_suggestion' ? 'reported' : 'pending_review';
        const reportedAt = nowIso();
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare(`UPDATE tasks SET status = ?, result_json = ?, routing = ?, routing_reason = ?,
            reported_at = ?, lease_until = NULL, phase = NULL, updated_at = ? WHERE dedup_key = ?`)
            .run(toStatus, JSON.stringify({ body: storedBody, ...(scoped ? {report_digest:reportDigest} : {}), run_id: runId, fencing_token: Number(token), recovered: recovered === true }),
              routing, reason ?? null, reportedAt, nowIso(), dedupKey);
          audit(db, dedupKey, 'claimed', toStatus, runId);
          // Two-part completion (§3.4): a stored receipt completes the task now.
          const receipt = db.prepare('SELECT * FROM receipts WHERE dedup_key = ?').get(dedupKey);
          let done = false;
          if (receipt) {
            db.prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE dedup_key = ?").run(nowIso(), dedupKey);
            audit(db, dedupKey, toStatus, 'done', 'crm');
            done = true;
          }
          bumpGeneration(db);
          db.exec('COMMIT');
          sendJson(res, 200, { reported: true, routing, ...(reason ? { reason } : {}), ...(done ? { done: true } : {}) });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
          throw err;
        }
        return;
      }

      // ---- POST /v1/receipt (CRM credential only) ----
      if (req.method === 'POST' && path === '/v1/receipt') {
        const body = await readJsonBody(req);
        const auth = authenticate(req);
        if (!auth || auth.role !== 'crm') { sendJson(res, 401, { error: 'unauthorized' }); return; }
        const { dedup_key: dedupKey, received_by: receivedBy, received_at: receivedAt } = body;
        if (!DEDUP_KEY_RE.test(dedupKey ?? '') || typeof receivedBy !== 'string' || typeof receivedAt !== 'string') {
          sendJson(res, 400, { error: 'invalid-request' });
          return;
        }
        const task = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!task) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        if (db.prepare('SELECT 1 FROM crm_admissions WHERE dedup_key=?').get(dedupKey)) {
          sendJson(res,403,{error:'scoped-receipt-required'});return;
        }
        const existing = db.prepare('SELECT * FROM receipts WHERE dedup_key = ?').get(dedupKey);
        if (existing) {
          sendJson(res, 200, { received: true, duplicate: true, done: task.status === 'done' });
          return;
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare('INSERT INTO receipts (dedup_key, received_by, received_at) VALUES (?,?,?)').run(dedupKey, receivedBy, receivedAt);
          let done = false;
          if (task.status === 'reported' || task.status === 'pending_review') {
            db.prepare("UPDATE tasks SET status = 'done', updated_at = ? WHERE dedup_key = ?").run(nowIso(), dedupKey);
            audit(db, dedupKey, task.status, 'done', 'crm');
            done = true;
          }
          bumpGeneration(db);
          db.exec('COMMIT');
          sendJson(res, 200, { received: true, done });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
          throw err;
        }
        return;
      }

      // ---- POST /v1/admin/revoke (admin key only) ----
      if (req.method === 'POST' && path === '/v1/admin/revoke') {
        const body = await readJsonBody(req);
        const auth = authenticate(req);
        if (!auth || auth.role !== 'admin') { sendJson(res, 401, { error: 'unauthorized' }); return; }
        const { dedup_key: dedupKey } = body;
        if (!DEDUP_KEY_RE.test(dedupKey ?? '')) { sendJson(res, 400, { error: 'invalid-request' }); return; }
        const task = db.prepare('SELECT * FROM tasks WHERE dedup_key = ?').get(dedupKey);
        if (!task) { sendJson(res, 404, { error: 'task-not-found' }); return; }
        if (task.status === 'done') { sendJson(res, 409, { error: 'done' }); return; }
        if (task.status === 'revoked') { sendJson(res, 200, { revoked: true, duplicate: true }); return; }
        db.exec('BEGIN IMMEDIATE');
        try {
          db.prepare("UPDATE tasks SET status = 'revoked', lease_until = NULL, claimed_by = NULL, phase = NULL, updated_at = ? WHERE dedup_key = ?").run(nowIso(), dedupKey);
          audit(db, dedupKey, task.status, 'revoked', 'admin');
          bumpGeneration(db);
          db.exec('COMMIT');
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
          throw err;
        }
        sendJson(res, 200, { revoked: true });
        return;
      }

      // ---- No other endpoints ----
      sendJson(res, 404, { error: 'not-found' });
    } catch (err) {
      const status = err.status ?? 500;
      sendJson(res, status, { error: err.message === 'invalid-json' ? 'invalid-json' : (status === 413 ? 'body-too-large' : 'internal-error') });
    }
  });

  return {
    server, db,
    listen(port = 0, host = '127.0.0.1') {
      // Supported listener is synthetic-only. This does not constrain direct
      // access to the underlying Node server or authorize hosted transport.
      if (host !== '127.0.0.1') return Promise.reject(Error('synthetic_loopback_only'));
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          server.removeListener('error', onError);
          server.removeListener('listening', onListening);
        };
        const onError = err => { cleanup(); reject(err); };
        const onListening = () => {
          cleanup();
          const addr = server.address();
          resolve({ port: addr.port, url: `http://127.0.0.1:${addr.port}` });
        };
        server.once('error', onError);
        server.once('listening', onListening);
        try { server.listen(port, host); } catch (err) { onError(err); }
      });
    },
    close() {
      return new Promise((resolve) => {
        server.close(() => { db.close(); resolve(); });
      });
    },
    // TEST-ONLY helpers (never HTTP endpoints): lease-ageing / task-ageing.
    __testExpireLease: (dedupKey) => __testExpireLease(db, dedupKey),
    __testAgeTask: (dedupKey, minutesAgo) => __testAgeTask(db, dedupKey, minutesAgo),
  };
}

// CLI: node adapter/server.mjs [--port 8787] [--db ./adapter.db]
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = process.argv.slice(2);
  const portIdx = args.indexOf('--port');
  const dbIdx = args.indexOf('--db');
  const port = portIdx >= 0 ? Number(args[portIdx + 1]) : Number(process.env.ADAPTER_PORT ?? 8787);
  const dbPath = dbIdx >= 0 ? args[dbIdx + 1] : (process.env.ADAPTER_DB ?? undefined);
  const adapter = createAdapter({ dbPath });
  const { url } = await adapter.listen(port);
  console.error(`[adapter] listening on ${url} (db: ${dbPath ?? ':memory:'})`);
  console.error('[adapter] synthetic data only. No GitHub, no Gmail, no Bridge in this path.');
}
