// Offline candidate only. No Worker route, network, credential store or production binding.
// The caller must implement a trusted server-side grant resolver and trusted time.
// Never populate a grant from the external body or expose a database binding to Muse.
import { validateMuseBatch } from './muse-data-provider-candidate.mjs';

export const INSERT = "INSERT INTO receipts VALUES (?,?,?,?,?,?)\n ON CONFLICT(provider,artist,account,batch_id) DO NOTHING RETURNING receipt_id";
export const READ = "SELECT receipt_id,canonical FROM receipts\n WHERE provider=? AND artist=? AND account=? AND batch_id=?";
const uuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const ref = v => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(v);
const exact = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).sort().join(',') === keys;
const result = (status, code) => ({status, body:{code}});
const unavailable = () => result(503,'unavailable');

// Only the known trigger aborts are conflicts. Unrecognized driver errors,
// timeouts and uncertain commit outcomes are retryable with the SAME batch ID.
// Exact D1 wrapper forms remain subject to hosted staging verification.
function conflict(error) {
  const m = error instanceof Error ? error.message : '';
  return ['muse_batch_conflict','muse_observation_conflict',
    'D1_ERROR: muse_batch_conflict: SQLITE_CONSTRAINT',
    'D1_ERROR: muse_observation_conflict: SQLITE_CONSTRAINT',
    'D1_ERROR: muse_batch_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)',
    'D1_ERROR: muse_observation_conflict: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_TRIGGER)'].includes(m);
}
// Both the starting time and the fresh clock are server-owned. Never use caller time.
export async function admitMuseBatch({credential, input, resolveGrant, db, nowMs, readNowMs, newReceiptId} = {}) {
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0 || typeof readNowMs !== 'function' || typeof resolveGrant !== 'function' ||
      typeof newReceiptId !== 'function' || typeof db?.batch !== 'function' ||
      typeof db?.prepare !== 'function') return unavailable();
  // Opaque token; resolver is the authentication boundary, not this shape check.
  if (typeof credential !== 'string' || credential.length < 32 || credential.length > 512 ||
      /[^\x21-\x7e]/.test(credential)) return result(401,'unauthorized');
  let grant;
  try { grant = await resolveGrant(credential); } catch { return unavailable(); }
  if (grant == null) return result(401,'unauthorized');
  let resolvedAt;
  try { resolvedAt = readNowMs(); } catch { return unavailable(); }
  if (!Number.isSafeInteger(resolvedAt) || resolvedAt < nowMs) return unavailable();
  if (!exact(grant,'account,active,artist,expires_at,permission,policy,provider') ||
      grant.active !== true || grant.provider !== 'muse' || grant.permission !== 'muse:admit' ||
      !Number.isSafeInteger(grant.expires_at) || grant.expires_at <= resolvedAt ||
      !ref(grant.artist) || !ref(grant.account)) return result(403,'forbidden');
  // Only the server policy selects the storage scope, metric definitions and period.
  let checked;
  try { checked = validateMuseBatch(input, grant.policy, resolvedAt); } catch { return unavailable(); }
  if (!checked.ok) return checked.code === 'policy' ? unavailable() : result(422,'invalid_batch');
  let proposal, statements;
  try {
    proposal = newReceiptId();
    if (!uuid(proposal)) return unavailable();
    const key = [grant.provider,grant.artist,grant.account,checked.normalized.batch_id];
    statements = [db.prepare(INSERT).bind(...key,proposal,checked.canonical),db.prepare(READ).bind(...key)];
    // No await between this check and dispatch. This is not atomic revocation
    // or a guarantee that queued storage execution starts before expiry.
    const dispatchAt = readNowMs();
    if (!Number.isSafeInteger(dispatchAt) || dispatchAt < resolvedAt) return unavailable();
    if (dispatchAt >= grant.expires_at) return result(403,'forbidden');
  } catch { return unavailable(); }
  try {
    const response = await db.batch(statements);
    // Both statements must succeed. An ambiguous outcome must never invent a receipt.
    if (!Array.isArray(response) || response.length !== 2 ||
        !response.every(x => x?.success === true && Array.isArray(x.results))) return unavailable();
    const [created,saved] = response.map(x => x.results);
    if (created.length > 1 || saved.length !== 1 ||
        !exact(saved[0],'canonical,receipt_id') || saved[0].canonical !== checked.canonical ||
        !uuid(saved[0].receipt_id)) return unavailable();
    if (created.length === 1 && (!exact(created[0],'receipt_id') ||
        created[0].receipt_id !== proposal || saved[0].receipt_id !== proposal)) return unavailable();
    return {status:created.length ? 201 : 200,body:{receipt_id:saved[0].receipt_id}};
  } catch (error) { return conflict(error) ? result(409,'conflict') : unavailable(); }
}
