// Unmounted orchestration model with synthetic ports. Not a transport adapter.
// Current actor/observation epoch must come from the authenticated host;
// the production server must independently authorize every request.
const fields = ['actorId','artistId','sessionId','jobId','operationId','revision','admissionChallenge'];
const valid = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const matches = (a,b) => Boolean(a && b && fields.every(k => valid(a[k]) && a[k] === b[k])
  && Number.isSafeInteger(a.generation) && a.generation > 0 && a.generation === b.generation && Number.isSafeInteger(a.validUntil) && a.validUntil>=0 && a.validUntil===b.validUntil);
const uncertain = () => ({ outcome: 'still_uncertain' });
export async function runConfirmedAttempt(confirmation, ports) {
  if (!matches(confirmation, confirmation) || !Number.isSafeInteger(confirmation.epoch)) return uncertain();
  // Canonical immutable snapshot; never carry mutable caller fields across awaits.
  const attempt = Object.freeze(Object.fromEntries([...fields,'generation','validUntil'].map(k => [k,confirmation[k]])));
  const epoch = confirmation.epoch;
  const current = (requireLive=false) => {
    const view = ports.current();
    return view?.epoch === epoch && view.eligible === true && matches(attempt,view)
      && (!requireLive || (view.clockFresh===true && Number.isSafeInteger(view.serverNow) && view.serverNow>=0 && view.serverNow<attempt.validUntil));
  };
  try {
    if (!current(true)) return uncertain();
    // The real port must atomically persist the EXACT admission and attempt,
    // including generation, challenge and validity, before resolving 'stored'.
    // The expanded IndexedDB store is unmounted; authenticated host time and
    // live transport remain implementation requirements.
    const stored = await ports.reserve(attempt);
    if (stored?.state !== 'stored' || !matches(stored.attempt,attempt) || !current(true)) return uncertain();
    const prepared = await ports.prepare(attempt);
    if (prepared?.outcome !== 'prepared' || !matches(prepared,attempt) || !current()) return uncertain();
    const result = await ports.cancel(attempt);
    if (!matches(result,attempt) || !current()) return uncertain();
    if (!['cancelled','already_cancelled'].includes(result.outcome)) return uncertain();
    // Keep the pending journal: terminal retirement is a separate exact
    // durable compare-and-set after server verification; no automatic retry.
    return { outcome: result.outcome };
  } catch { return uncertain(); }
}
