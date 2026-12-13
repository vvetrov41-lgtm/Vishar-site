import { CalendarConnectorError, normalizeCalendarId } from './google-calendar.js';

const GOOGLE_CALENDAR_BASE_URL = 'https://www.googleapis.com/calendar/v3';
const EVENT_ID_PREFIX = 'vishar';
const TRANSIENT_PROVIDER_REASONS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'quotaExceeded',
]);

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Bound on empty continuation pages when proving a studio copy is absent.
const ABSENCE_MAX_PAGES = 10;

export async function stableGoogleAvailabilityEventId(artistId, blockId) {
  if (!artistId || !blockId) {
    throw new CalendarConnectorError('calendar_job_invalid');
  }
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${artistId}:availability:${blockId}`),
  );
  return `${EVENT_ID_PREFIX}${bytesToHex(new Uint8Array(digest))}`;
}

function availabilityLabel(value) {
  switch (value) {
    case 'day_off': return 'Day off';
    case 'holiday': return 'Holiday';
    case 'personal': return 'Personal';
    case 'other': return 'Unavailable';
    default: throw new CalendarConnectorError('calendar_job_invalid');
  }
}

function zonedDate(value, timeZone) {
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf()) || typeof timeZone !== 'string' || !timeZone.trim()) {
    throw new CalendarConnectorError('calendar_job_invalid');
  }

  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    throw new CalendarConnectorError('calendar_job_invalid');
  }

  const part = (type) => parts.find((item) => item.type === type)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (!year || !month || !day) throw new CalendarConnectorError('calendar_job_invalid');
  return `${year}-${month}-${day}`;
}

export function buildGoogleAvailabilityEvent(job, { eventId = null, includeId = false } = {}) {
  if (
    !job?.availability_block_id
    || !job?.artist_id
    || !Number.isInteger(Number(job.calendar_version))
    || !job?.block_kind
    || !job?.start_at
    || !job?.end_at
    || typeof job?.is_all_day !== 'boolean'
    || !job?.artist_timezone
  ) {
    throw new CalendarConnectorError('calendar_job_invalid');
  }

  const start = new Date(job.start_at);
  const end = new Date(job.end_at);
  if (!Number.isFinite(start.valueOf()) || !Number.isFinite(end.valueOf()) || end <= start) {
    throw new CalendarConnectorError('calendar_job_invalid');
  }

  const event = {
    status: 'confirmed',
    summary: `Time off · ${availabilityLabel(job.block_kind)}`,
    description: [
      'Vishar CRM time off',
      `Availability block ID: ${job.availability_block_id}`,
    ].join('\n'),
    start: job.is_all_day
      ? { date: zonedDate(job.start_at, job.artist_timezone) }
      : { dateTime: start.toISOString(), timeZone: job.artist_timezone },
    end: job.is_all_day
      ? { date: zonedDate(job.end_at, job.artist_timezone) }
      : { dateTime: end.toISOString(), timeZone: job.artist_timezone },
    transparency: 'opaque',
    visibility: 'private',
    extendedProperties: {
      private: {
        visharAvailabilityBlockId: job.availability_block_id,
        visharArtistId: job.artist_id,
        visharCalendarVersion: String(job.calendar_version),
      },
    },
  };

  if (includeId) event.id = eventId;
  return event;
}

function providerReasons(body) {
  const errors = Array.isArray(body?.error?.errors) ? body.error.errors : [];
  return errors
    .map((item) => typeof item?.reason === 'string' ? item.reason : '')
    .filter(Boolean);
}

function providerError(status, body = {}) {
  if (status === 404 || status === 410) return new CalendarConnectorError('calendar_event_not_found');
  if (status === 401) return new CalendarConnectorError('calendar_oauth_expired');
  if (
    status === 429
    || status >= 500
    || (status === 403 && providerReasons(body).some((reason) => TRANSIENT_PROVIDER_REASONS.has(reason)))
  ) {
    return new CalendarConnectorError('calendar_provider_unavailable');
  }
  return new CalendarConnectorError('calendar_provider_rejected');
}

function providerEventResult(body, fallbackEventId) {
  if (body?.status === 'cancelled') {
    throw new CalendarConnectorError('calendar_provider_rejected');
  }
  return { providerEventId: body?.id || fallbackEventId };
}

async function readProviderJson(response) {
  if (response.status === 204) return {};
  return response.json().catch(() => ({}));
}

export function createGoogleAvailabilityProvider({
  accessToken,
  calendarId = 'primary',
  fetchImpl = fetch,
}) {
  if (!accessToken) {
    throw new CalendarConnectorError('calendar_not_configured');
  }

  const targetCalendarId = normalizeCalendarId(calendarId);
  const calendarPath = `${GOOGLE_CALENDAR_BASE_URL}/calendars/${encodeURIComponent(targetCalendarId)}/events`;
  const primaryCalendarPath = `${GOOGLE_CALENDAR_BASE_URL}/calendars/primary/events`;
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  async function patchEvent(eventId, job) {
    const response = await fetchImpl(
      `${calendarPath}/${encodeURIComponent(eventId)}?sendUpdates=none`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify(buildGoogleAvailabilityEvent(job)),
      },
    );
    const body = await readProviderJson(response);
    if (!response.ok) throw providerError(response.status, body);
    return providerEventResult(body, eventId);
  }

  async function insertEvent(job) {
    const eventId = await stableGoogleAvailabilityEventId(job.artist_id, job.availability_block_id);
    const response = await fetchImpl(`${calendarPath}?sendUpdates=none`, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildGoogleAvailabilityEvent(job, {
        eventId,
        includeId: true,
      })),
    });
    if (response.status === 409) return patchEvent(eventId, job);
    const body = await readProviderJson(response);
    if (!response.ok) throw providerError(response.status, body);
    return providerEventResult(body, eventId);
  }

  async function cleanupPrimaryEvent(eventId) {
    if (targetCalendarId === 'primary' || !eventId) return;
    const response = await fetchImpl(
      `${primaryCalendarPath}/${encodeURIComponent(eventId)}?sendUpdates=none`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (response.ok || response.status === 404 || response.status === 410) return;
    throw providerError(response.status, await readProviderJson(response));
  }

  // An event-level 404/410 can also mean that the calendar is inaccessible.
  // List the same studio calendar with the same credential and a narrow CRM
  // identity filter. Only a complete, empty result with private-event access
  // proves absence; do not acknowledge a hidden or still-existing projection.
  //
  // Google may return a page with no items but a nextPageToken for filtered
  // queries; such a page is incomplete, not evidence of a remaining event.
  // Follow tokens up to a fixed bound; every page must be empty and writable.
  // Any item, an unbounded/repeated token or malformed page stays fail-closed.
  async function confirmStudioProjectionAbsent(job) {
    const seen = new Set();
    let pageToken = null;
    for (let page = 0; page < ABSENCE_MAX_PAGES; page += 1) {
      const query = new URLSearchParams({
        privateExtendedProperty: 'visharAvailabilityBlockId=' + job.availability_block_id,
        showDeleted: 'false',
        maxResults: '1',
        fields: 'kind,accessRole,nextPageToken,items(id,status)',
      });
      if (pageToken) query.set('pageToken', pageToken);
      const response = await fetchImpl(calendarPath + '?' + query, { method: 'GET', headers });
      const body = await readProviderJson(response);
      if (response.status === 404 || response.status === 410) {
        throw new CalendarConnectorError('calendar_provider_rejected');
      }
      if (!response.ok) throw providerError(response.status, body);
      if (body.kind !== 'calendar#events' || !Array.isArray(body.items)) {
        throw new CalendarConnectorError('calendar_provider_unavailable');
      }
      if (body.accessRole !== 'writer' && body.accessRole !== 'owner') {
        throw new CalendarConnectorError('calendar_provider_rejected');
      }
      if (body.items.length !== 0) {
        throw new CalendarConnectorError('calendar_provider_unavailable');
      }
      if (body.nextPageToken === undefined || body.nextPageToken === null || body.nextPageToken === '') return;
      if (typeof body.nextPageToken !== 'string' || body.nextPageToken.length > 1024 || seen.has(body.nextPageToken)) {
        throw new CalendarConnectorError('calendar_provider_unavailable');
      }
      seen.add(body.nextPageToken);
      pageToken = body.nextPageToken;
    }
    throw new CalendarConnectorError('calendar_provider_unavailable');
  }

  return {
    async removeOwnedStudioProjection(job) {
      if (targetCalendarId !== 'info@labeltattooprivate.co.uk') {
        throw new CalendarConnectorError('provider_route_invalid');
      }
      const eventId = await stableGoogleAvailabilityEventId(job.artist_id, job.availability_block_id);
      if (job.calendar_event_id && job.calendar_event_id !== eventId) {
        throw new CalendarConnectorError('calendar_event_identity_mismatch');
      }
      const eventPath = `${calendarPath}/${encodeURIComponent(eventId)}`;
      const response = await fetchImpl(eventPath, { method: 'GET', headers });
      if (response.status === 404 || response.status === 410) return confirmStudioProjectionAbsent(job);
      const body = await readProviderJson(response);
      if (!response.ok) throw providerError(response.status, body);
      if (body.status === 'cancelled') {
        if (body.id !== eventId) throw new CalendarConnectorError('calendar_event_identity_mismatch');
        return confirmStudioProjectionAbsent(job);
      }
      const identity = body.extendedProperties?.private;
      if (body.id !== eventId || identity?.visharAvailabilityBlockId !== job.availability_block_id
          || identity?.visharArtistId !== job.artist_id || typeof body.etag !== 'string' || !body.etag
          || !/^[0-9]{1,9}$/.test(identity?.visharCalendarVersion ?? '')) {
        throw new CalendarConnectorError('calendar_event_identity_mismatch');
      }
      // A newer provider projection belongs to a concurrent later version.
      if (Number(identity.visharCalendarVersion) > Number(job.calendar_version)) {
        throw new CalendarConnectorError('calendar_provider_unavailable');
      }
      // Never use cleanupPrimaryEvent here: native personal events must remain.
      const deletion = await fetchImpl(`${eventPath}?sendUpdates=none`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}`, 'If-Match': body.etag },
      });
      if (deletion.ok) return;
      if (deletion.status === 404 || deletion.status === 410) return confirmStudioProjectionAbsent(job);
      if (deletion.status === 412) throw new CalendarConnectorError('calendar_provider_unavailable');
      throw providerError(deletion.status, await readProviderJson(deletion));
    },

    async createEvent(job) {
      const result = await insertEvent(job);
      await cleanupPrimaryEvent(result.providerEventId);
      return result;
    },

    async updateEvent(job) {
      const eventId = job.calendar_event_id
        || await stableGoogleAvailabilityEventId(job.artist_id, job.availability_block_id);
      let result;
      try {
        result = await patchEvent(eventId, job);
      } catch (error) {
        if (
          error instanceof CalendarConnectorError
          && error.code === 'calendar_event_not_found'
        ) {
          result = await insertEvent(job);
        } else {
          throw error;
        }
      }
      await cleanupPrimaryEvent(result.providerEventId);
      return result;
    },

    async cancelEvent(job) {
      const eventId = job.calendar_event_id
        || await stableGoogleAvailabilityEventId(job.artist_id, job.availability_block_id);
      const response = await fetchImpl(
        `${calendarPath}/${encodeURIComponent(eventId)}?sendUpdates=none`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!response.ok && response.status !== 404 && response.status !== 410) {
        throw providerError(response.status, await readProviderJson(response));
      }
      await cleanupPrimaryEvent(eventId);
      return { cancelled: true, providerEventId: eventId };
    },
  };
}

export const __testing = {
  TRANSIENT_PROVIDER_REASONS,
  availabilityLabel,
  zonedDate,
  providerReasons,
  providerEventResult,
};
