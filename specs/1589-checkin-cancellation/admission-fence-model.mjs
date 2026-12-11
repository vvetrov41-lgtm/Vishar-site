// Pure sequential specification of a proposed admission fence. Synthetic IDs,
// no database, RPC, storage, network or product wiring. Each transition models
// ONE transaction under the same occurrence lock; actual serialization and
// authenticated server scope are implementation prerequisites, not proven here.
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const time = v => Number.isSafeInteger(v) && v >= 0;
const fields = ['artistId', 'sessionId', 'jobId'];
const sameScope = (a,b) => Boolean(a && b && fields.every(k => text(a[k]) && a[k] === b[k]));
const refused = state => ({ state, outcome: 'unavailable' });
export function initial(scope, revision) {
  if (!sameScope(scope, scope) || !text(revision)) throw Error('invalid synthetic occurrence');
  return { scope: Object.fromEntries(fields.map(k => [k,scope[k]])), revision,
    eligible: true, admissions: [], bindings: [], active: null };
}
const owned = (state, actor, attempt) => state.bindings.find(b => b.actor === actor && b.attempt === attempt);
const admission = (state, actor) => state.admissions.find(a => a.actor === actor);
const admissionReceipt = (scope, actor, a) => ({ ...scope, actorId: actor,
  revision: a.revision, generation: a.generation, validUntil:a.validUntil, admissionChallenge: a.challenge ?? a.history.at(-1).challenge });
const attemptReceipt = (scope, actor, a, attempt) => ({ ...admissionReceipt(scope,actor,a), operationId:attempt });
export function transition(state, request, trusted) {
  // 'trusted' is a synthetic stand-in for server authentication, eligibility
  // checks, and clock. A real caller must never supply these values.
  if (trusted?.authorized !== true || !text(trusted.actor) || !time(trusted.now)
      || !sameScope(request?.scope,state.scope)) return refused(state);
  const actor = trusted.actor, now = trusted.now;
  const current = admission(state,actor);
  if (request.action === 'recover') {
    if (request.revision !== state.revision || !text(request.challenge)
        || request.expectedGeneration !== (current?.generation ?? 0)) return refused(state);
    if (state.active) {
      if (state.active.actor !== actor) return refused(state);
      // Own binding restoration is not admission or authorization to send.
      // Retain its original revision/expiry even after the current view changes.
      return { state, outcome: 'pending', challenge:request.challenge,
        attempt: state.active.attempt, revision: state.active.revision, currentRevision:state.revision,
        originalAttempt:attemptReceipt(state.scope,actor,state.active,state.active.attempt) };
    }
    if (!state.eligible || !time(trusted.validUntil) || trusted.validUntil <= now) return refused(state);
    // A delayed/repeated recovery request must not silently advance the fence.
    // Challenge history is retained in this model; production needs durable
    // non-reuse/retention and a reviewed bound on storage.
    if (current?.history.some(a => a.challenge === request.challenge)) return refused(state);
    const generation = (current?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) return refused(state);
    const next = { actor, generation, revision: state.revision, validUntil: trusted.validUntil,
      history: [...(current?.history ?? []), { generation, revision: state.revision, challenge: request.challenge, validUntil:trusted.validUntil }], used: false };
    return { state: { ...state, admissions: [...state.admissions.filter(a => a.actor !== actor),next] },
      outcome: 'admitted', ...admissionReceipt(state.scope,actor,next), challenge: request.challenge, validUntil: next.validUntil };
  }
  if (request.action === 'prepare') {
    if (!state.eligible || state.active || !current || current.used || now >= current.validUntil
        || request.generation !== current.generation || request.admissionChallenge !== current.history.at(-1)?.challenge || request.revision !== state.revision
        || request.revision !== current.revision || !text(request.attempt) || owned(state,actor,request.attempt)) return refused(state);
    const binding = { actor, attempt: request.attempt, revision: state.revision, generation: current.generation, challenge:current.history.at(-1).challenge, validUntil:current.validUntil, status: 'pending' };
    return { state: { ...state, active: binding, bindings: [...state.bindings,binding],
      admissions: state.admissions.map(a => a.actor === actor ? { ...a, used: true } : a) }, outcome: 'prepared', ...attemptReceipt(state.scope,actor,current,request.attempt) };
  }
  if (request.action === 'reconcile') {
    const binding = owned(state,actor,request.attempt);
    // This model does not settle a committed reservation or dispatch. Only
    // prove that a missing mapping from a retired admission cannot appear.
    // Refresh ID is read-only correlation; repetition is not a mutation.
    if (binding || !current || current.used || now >= current.validUntil || current.revision !== state.revision
        || request.currentGeneration !== current.generation || request.currentAdmissionChallenge !== current.history.at(-1)?.challenge
        || !Number.isSafeInteger(request.generation) || request.generation <= 0
        || request.generation >= current.generation || request.revision !== state.revision
        || !current.history.some(a => a.generation === request.generation && a.revision === request.originalRevision && a.challenge === request.admissionChallenge)
        || !state.eligible || state.active || !text(request.attempt) || !text(request.challenge)) return refused(state);
    const old = current.history.find(a => a.generation === request.generation);
    return { state, outcome: 'retired_admission', challenge: request.challenge, attempt: request.attempt, generation: request.generation, originalRevision: request.originalRevision, admissionChallenge: request.admissionChallenge, revision: state.revision,
      refreshId:request.challenge, retiredAttempt:attemptReceipt(state.scope,actor,old,request.attempt),
      currentAdmission:admissionReceipt(state.scope,actor,current) };
  }
  return refused(state);
}
// Synthetic change of authoritative observation: old admissions must not be
// reusable even if a displayed revision repeats. A real revision must include
// the monotonic generation already exercised in the SQL candidate.
export function changeObservation(state, revision, eligible) {
  if (!text(revision) || typeof eligible !== 'boolean') throw Error('invalid observation');
  return { ...state, revision, eligible, admissions: state.admissions.map(a => ({ ...a, used: true })) };
}
