// Offline acceptance model for #1572. Not imported by CRM.
// The input is already server-authorized for the artist and integration.
const pgBigintMax = 9223372036854775807n;
const pgUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function validGeneration(value) {
  return (Number.isSafeInteger(value) && value >= 0) ||
    (typeof value === 'string' && value.length === 36 && pgUuid.test(value));
}

function parseSequence(value) {
  // Existing fixtures use safe numbers. The PostgreSQL boundary must project
  // bigint as canonical decimal text, never through a potentially rounded JS number.
  if (Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value !== 'string' || value.length > 19 || !/^(0|[1-9][0-9]*)$/u.test(value)) return null;
  const parsed = BigInt(value);
  return parsed <= pgBigintMax && parsed.toString() === value ? parsed : null;
}

export function projectHealth(source) {
  if (typeof source?.expected !== 'boolean') return { health: 'unknown', coverage: 'incomplete' };
  if (source.expected === false || source.lifecycle === 'disabled') return null;
  if (source.lifecycle === 'action_required') {
    return { health: 'action_required', coverage: 'incomplete' };
  }
  if (source.lifecycle !== 'connected') {
    return { health: 'unknown', coverage: 'unknown' };
  }

  if (typeof source.requiresInboxReconciliation !== 'boolean') {
    return { health: 'unknown', coverage: 'incomplete' };
  }

  const currentSequence = (evidence) => validGeneration(source.generation)
    && evidence?.ok === true
    && evidence.generation === source.generation ? parseSequence(evidence.sequence) : null;
  const readSequence = currentSequence(source.providerRead);
  const reconciledSequence = currentSequence(source.inboxReconciled);
  if (readSequence === null || (source.requiresInboxReconciliation
    && (reconciledSequence === null || reconciledSequence <= readSequence))) {
    return { health: 'verifying', coverage: 'incomplete' };
  }

  // Reconciliation controls recovery, not whether provider data can be stale.
  const coverage = source.freshness === 'fresh' ? 'fresh' : source.freshness === 'stale' ? 'stale' : 'unknown';
  return { health: 'connected', coverage };
}
