import { SupabaseError, createSupabaseClient } from './supabase.js';
import {
  CalendarConnectorError,
  createGoogleCalendarProvider,
  refreshGoogleAccessToken,
  validateCalendarRoute,
} from './google-calendar.js';
import { loadCalendarConnectionCredential } from './google-contacts-connection.js';

const CALENDAR_KINDS = new Set(['calendar_create', 'calendar_update', 'calendar_cancel']);
const MAX_DRAIN_LIMIT = 20;
const DEFAULT_DRAIN_LIMIT = 10;
const DEFAULT_LEASE_SECONDS = 120;

function randomWorkerId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `calendar-worker-${suffix}`;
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

function validateClaimedJob(job) {
  const jobVersion = Number(job?.calendar_version);
  const currentVersion = Number(job?.current_calendar_version);
  if (
    !job?.outbox_id
    || !job?.artist_id
    || !job?.session_id
    || !CALENDAR_KINDS.has(job.kind)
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
  return supabase.rpc('record_calendar_outbox_result', {
    p_outbox_id: job.outbox_id,
    p_worker_id: workerId,
    p_calendar_version: job.calendar_version,
    p_succeeded: result.succeeded,
    p_event_id: result.eventId || null,
    p_error_code: result.succeeded ? null : result.errorCode,
  });
}

// Proof of the destination this attempt is about to use, so that a later
// reconnect cannot mistake it for whatever the route says by then. For an
// ordinary job the first one is best effort: without it the job stays dead if the
// grant has expired, and sync goes on. For a requeued job, and for any create
// about to write, it is the permission to proceed.
async function recordAttemptReceipt(supabase, job, workerId, artist, calendarId) {
  try {
    return await supabase.rpc('service_record_calendar_attempt', {
      p_outbox_id: job.outbox_id,
      p_worker_id: workerId,
      p_calendar_version: job.calendar_version,
      p_integration_key: artist.integrationKey,
      p_account_label: artist.expectedEmail,
      p_calendar_id: calendarId,
    });
  } catch (error) {
    console.warn('calendar attempt receipt skipped', JSON.stringify({ code: safeErrorCode(error) }));
    return null;
  }
}

// Proceeds only on an explicit yes. Returns the outcome to report when the
// database has closed the job itself, or null when admitted. A thrown refusal is
// recorded as a failure and retried.
async function admit(supabase, job, workerId, artist, calendarId) {
  const receipt = await recordAttemptReceipt(supabase, job, workerId, artist, calendarId);
  if (receipt?.recorded === true) return null;
  if (receipt?.held === true) {
    return { outboxId: job.outbox_id, outcome: 'failed', errorCode: 'calendar_recovery_route_changed' };
  }
  throw new CalendarConnectorError(job.requeued ? 'calendar_recovery_unverified' : 'calendar_admission_unverified');
}

// Requeues jobs that died on an expired grant, after a verified reconnect. The
// database decides which; at most 50 per call.
async function requeueAfterReconnect(supabase) {
  try {
    await supabase.rpc('service_run_calendar_oauth_recovery', { p_limit: 50 });
  } catch (error) {
    console.warn('calendar reconnect recovery skipped', JSON.stringify({ code: safeErrorCode(error) }));
  }
}

// Requeued jobs have their own lease, so a Worker that does not check the bound
// destination never receives one.
async function claimRequeued(supabase, args) {
  try {
    const rows = await supabase.rpc('service_claim_calendar_recovery_outbox', args);
    return Array.isArray(rows) ? rows.map((row) => ({ ...row, requeued: true })) : [];
  } catch (error) {
    console.warn('calendar recovery claim skipped', JSON.stringify({ code: safeErrorCode(error) }));
    return [];
  }
}

// `resolve_outbox_route` raises (PostgREST 400) when the artist has no enabled
// Google Calendar integration, and the shared Supabase client labels every
// non-2xx `database_unavailable`. That told an artist who had simply never
// finished the Google consent that the CRM database was down, and it is what
// made this class of failure so hard to read in production. Auth failures and
// genuine backend outages keep their original code.
async function resolveCalendarRoute(supabase, claimed) {
  try {
    return await supabase.rpc('resolve_outbox_route', {
      p_outbox_id: claimed.outbox_id,
    });
  } catch (error) {
    if (
      error instanceof SupabaseError
      && error.status >= 400
      && error.status < 500
      && error.status !== 401
      && error.status !== 403
      && error.status !== 429
    ) {
      throw new CalendarConnectorError('calendar_not_configured');
    }
    throw error;
  }
}

// A video consultation should never be projected into a shared studio
// calendar. The OAuth owner's primary calendar is personal and the event
// must be marked private, regardless of the studio destination's styling.
// Other appointment types keep the artist's existing studio destination.
export function calendarProjectionForAppointment(job, destination, tokenRecord) {
  if (job?.appointment_type === 'video_consultation') {
    return {
      ...destination,
      calendarId: 'primary',
      eventVisibility: 'private',
      eventLabelId: null,
    };
  }
  return {
    ...destination,
    eventLabelId: destination.eventLabelId || tokenRecord?.eventLabelId || null,
  };
}

async function processJob(job, env, supabase, workerId, fetchImpl) {
  const claimed = validateClaimedJob(job);

  if (claimed.obsolete) {
    await recordResult(supabase, claimed, workerId, { succeeded: true });
    return { outboxId: claimed.outbox_id, outcome: 'obsolete' };
  }

  if (claimed.calendar_version > claimed.current_calendar_version) {
    throw new CalendarConnectorError('calendar_version_invalid');
  }

  const resolved = await resolveCalendarRoute(supabase, claimed);
  const route = firstRow(resolved);
  const validatedRoute = validateCalendarRoute(route, claimed);
  const { credential: tokenRecord, verifyAfterRefresh } = await loadCalendarConnectionCredential(env, claimed, route, fetchImpl);
  const {
    calendarId,
    eventLabelId,
    eventVisibility,
    eventDisplayName,
    eventColorId,
  } = calendarProjectionForAppointment(claimed, validatedRoute, tokenRecord);
  // Before the token request: a moved route costs no call to Google at all.
  if (claimed.requeued) {
    const refused = await admit(supabase, claimed, workerId, validatedRoute.artist, calendarId);
    if (refused) return refused;
  } else {
    await recordAttemptReceipt(supabase, claimed, workerId, validatedRoute.artist, calendarId);
  }
  const accessToken = await refreshGoogleAccessToken(env, tokenRecord.refreshToken, fetchImpl);
  if (verifyAfterRefresh) {
    const latest = await resolveCalendarRoute(supabase, claimed);
    await verifyAfterRefresh(firstRow(latest));
  }
  // The route, appointment or lease can change while Google answers, so ask
  // again with the same calendar and account, right before the write. A change
  // after this answer cannot be caught: there is no transaction with Google.
  // A create also asks when it is not a requeued job: an event written for a
  // cancelled appointment has no later job to remove it.
  if (claimed.requeued || claimed.kind === 'calendar_create') {
    const refused = await admit(supabase, claimed, workerId, validatedRoute.artist, calendarId);
    if (refused) return refused;
  }
  const provider = createGoogleCalendarProvider({
    accessToken,
    calendarId,
    crmReturnUrl: env.CRM_APPOINTMENTS_URL,
    eventVisibility,
    artistDisplayName: eventDisplayName,
    eventColorId,
    eventLabelId,
    fetchImpl,
  });

  let result;
  if (claimed.kind === 'calendar_create') {
    result = await provider.createEvent(claimed);
  } else if (claimed.kind === 'calendar_update') {
    result = await provider.updateEvent(claimed);
  } else {
    await provider.cancelEvent(claimed);
    result = { providerEventId: null };
  }

  await recordResult(supabase, claimed, workerId, {
    succeeded: true,
    eventId: result.providerEventId,
  });
  return { outboxId: claimed.outbox_id, outcome: 'succeeded' };
}

export async function drainCalendarOutbox(env, {
  fetchImpl = fetch,
  limit = DEFAULT_DRAIN_LIMIT,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  workerId = randomWorkerId(),
} = {}) {
  const supabase = createSupabaseClient(env, fetchImpl);
  await requeueAfterReconnect(supabase);
  const claimLimit = safeLimit(limit);
  const claimed = await supabase.rpc('claim_calendar_outbox', {
    p_worker_id: workerId,
    p_limit: claimLimit,
    p_lease_seconds: leaseSeconds,
  });
  const jobs = Array.isArray(claimed) ? claimed.map((row) => ({ ...row, requeued: false })) : [];
  if (jobs.length < claimLimit) {
    jobs.push(...await claimRequeued(supabase, {
      p_worker_id: workerId,
      p_limit: claimLimit - jobs.length,
      p_lease_seconds: leaseSeconds,
    }));
  }
  const results = [];

  for (const rawJob of jobs) {
    let job = rawJob;
    try {
      job = validateClaimedJob(rawJob);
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
  CALENDAR_KINDS,
  safeLimit,
  safeErrorCode,
  validateClaimedJob,
};
