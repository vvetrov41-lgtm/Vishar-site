// Muse Inbound Message Classifier — data-plane adapter candidate (phase 3, Stream B).
// Intake validation, redaction, canonical forms, opaque-ID mapping.
// Synthetic data only. No production changes. No network calls. No GitHub/Gmail.
// This module is the single intake-validation code path (contract §1.3 as amended
// phase 3): the seed CLI (seed.mjs) and the tests both call intakeTask() here.
// There is NO HTTP intake endpoint by design (see README §2).
import { createHash, randomBytes } from 'node:crypto';

// ---------------------------------------------------------------------------
// Constants (contract §1.1 as amended phase 3)
// ---------------------------------------------------------------------------
export const ENVELOPE_CAP_BYTES = 20480; // 20 KiB total envelope cap (req. 5).
// MEASURED CORRECTION of the proposed 16 KiB: the worst legitimate EN/RU
// envelope (4000-char text + 10x300-char thread + 500-char subject, all
// Cyrillic) measures 17,115 bytes — 16 KiB (16,384) REJECTS it. 20 KiB gives
// ~3.4 KiB (~20%) headroom over that measured worst case while still bounding
// storage/abuse. See README §3 for the full arithmetic.
export const TEXT_CAP_CHARS = 4000; // contract §1.1 PROPOSED text cap
export const SUBJECT_CAP_CHARS = 500; // phase-3 amendment: Gmail subject line cap
export const THREAD_ENTRY_TEXT_CAP_CHARS = 300; // phase-3 amendment: per-entry cap
export const THREAD_MAX_ENTRIES = 10; // contract §1.1: last 10 messages
export const TASK_ID_RE = /^cls-[0-9]{8}-[A-Za-z0-9-]+$/;
export const SPEC_FIELDS = [
  'branch', 'deliverable', 'delivery', 'head_sha', 'kind',
  'repo', 'requested_by', 'rev', 'scope', 'task_id',
];
export const PAYLOAD_FIELDS = [
  'attachment_meta', 'artist', 'channel', 'context_fresh', 'known_client',
  'language', 'message_ref', 'queued_at', 'sender_ref', 'subject',
  'text', 'text_truncated', 'thread_context', 'thread_ref',
];
export const VALID_CHANNELS = ['gmail', 'whatsapp', 'instagram'];
export const VALID_ARTISTS = ['vladimir', 'kristina'];
export const VALID_LANGUAGES = ['en', 'ru', 'other'];

// ---------------------------------------------------------------------------
// Canonical JSON (contract §1.2; payload canonical form defined phase 3)
// ---------------------------------------------------------------------------
// Canonical form, both hashes: keys sorted alphabetically at every depth,
// compact JSON (no spaces, no line breaks), UTF-8 bytes. Arrays keep order.
// spec_sha256 covers exactly the ten §1.2 fields (defaults resolved first).
// payload_sha256 covers exactly the minimised payload fields listed in
// PAYLOAD_FIELDS that are present (subject only when present; attachment_meta
// defaults to []), AFTER redaction and truncation, as the worker receives it.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function resolveSpecDefaults(block) {
  return {
    branch: block.branch ?? 'main',
    deliverable: block.deliverable ?? 'classification-result',
    delivery: block.delivery ?? 'adapter',
    head_sha: block.head_sha,
    kind: block.kind,
    repo: block.repo,
    requested_by: block.requested_by,
    rev: block.rev,
    scope: block.scope ?? '',
    task_id: block.task_id,
  };
}

export function computeSpecSha256(block) {
  const resolved = resolveSpecDefaults(block);
  return sha256Hex(canonicalJson(resolved));
}

export function computePayloadSha256(payload) {
  return sha256Hex(canonicalJson(payload));
}

// Total envelope size in UTF-8 bytes: canonical task block + canonical payload.
export function envelopeByteSize(block, payload) {
  const specJson = canonicalJson(resolveSpecDefaults(block));
  const payloadJson = canonicalJson(payload);
  return Buffer.byteLength(specJson, 'utf8') + Buffer.byteLength(payloadJson, 'utf8');
}

// ---------------------------------------------------------------------------
// Redaction (contract §9.1). Returns { text, redactions, unredactable }.
// `redactions` counts by type. `unredactable` is a secret-like string that
// cannot be safely redacted -> intake rejects with secret-in-payload.
// ---------------------------------------------------------------------------
const OTP_RE = /(otp|one[- ]?time(?:\s+code)?|verification(?:\s+code)?|code|код(?:а)?(?:\s+подтверждения)?|код\s+доступа|код)(?:[^0-9]{0,30}?)(\d{4,8})/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /\+?[0-9][0-9 ()-]{7,}[0-9]/g;
const CARD_RE = /\b(?:\d[ -]?){13,19}\b/g;
const PASSWORD_RE = /(password|passwd|pwd|пароль)(\s*[:=]\s*)(\S+)/gi;
const APIKEY_RE = /(api[_-]?key|apikey|secret|token|access[_-]?token)(\s*[:=]\s*)(["']?)([A-Za-z0-9_\-./+]{8,})(["']?)/gi;
const KNOWN_TOKEN_PREFIX_RE = /\b(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;
const PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;
// Long high-entropy bare token with no label and no safe boundary: unredactable.
// A run counts as high-entropy only if it mixes letters and digits and uses
// at least 8 distinct characters — a long repeated run ("aaa…", a long word)
// is not a secret and must not trip the rule.
const BARE_TOKEN_RUN_RE = /\b[A-Za-z0-9]{32,}\b/g;
function hasBareHighEntropyToken(text) {
  for (const m of text.matchAll(BARE_TOKEN_RUN_RE)) {
    const run = m[0];
    if (/[0-9]/.test(run) && /[A-Za-z]/.test(run) && new Set(run).size >= 8) return true;
  }
  return false;
}

function luhnOk(digits) {
  const d = digits.replace(/[^0-9]/g, '');
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

export function redactText(raw) {
  const redactions = { otp: 0, secret: 0, pii: 0 };
  let text = String(raw ?? '');
  // Unredactable first: private-key blocks and bare JWTs cannot be safely
  // redacted without risking partial leakage, so the whole intake is rejected.
  if (PRIVATE_KEY_RE.test(text) || JWT_RE.test(text)) {
    return { text, redactions, unredactable: true };
  }
  // Bare high-entropy token (>= 40 alphanumerics, no label): unredactable.
  // (A labelled token is redactable via the labelled rules below.)
  const labelled = /(\b(?:api[_-]?key|secret|token|password)\b)/i.test(text);
  if (!labelled && hasBareHighEntropyToken(text)) {
    return { text, redactions, unredactable: true };
  }
  text = text.replace(OTP_RE, (_m, label, code) => { redactions.otp++; return `${label}: [redacted:otp]`; });
  text = text.replace(KNOWN_TOKEN_PREFIX_RE, () => { redactions.secret++; return '[redacted:secret]'; });
  text = text.replace(PASSWORD_RE, (_m, label, sep) => { redactions.secret++; return `${label}${sep}[redacted:secret]`; });
  text = text.replace(APIKEY_RE, (_m, label, sep, q1) => { redactions.secret++; return `${label}${sep}${q1}[redacted:secret]${q1}`; });
  text = text.replace(CARD_RE, (m) => {
    if (luhnOk(m)) { redactions.secret++; return '[redacted:secret]'; }
    return m; // not a card: leave for the phone/PII rule below
  });
  text = text.replace(EMAIL_RE, () => { redactions.pii++; return '[redacted:pii]'; });
  // Phone-like numbers: only redact when they look like a phone (leading +
  // or 10+ digits with separators). Plain short numbers (prices, dates) stay.
  text = text.replace(PHONE_RE, (m) => {
    const digits = m.replace(/[^0-9]/g, '');
    if ((m.trim().startsWith('+') && digits.length >= 10 && digits.length <= 15) ||
        (digits.length >= 10 && digits.length <= 15 && /[ ()-]/.test(m))) {
      redactions.pii++;
      return '[redacted:pii]';
    }
    return m;
  });
  return { text, redactions, unredactable: false };
}

// ---------------------------------------------------------------------------
// Opaque local IDs (req. 4). Provider-native IDs are mapped adapter-side only.
// ---------------------------------------------------------------------------
export function newOpaqueRef(prefix) {
  return `${prefix}-${randomBytes(8).toString('hex')}`;
}

// ---------------------------------------------------------------------------
// Scope parsing (contract §1.1): "artist=<vladimir|kristina>;channel=<...>".
// ---------------------------------------------------------------------------
export function parseScope(scope) {
  if (typeof scope !== 'string') return null;
  const m = /^artist=(vladimir|kristina);channel=(gmail|whatsapp|instagram)$/.exec(scope.trim());
  if (!m) return null;
  return { artist: m[1], channel: m[2] };
}

// ---------------------------------------------------------------------------
// Intake validation + intake (contract §1.3 as amended phase 3).
// Input object shape (one JSON line for the seed CLI):
//   { delivery_id, task: {task_id, rev, spec_sha256?, kind, repo, branch?,
//       head_sha, requested_by, delivery?, scope, deliverable?},
//     payload: {message_ref, thread_ref, sender_ref, channel, artist, language,
//       text, subject?, thread_context?, known_client, context_fresh,
//       attachment_meta?, queued_at?},
//     provider: {message_id, thread_id, sender_id} }   // provider-native IDs,
//                                                        // NEVER exposed to worker
// `db` is the adapter SQLite handle (may be null for pure validation when
// `checkStore` is false). Returns { ok, dropped?, task?, dedup_key?,
// redactions?, opaque_map? }. Rejection returns ONLY a reason code.
// ---------------------------------------------------------------------------
export function validateIntake(input, { db = null } = {}) {
  const drop = (reason) => ({ ok: false, dropped: reason });

  if (!input || typeof input !== 'object' || Array.isArray(input)) return drop('invalid-json');
  if (Array.isArray(input.tasks) && input.tasks.length !== 1) return drop('ambiguous-spec');
  if (input.tasks && !Array.isArray(input.tasks)) return drop('invalid-json');
  const task = input.tasks ? input.tasks[0] : input.task;
  if (!task || typeof task !== 'object' || Array.isArray(task)) return drop('no-spec');
  if (input.task && input.spec) return drop('ambiguous-spec');
  if (typeof input.delivery_id !== 'string' || input.delivery_id.length === 0) return drop('invalid-json');
  const payload = input.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return drop('no-spec');

  // kind before hash: a wrong kind is invalid-kind even with a matching hash.
  if (task.kind !== 'inbound-classify') return drop('invalid-kind');

  // Scope parse + payload agreement.
  const scope = parseScope(task.scope ?? '');
  if (!scope) return drop('invalid-scope');
  if (payload.artist !== scope.artist || payload.channel !== scope.channel) return drop('invalid-scope');
  if (!VALID_ARTISTS.includes(payload.artist) || !VALID_CHANNELS.includes(payload.channel)) return drop('invalid-scope');
  if (payload.language !== undefined && !VALID_LANGUAGES.includes(payload.language)) return drop('invalid-scope');
  if (typeof payload.text !== 'string') return drop('invalid-json');
  if (typeof payload.known_client !== 'boolean' || typeof payload.context_fresh !== 'boolean') return drop('invalid-json');
  if (payload.thread_context !== undefined && !Array.isArray(payload.thread_context)) return drop('invalid-json');
  if (payload.attachment_meta !== undefined && !Array.isArray(payload.attachment_meta)) return drop('invalid-json');

  // Server time, not an untrusted queued_at supplied by intake. Validate
  // every history timestamp before selecting the most recent seven days/ten.
  const now = Date.now();
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  const recent = [];
  const sourceHistory = payload.thread_context ?? [];
  if (sourceHistory.length > 1000) return drop('invalid-json');
  for (const entry of sourceHistory) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        typeof entry.text !== 'string' || typeof entry.timestamp !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(entry.timestamp))
      return drop('invalid-json');
    const time = Date.parse(entry.timestamp);
    if (!Number.isFinite(time) || time > now ||
        new Date(time).toISOString() !== entry.timestamp.replace(/(?<=:\d\d)Z$/, '.000Z'))
      return drop('invalid-json');
    if (time >= cutoff) recent.push({ entry, time });
  }
  recent.sort((a,b) => a.time - b.time);
  const selectedHistory = recent.slice(-THREAD_MAX_ENTRIES).map(({entry,time}) => ({
    text: entry.text, timestamp: new Date(time).toISOString()
  }));
  const attachmentMeta = [];
  const attachmentTypes = new Set(['image','audio','video','document','file','sticker','other']);
  if ((payload.attachment_meta ?? []).length > 32) return drop('invalid-json');
  for (const item of payload.attachment_meta ?? []) {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).sort().join(',') !== 'count,type' ||
        !attachmentTypes.has(item.type) || !Number.isSafeInteger(item.count) ||
        item.count < 1 || item.count > 1000) return drop('invalid-json');
    attachmentMeta.push({type:item.type,count:item.count});
  }
  if (payload.subject !== undefined && typeof payload.subject !== 'string') return drop('invalid-json');

  // Redaction (contract §9.1) on text + thread context, before hashing/size.
  const red = redactText(payload.text);
  if (red.unredactable) return drop('secret-in-payload');
  const redactions = { ...red.redactions };
  let text = red.text;
  let textTruncated = false;
  if (text.length > TEXT_CAP_CHARS) { text = text.slice(0, TEXT_CAP_CHARS); textTruncated = true; }
  let subject = payload.subject;
  if (typeof subject === 'string') {
    const r = redactText(subject);
    if (r.unredactable) return drop('secret-in-payload');
    for (const k of Object.keys(redactions)) redactions[k] += r.redactions[k];
    subject = r.text.slice(0, SUBJECT_CAP_CHARS);
  }
  const threadContext = [];
  for (const entry of selectedHistory) {
    if (!entry || typeof entry !== 'object') return drop('invalid-json');
    const r = redactText(entry.text ?? '');
    if (r.unredactable) return drop('secret-in-payload');
    for (const k of Object.keys(redactions)) redactions[k] += r.redactions[k];
    let etext = r.text;
    let etrunc = false;
    if (etext.length > THREAD_ENTRY_TEXT_CAP_CHARS) { etext = etext.slice(0, THREAD_ENTRY_TEXT_CAP_CHARS); etrunc = true; }
    threadContext.push({
      message_ref: entry.message_ref,
      sender_ref: entry.sender_ref,
      text: etext,
      text_truncated: etrunc,
      timestamp: entry.timestamp,
    });
  }

  // Hash verification (contract §1.2). If the caller supplied spec_sha256 it
  // must match the recomputed value; otherwise the adapter computes it.
  const recomputed = computeSpecSha256(task);
  if (task.spec_sha256 !== undefined && task.spec_sha256 !== recomputed) return drop('hash-mismatch');

  // Canonical task block (defaults resolved) + minimised payload.
  const block = resolveSpecDefaults({ ...task, spec_sha256: recomputed });
  if (!TASK_ID_RE.test(block.task_id)) return drop('invalid-json');
  if (!Number.isInteger(block.rev) || block.rev < 1) return drop('invalid-json');
  if (typeof block.head_sha !== 'string' || !/^[0-9a-f]{40}$/.test(block.head_sha)) return drop('invalid-json');
  if (block.requested_by !== 'crm-adapter') return drop('invalid-json');
  if (block.delivery !== 'adapter') return drop('invalid-json');
  if (typeof block.repo !== 'string' || block.repo.length === 0) return drop('invalid-json');

  // Opaque local IDs (req. 4): map provider-native IDs adapter-side only.
  // The worker-visible refs below are ALWAYS fresh opaque strings, even when
  // the caller supplied refs in payload.* — input refs are never trusted as
  // opaque, because a provider-native ID passed there would otherwise leak
  // to the worker. The provider mapping is stored in the provider_map table
  // and never leaves the adapter.
  const provider = input.provider ?? {};
  const opaqueMap = [];
  const mapRef = (providerValue, kind, prefix) => {
    const local = newOpaqueRef(prefix);
    if (providerValue !== undefined && providerValue !== null && providerValue !== '') {
      opaqueMap.push({ local_ref: local, provider_id: String(providerValue), kind });
    }
    return local;
  };
  const messageRef = mapRef(provider.message_id, 'message', 'mref');
  const threadRef = mapRef(provider.thread_id, 'thread', 'tref');
  const senderRef = mapRef(provider.sender_id, 'sender', 'sref');
  // Thread-context entries likewise get fresh opaque refs, always.
  const threadContextOpaque = threadContext.map((e) => ({
    ...e,
    message_ref: newOpaqueRef('mref'),
    sender_ref: newOpaqueRef('sref'),
  }));

  const cleanPayload = {
    artist: payload.artist,
    attachment_meta: attachmentMeta,
    channel: payload.channel,
    context_fresh: payload.context_fresh,
    known_client: payload.known_client,
    language: payload.language ?? 'other',
    message_ref: messageRef,
    queued_at: new Date(now).toISOString(),
    sender_ref: senderRef,
    text,
    text_truncated: textTruncated,
    thread_context: threadContextOpaque,
    thread_ref: threadRef,
  };
  if (subject !== undefined) cleanPayload.subject = subject;
  const payloadSha = computePayloadSha256(cleanPayload);

  // Total envelope cap (req. 5), measured AFTER redaction/truncation.
  const size = envelopeByteSize(block, cleanPayload);
  if (size > ENVELOPE_CAP_BYTES) return drop('oversize-payload');

  const dedupKey = `cls:${block.task_id}:rev${block.rev}:${recomputed}`;

  // Store checks (need the DB): delivery dedup, duplicate, stale-rev.
  if (db) {
    const byDelivery = db.prepare('SELECT dedup_key FROM deliveries WHERE delivery_id = ?').get(input.delivery_id);
    if (byDelivery) {
      if (byDelivery.dedup_key === dedupKey) return { ok: false, dropped: 'duplicate', duplicate: true, dedup_key: dedupKey };
      return drop('duplicate'); // same delivery_id, different task: protocol violation
    }
    const existing = db.prepare('SELECT dedup_key, rev, spec_sha256, status FROM tasks WHERE task_id = ? ORDER BY rev DESC LIMIT 1').get(block.task_id);
    if (existing) {
      if (existing.dedup_key === dedupKey) return { ok: false, dropped: 'duplicate', duplicate: true, dedup_key: dedupKey };
      if (block.rev <= existing.rev) return drop('stale-rev');
    }
  }

  return {
    ok: true,
    block,
    payload: cleanPayload,
    payload_sha256: payloadSha,
    spec_sha256: recomputed,
    dedup_key: dedupKey,
    envelope_bytes: size,
    redactions,
    opaque_map: opaqueMap,
  };
}

// Insert a validated intake result into the DB (single transaction).
// Supersedes an older rev of the same task_id (§5.4). Bumps generation.
export function insertTask(db, validated, deliveryId, crmAdmission = null) {
  const { block, payload, payload_sha256, spec_sha256, dedup_key, redactions, opaque_map } = validated;
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE');
  try {
    const old = db.prepare("SELECT dedup_key FROM tasks WHERE task_id = ? AND status IN ('queued','claimed')").all(block.task_id);
    for (const row of old) {
      db.prepare("UPDATE tasks SET status = 'superseded', updated_at = ? WHERE dedup_key = ?").run(now, row.dedup_key);
    }
    db.prepare(`INSERT INTO tasks
      (dedup_key, task_id, rev, spec_sha256, payload_sha256, kind, repo, branch,
       head_sha, requested_by, delivery, scope, deliverable, status, artist, channel,
       payload_json, claim_epoch, signal_count, redactions_json, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      dedup_key, block.task_id, block.rev, spec_sha256, payload_sha256, block.kind,
      block.repo, block.branch, block.head_sha, block.requested_by, block.delivery,
      block.scope, block.deliverable, 'queued', payload.artist, payload.channel,
      JSON.stringify(payload), 0, 0, JSON.stringify(redactions), now, now,
    );
    db.prepare('INSERT INTO deliveries (delivery_id, dedup_key) VALUES (?, ?)').run(deliveryId, dedup_key);
    for (const m of opaque_map) {
      db.prepare('INSERT INTO provider_map (local_ref, provider_id, kind, dedup_key) VALUES (?,?,?,?)')
        .run(m.local_ref, m.provider_id, m.kind, dedup_key);
    }
    if (crmAdmission) {
      db.prepare('INSERT INTO crm_admissions(artist,event_id,input_digest,dedup_key) VALUES(?,?,?,?)')
        .run(crmAdmission.artist,crmAdmission.event_id,crmAdmission.input_digest,dedup_key);
    }
    bumpGeneration(db);
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  return dedup_key;
}

export function bumpGeneration(db) {
  db.prepare(`INSERT INTO meta (key, value) VALUES ('generation', '1')
    ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1`).run();
}

export function getGeneration(db) {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'generation'").get();
  return row ? Number(row.value) : 0;
}

export function countCounter(db, name) {
  db.prepare(`INSERT INTO counters (name, value) VALUES (?, 1)
    ON CONFLICT(name) DO UPDATE SET value = value + 1`).run(name);
}
