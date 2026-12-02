// Isolated delivery orchestration; not wired to a live scheduler or route.
// Adapters must be backend-only and atomically implement claim and ack.
import { sendMetaBookingDiagnostic, MetaAdsError } from './meta-ads.js';
import { validDiagnosticProviderContext } from './meta-diagnostic-provider-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function processMetaBookingDiagnostic(env, eventId, {
  claimDelivery, acknowledgeDelivery, fetchImpl = fetch,
  now = () => Math.floor(Date.now() / 1000),
  authorizeJob = () => true,
} = {}) {
  if (!validDiagnosticProviderContext(env, now() * 1000) || !UUID.test(eventId ?? '')
    || typeof claimDelivery !== 'function' || typeof acknowledgeDelivery !== 'function') {
    return { outcome: 'unavailable' };
  }
  let job;
  try { job = await claimDelivery(eventId); }
  catch { return { outcome: 'unavailable' }; }
  if (job == null) return { outcome: 'not_claimed' };
  if (job.run?.eventId !== eventId || !UUID.test(job.leaseId ?? '')
    || !Number.isInteger(job.attempt) || job.attempt < 1 || job.attempt > 3
    || !Number.isSafeInteger(job.leaseUntil)) return { outcome: 'unrecorded' };

  const nowSeconds = now();
  if (!Number.isSafeInteger(nowSeconds) || job.leaseUntil <= nowSeconds + 5
    || job.run?.expiresAt <= nowSeconds + 5
    || !validDiagnosticProviderContext(env, nowSeconds * 1000, job.run)
    || authorizeJob(job) !== true) return { outcome: 'unrecorded' };

  let succeeded = false;
  let retryable = false;
  let errorCode = null;
  try {
    await sendMetaBookingDiagnostic(env, { run: job.run, route: job.route, nowSeconds, fetchImpl });
    succeeded = true;
  } catch (error) {
    errorCode = error instanceof MetaAdsError ? error.code : 'meta_connector_error';
    retryable = error instanceof MetaAdsError && error.retryable === true;
  }
  try {
    const acknowledged = await acknowledgeDelivery({
      eventId, leaseId: job.leaseId, succeeded, retryable, errorCode,
    });
    if (acknowledged !== true) return { outcome: 'unrecorded' };
  } catch { return { outcome: 'unrecorded' }; }
  // Provider acknowledgement is not proof of attribution or deduplication.
  return succeeded ? { outcome: 'succeeded' } : { outcome: 'failed', errorCode, retryable };
}
