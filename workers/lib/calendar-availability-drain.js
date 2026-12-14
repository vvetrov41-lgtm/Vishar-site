import { createSupabaseClient } from './supabase.js';
import {
  CalendarConnectorError,
  refreshGoogleAccessToken,
  validateCalendarRoute,
} from './google-calendar.js';
import { loadCalendarConnectionCredential } from './google-contacts-connection.js';
import { createGoogleAvailabilityProvider } from './google-calendar-availability.js';

const CALENDAR_AVAILABILITY_KINDS = new Set([
  'calendar_availability_create',
  'calendar_availability_update',
  'calendar_availability_cancel',
]);
const MAX_DRAIN_LIMIT = 20;
const DEFAULT_DRAIN_LIMIT = 10;
const DEFAULT_LEASE_SECONDS = 120;

function randomWorkerId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `calendar-availability-private-${suffix}`;
}

function safeLimit(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return DEFAULT_DRAIN_LIMIT;
  return Math.min(Math.max(parsed, 1), MAX_DRAIN_LIMIT);
}

function safeErrorCode(error) {
  const code = error instanceof CalendarConnectorError ? error.code : error?.code;
  return typeof code === 'string' && /^[a-z][a-z0-9_]{2,63}$/.test(code)
    ? code
    : 'calendar_connector_error';
}

function firstRow(value) {
  return Array.isArray(value) ? value[0] : value;
}

function validateClaimedAvailabilityJob(job) {
  const jobVersion = Number(job?.calendar_version);
  const currentVersion = Number(job?.current_calendar_version);
  if (
    !job?.outbox_id
    || !job?.artist_id
    || !job?.availability_block_id
    || !CALENDAR_AVAILABILITY_KINDS.has(job.kind)
    || !Number.isInteger(jobVersion)
    || jobVersion < 0
    || !Number.isInteger(currentVersion)
    || currentVersion < 0
    || job?.job_valid !== true
  ) {
    throw new CalendarConnectorError('calendar_job_invalid');
  }

  return {
    ...job,
    calendar_version: jobVersion,
    current_calendar_version: currentVersion,
    obsolete: jobVersion < currentVersion,
  };
}

async function recordResult(supabase, job, workerId, result) {
  return supabase.rpc('record_calendar_availability_outbox_result', {
    p_outbox_id: job.outbox_id,
    p_worker_id: workerId,
    p_calendar_version: job.calendar_version,
    p_succeeded: result.succeeded,
    p_event_id: result.eventId || null,
    p_error_code: result.suppressed ? 'calendar_projection_suppressed' : (result.succeeded ? null : result.errorCode),
  });
}

async function processJob(job, env, supabase, workerId, fetchImpl) {
  const claimed = validateClaimedAvailabilityJob(job);

  if (claimed.obsolete) {
    await recordResult(supabase, claimed, workerId, { succeeded: true });
    return { outboxId: claimed.outbox_id, outcome: 'obsolete' };
  }

  if (claimed.calendar_version > claimed.current_calendar_version) {
    throw new CalendarConnectorError('calendar_version_invalid');
  }

  const resolved = await supabase.rpc('resolve_outbox_route', {
    p_outbox_id: claimed.outbox_id,
  });
  const route = firstRow(resolved);
  const { artist, calendarId } = validateCalendarRoute(route, claimed);
  // The shared studio calendar is a work-booking projection. Vladimir's
  // personal holds remain authoritative in CRM, never in a provider calendar.
  // Old projections are removed only from the pinned studio destination.
  const suppressPersonal = artist.alias === 'vladimir' && claimed.block_kind === 'personal';
  if (suppressPersonal && calendarId !== 'info@labeltattooprivate.co.uk') {
    // A changed destination cannot prove the absence of an old studio copy.
    // Fail closed, rather than touching a native personal calendar event.
    throw new CalendarConnectorError('provider_route_invalid');
  }
  const { credential: tokenRecord, verifyAfterRefresh } = await loadCalendarConnectionCredential(env, claimed, route, fetchImpl);
  const accessToken = await refreshGoogleAccessToken(env, tokenRecord.refreshToken, fetchImpl);
  if (verifyAfterRefresh) {
    const latest = await supabase.rpc('resolve_outbox_route', { p_outbox_id: claimed.outbox_id });
    await verifyAfterRefresh(firstRow(latest));
  }
  const provider = createGoogleAvailabilityProvider({
    accessToken,
    calendarId,
    fetchImpl,
  });

  if (suppressPersonal) {
    await provider.removeOwnedStudioProjection(claimed);
    await recordResult(supabase, claimed, workerId, { succeeded: true, suppressed: true });
    return { outboxId: claimed.outbox_id, outcome: 'succeeded', projection: 'suppressed' };
  }

  let result;
  if (claimed.kind === 'calendar_availability_create') {
    result = await provider.createEvent(claimed);
  } else if (claimed.kind === 'calendar_availability_update') {
    result = await provider.updateEvent(claimed);
  } else {
    result = await provider.cancelEvent(claimed);
  }

  await recordResult(supabase, claimed, workerId, {
    succeeded: true,
    eventId: claimed.kind === 'calendar_availability_cancel'
      ? null
      : result.providerEventId,
  });
  return { outboxId: claimed.outbox_id, outcome: 'succeeded' };
}

export async function drainCalendarAvailabilityOutbox(env, {
  fetchImpl = fetch,
  limit = DEFAULT_DRAIN_LIMIT,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  workerId = randomWorkerId(),
} = {}) {
  const supabase = createSupabaseClient(env, fetchImpl);
  const claimed = await supabase.rpc('claim_calendar_availability_outbox', {
    p_worker_id: workerId,
    p_limit: safeLimit(limit),
    p_lease_seconds: leaseSeconds,
  });
  const jobs = Array.isArray(claimed) ? claimed : [];
  const results = [];

  for (const rawJob of jobs) {
    let job = rawJob;
    try {
      job = validateClaimedAvailabilityJob(rawJob);
      results.push(await processJob(job, env, supabase, workerId, fetchImpl));
    } catch (error) {
      const errorCode = safeErrorCode(error);
      if (job?.outbox_id) {
        try {
          const parsedVersion = Number(job?.calendar_version);
          await recordResult(supabase, {
            ...job,
            calendar_version: Number.isInteger(parsedVersion) ? parsedVersion : null,
          }, workerId, {
            succeeded: false,
            errorCode,
          });
          results.push({ outboxId: job.outbox_id, outcome: 'failed', errorCode });
          continue;
        } catch {
          results.push({ outboxId: job.outbox_id, outcome: 'unrecorded', errorCode });
          continue;
        }
      }
      results.push({ outboxId: null, outcome: 'invalid', errorCode });
    }
  }

  return {
    claimed: jobs.length,
    succeeded: results.filter((item) => item.outcome === 'succeeded').length,
    obsolete: results.filter((item) => item.outcome === 'obsolete').length,
    failed: results.filter((item) => item.outcome === 'failed').length,
    unrecorded: results.filter((item) => item.outcome === 'unrecorded').length,
    results,
  };
}

export const __testing = {
  CALENDAR_AVAILABILITY_KINDS,
  safeLimit,
  safeErrorCode,
  validateClaimedAvailabilityJob,
};
