// Offline acceptance model for #1572. Not imported by CRM.
// The input is already server-authorized for the artist and integration.
export function projectHealth(source) {
  if (!source?.expected || source.lifecycle === 'disabled') return null;
  if (source.lifecycle === 'action_required') {
    return { health: 'action_required', coverage: 'incomplete' };
  }
  if (source.lifecycle !== 'connected') {
    return { health: 'unknown', coverage: 'unknown' };
  }

  const validGeneration = Number.isSafeInteger(source.generation) && source.generation >= 0;
  const currentSuccess = (evidence) => validGeneration
    && evidence?.ok === true
    && evidence.generation === source.generation
    && Number.isSafeInteger(evidence.sequence)
    && evidence.sequence >= 0;
  const read = source.providerRead;
  const reconciled = source.inboxReconciled;
  if (!currentSuccess(read) || (source.requiresInboxReconciliation
    && (!currentSuccess(reconciled) || reconciled.sequence <= read.sequence))) {
    return { health: 'verifying', coverage: 'incomplete' };
  }

  const coverage = source.requiresInboxReconciliation
    ? (source.freshness === 'fresh' ? 'fresh' : source.freshness === 'stale' ? 'stale' : 'unknown')
    : 'not_applicable';
  return { health: 'connected', coverage };
}
