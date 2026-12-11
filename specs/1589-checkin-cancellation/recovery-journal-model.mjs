// Pure candidate projection, not an IndexedDB implementation or RPC adapter.
const validText = value => typeof value === 'string' && value.length > 0;
const fields = ['actorId', 'artistId', 'sessionId', 'jobId'];
const sameScope = (a, b) => Boolean(a && b && fields.every(key => validText(a[key]) && a[key] === b[key]));
const validAttempt = (attempt, scope) => sameScope(attempt, scope)
  && validText(attempt.operationId) && validText(attempt.revision);
const sameAttempt = (a, b) => sameScope(a, b) && a.operationId === b.operationId && a.revision === b.revision;
const unavailable = () => ({ state: 'unavailable', canCancel: false });

// 'clear' local input must be produced by a verified durable journal lifecycle,
// never merely by opening a new database. The caller authenticates scope and
// validates the raw server response; this function cannot establish either.
export function projectRecovery(scope, local, server) {
  if (!sameScope(scope, scope) || !sameScope(local?.scope, scope)
    || !sameScope(server?.scope, scope)) return unavailable();
  if (!['clear', 'pending'].includes(local.state)
    || !['clear', 'pending'].includes(server.state)
    || !validText(server.revision) || typeof server.canCancel !== 'boolean') return unavailable();
  if (local.state === 'clear' && local.attempt != null) return unavailable();
  if (server.state === 'clear' && server.attempt != null) return unavailable();
  if (local.state === 'pending' && !validAttempt(local.attempt, scope)) return unavailable();
  if (server.state === 'pending' && (!validAttempt(server.attempt, scope) || server.canCancel)) return unavailable();
  if (local.state === 'clear' && server.state === 'pending') {
    // Restore the authenticated server attempt durably before projection.
    return unavailable();
  }
  if (local.state === 'pending') {
    if (server.state === 'pending' && !sameAttempt(local.attempt, server.attempt)) return unavailable();
    return { state: 'pending', attempt: Object.fromEntries([...fields, 'operationId', 'revision'].map(key => [key, local.attempt[key]])), canCancel: false };
  }
  return { state: 'clear', canCancel: server.canCancel };
}
