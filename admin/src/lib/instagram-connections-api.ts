// Instagram connection management.
//
// Connecting an Instagram professional account is a provider operation, not a
// database write, so it goes through the connector Worker rather than through
// Supabase. The CRM sends its own Supabase session and names an artist; the
// Worker asks the database whether that operator may manage that artist's
// integrations, and derives the integration selector itself.
//
// No token, app secret or provider account id is ever chosen, stored or read
// by this module. The status response deliberately carries only non-secret
// connection state.

import { apiMessage, ApiError, type CrmClient } from './api';
import type { ReelLabState, ReelTrack } from './reel-lab';

export interface InstagramConnectionStatus {
  artist_id: string;
  integration_key: string;
  is_enabled: boolean;
  connected: boolean;
  token_expires_at: string | null;
  needs_reconnect: boolean;
  insights_opt_in_available?: boolean;
  insights_granted?: boolean;
  manual_observation_available?: boolean;
}

export const REEL_INSIGHT_METRICS = ['views', 'reach', 'shares', 'saved', 'reels_skip_rate'] as const;
type ReelInsightMetric = typeof REEL_INSIGHT_METRICS[number];

export interface ReelInsightsSnapshot {
  capturedAt: string;
  metrics: Record<ReelInsightMetric, number | null>;
}

export function isReelMediaId(value: string): boolean {
  return value.length >= 5 && value.length <= 40 && !/[^0-9]/.test(value);
}

function projectReelInsights(value: any, mediaId: string): ReelInsightsSnapshot {
  const invalid = () => new ApiError(apiMessage('The Instagram connector returned invalid Reel statistics.'));
  if (value?.media?.id !== mediaId || typeof value.captured_at !== 'string'
    || !Number.isFinite(Date.parse(value.captured_at)) || !Array.isArray(value.insights?.data)
    || value.insights.data.length > REEL_INSIGHT_METRICS.length) throw invalid();
  const metrics: Record<ReelInsightMetric, number | null> = {
    views: null, reach: null, shares: null, saved: null, reels_skip_rate: null,
  };
  const seen = new Set<ReelInsightMetric>();
  for (const entry of value.insights.data) {
    const name = entry?.name as ReelInsightMetric;
    if (!REEL_INSIGHT_METRICS.includes(name) || seen.has(name) || entry.period !== 'lifetime'
      || entry.id !== `${mediaId}/insights/${name}/lifetime` || !Array.isArray(entry.values)
      || entry.values.length > 1) throw invalid();
    const metric = entry.values.length === 1 ? entry.values[0]?.value : null;
    if (entry.values.length === 1 && (typeof metric !== 'number' || !Number.isFinite(metric))) throw invalid();
    metrics[name] = metric;
    seen.add(name);
  }
  if (!seen.has('reels_skip_rate')) throw invalid();
  return { capturedAt: value.captured_at, metrics };
}

export interface ManualReelReading {
  mediaId: string;
  publishedAt: string;
  ageHours: 24 | 72 | 168;
  status: 'pending' | 'due' | 'missed' | 'captured';
  snapshot: ReelInsightsSnapshot | null;
}

function projectManualReelReadings(value: any): ManualReelReading[] {
  const invalid = () => new ApiError(apiMessage('The Instagram connector returned invalid Reel statistics.'));
  if (!Array.isArray(value?.readings) || value.readings.length > 900) throw invalid();
  const seen = new Set<string>();
  return value.readings.map((row: any) => {
    if (typeof row?.media_id !== 'string' || !isReelMediaId(row.media_id)
      || row.source_kind !== 'manual_owned' || row.placement !== 'unknown'
      || typeof row.published_at !== 'string' || !Number.isFinite(Date.parse(row.published_at))
      || ![24, 72, 168].includes(row.age_hours)
      || !['pending', 'due', 'missed', 'captured'].includes(row.status)
      || seen.has(`${row.media_id}:${row.age_hours}`)
      || (row.status !== 'captured' && row.bundle !== null)) throw invalid();
    seen.add(`${row.media_id}:${row.age_hours}`);
    return {
      mediaId: row.media_id, publishedAt: row.published_at, ageHours: row.age_hours,
      status: row.status, snapshot: row.status === 'captured' ? projectReelInsights(row.bundle, row.media_id) : null,
    };
  });
}

export interface InstagramIntegrationMetadata {
  id: string;
  artist_id: string;
  provider: 'instagram_login';
  integration_key: string;
  external_account_label: string | null;
  is_enabled: boolean;
  updated_at: string;
}

function isHostedInstagramConnectorHost(hostname: string): boolean {
  const labels = hostname.split('.');
  if (labels.length !== 3 || labels[1] !== 'vishartattoo' || labels[2] !== 'com') return false;
  return /^instagram(?:-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)?$/.test(labels[0]);
}

/**
 * Reads and validates the connector origin from build configuration.
 *
 * The origin is not free-form: a build that pointed the CRM at an arbitrary
 * host would be sending an operator's Supabase session somewhere unreviewed.
 */
export function readInstagramConnectorOrigin(
  env: Record<string, string | undefined>,
  allowLocal = false,
): string {
  const value = (env.VITE_INSTAGRAM_CONNECTOR_ORIGIN ?? '').trim();
  if (!value) return '';

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new ApiError(apiMessage('VITE_INSTAGRAM_CONNECTOR_ORIGIN must be a permitted connector root URL.'));
  }

  const loopback = allowLocal
    && parsed.protocol === 'http:'
    && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  const hosted = parsed.protocol === 'https:'
    && isHostedInstagramConnectorHost(parsed.hostname)
    && !parsed.port;

  if (
    (!hosted && !loopback)
    || parsed.username
    || parsed.password
    || parsed.pathname !== '/'
    || parsed.search
    || parsed.hash
  ) {
    throw new ApiError(apiMessage('VITE_INSTAGRAM_CONNECTOR_ORIGIN must be a permitted connector root URL.'));
  }

  return parsed.origin;
}

function assertMetadata(value: unknown): InstagramIntegrationMetadata[] {
  if (!Array.isArray(value)) throw new ApiError(apiMessage('Could not load Instagram connections.'));
  return value.map((row: any) => {
    if (
      !row
      || typeof row !== 'object'
      || typeof row.id !== 'string'
      || typeof row.artist_id !== 'string'
      || row.provider !== 'instagram_login'
      || typeof row.integration_key !== 'string'
      || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.integration_key)
      || (row.external_account_label !== null && typeof row.external_account_label !== 'string')
      || typeof row.is_enabled !== 'boolean'
      || typeof row.updated_at !== 'string'
    ) {
      throw new ApiError(apiMessage('Could not load Instagram connections.'));
    }
    return row as InstagramIntegrationMetadata;
  });
}

const REEL_LAB_FAILURES = {
  not_found: 'Reels Lab is not switched on in the connector yet.',
  invalid_reel_request: 'The connector did not accept these values. Nothing was changed.',
  reel_already_used: 'This variant or Reel is already registered. Nothing was changed.',
  reel_schedule_too_close: 'Two Reels of this artist are less than three hours apart. Nothing was scheduled.',
  reel_batch_changed: 'This package was changed elsewhere. Reload it and check again.',
  reel_state_changed: 'This video is already in another state. Reload the package.',
  reel_batch_not_found: 'This package was not found for the selected artist.',
  reel_file_mismatch: 'The uploaded file differs from the manifest. That attempt was rejected.',
  reel_file_missing: 'The video file is not uploaded.',
  reel_storage_unavailable: 'Private video storage is unavailable right now.',
  reel_publishing_unavailable: 'Publishing through Instagram is not available for this artist yet.',
  reel_publishing_consent_missing: 'This artist has not given the separate publishing permission, or it expired.',
  reel_publishing_permission_missing: 'Meta did not accept the publishing permission of this artist.',
  reel_meta_rate_limited: 'Meta limits requests right now. Try again later.',
  reel_meta_refused: 'Meta refused this request.',
  reel_meta_unreachable: 'Meta did not answer. Try again later.',
  instagram_reconnect_required: 'Reconnect Instagram for this artist first.',
  instagram_insights_permission_missing: 'The separate statistics permission is needed to check this Reel.',
  instagram_reel_not_found: 'This Reel was not found on the connected account.',
  instagram_reel_unverified: 'This Reel could not be verified as belonging to the connected account.',
} as const;

function connectorFailureMessage(status: number, payload: unknown, reelLab = false): string {
  if (status === 401) return 'Your CRM session has expired. Sign in again.';
  if (status === 403) return 'You cannot manage this artist Instagram connection.';
  if (status === 429) return 'Too many attempts. Try again shortly.';

  const code = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as { error?: unknown }).error
    : null;
  if (code === 'session_verification_unavailable') {
    return 'CRM could not verify your session with its authorization service. Try again shortly.';
  }
  if (code === 'session_verification_request_failed') {
    return 'CRM could not reach its session verification service. Try again shortly.';
  }
  if (code === 'session_verification_upstream_failed') {
    return 'CRM received an unexpected response from its session verification service. Try again shortly.';
  }
  if (code === 'session_verification_response_invalid') {
    return 'CRM received an invalid session verification response. Try again shortly.';
  }
  if (code === 'instagram_insights_consent_unavailable') {
    return apiMessage('Reels insights consent is not available for this Instagram connection.');
  }
  if (code === 'authorization_backend_unavailable') {
    return 'CRM could not complete the Instagram permission check. Try again shortly.';
  }
  if (typeof code === 'string' && reelLab && Object.hasOwn(REEL_LAB_FAILURES, code)) {
    return apiMessage(REEL_LAB_FAILURES[code as keyof typeof REEL_LAB_FAILURES]);
  }
  return 'The Instagram connector is unavailable right now.';
}

export function createInstagramConnectionsApi(
  client: CrmClient,
  options: {
    connectorOrigin?: string;
    fetcher?: typeof globalThis.fetch;
  } = {},
) {
  const origin = options.connectorOrigin
    ?? readInstagramConnectorOrigin(
      (import.meta as any).env ?? {},
      Boolean((import.meta as any).env?.DEV),
    );
  const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);

  async function sessionToken(): Promise<string> {
    const { data } = await client.auth.getSession();
    const token = data?.session?.access_token;
    if (typeof token !== 'string' || !token) {
      throw new ApiError(apiMessage('Your CRM session has expired. Sign in again.'));
    }
    return token;
  }

  async function call(path: string, init: RequestInit = {}): Promise<any> {
    if (!origin) throw new ApiError(apiMessage('The Instagram connector is not configured in this build.'));
    const token = await sessionToken();
    const response = await fetcher(`${origin}${path}`, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        authorization: `Bearer ${token}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(connectorFailureMessage(response.status, payload, path.startsWith('/v1/reels/')));
    }
    return payload;
  }

  return {
    instagramConnectorConfigured: Boolean(origin),

    async listInstagramIntegrations(): Promise<InstagramIntegrationMetadata[]> {
      const result = await client
        .from('artist_integrations')
        .select('id, artist_id, provider, integration_key, external_account_label, is_enabled, updated_at')
        .eq('integration_type', 'instagram')
        .order('updated_at', { ascending: false });
      if (result.error) throw new ApiError(apiMessage('Could not load Instagram connections.'), result.error);
      return assertMetadata(result.data ?? []);
    },

    async instagramConnectionStatus(artistId: string): Promise<InstagramConnectionStatus> {
      return call(`/v1/connections/status?artist_id=${encodeURIComponent(artistId)}`, {
        method: 'GET',
      });
    },

    async readInstagramReelInsights(artistId: string, mediaId: string): Promise<ReelInsightsSnapshot> {
      if (!isReelMediaId(mediaId)) throw new ApiError(apiMessage('Enter a numeric Reel media ID.'));
      const query = new URLSearchParams({ artist_id: artistId, media_id: mediaId });
      const result = await call(`/v1/insights/reel?${query}`, {
        method: 'GET', redirect: 'error', cache: 'no-store',
      });
      return projectReelInsights(result, mediaId);
    },

    async listManualReelObservations(artistId: string): Promise<ManualReelReading[]> {
      const query = new URLSearchParams({ artist_id: artistId });
      return projectManualReelReadings(await call(`/v1/insights/reels/manual?${query}`, {
        method: 'GET', redirect: 'error', cache: 'no-store',
      }));
    },

    async registerManualReelObservation(artistId: string, mediaId: string): Promise<{ added: boolean }> {
      if (!isReelMediaId(mediaId)) throw new ApiError(apiMessage('Enter a numeric Reel media ID.'));
      const result = await call('/v1/insights/reels/manual', {
        method: 'POST', redirect: 'error', cache: 'no-store',
        body: JSON.stringify({ artist_id: artistId, media_id: mediaId }),
      });
      if (typeof result?.added !== 'boolean') throw new ApiError(apiMessage('The Instagram connector returned invalid Reel statistics.'));
      return { added: result.added };
    },

    async readReelsLab(artistId: string): Promise<ReelLabState> {
      const result = await call(`/v1/reels/lab?${new URLSearchParams({ artist_id: artistId })}`, {
        method: 'GET', redirect: 'error', cache: 'no-store',
      });
      if (!Array.isArray(result?.batches) || typeof result.publishing?.status !== 'string'
        || !(result.readings === null || Array.isArray(result.readings))) {
        throw new ApiError(apiMessage('The Instagram connector returned an invalid Reels Lab answer.'));
      }
      return result;
    },

    /** One Reels Lab action; the connector checks the artist, the state and the values. */
    async reelsLab(artistId: string, action: string, input: Record<string, unknown> = {}): Promise<any> {
      return call('/v1/reels/lab', {
        method: 'POST', redirect: 'error', cache: 'no-store',
        body: JSON.stringify({ ...input, action, artist_id: artistId }),
      });
    },

    /** Sends the file straight to private storage; the connector then measures it. */
    async uploadReel(artistId: string, itemId: string, file: File): Promise<void> {
      const started = await this.reelsLab(artistId, 'upload', { item_id: itemId });
      if (started?.uploaded === true) return;
      const target = new URL(started?.upload_url);
      if (target.protocol !== 'https:' || !target.hostname.endsWith('.supabase.co')) {
        throw new ApiError(apiMessage('The Instagram connector returned an invalid Reels Lab answer.'));
      }
      const response = await fetcher(target.href, { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body: file });
      if (!response.ok) throw new ApiError(apiMessage('Private video storage is unavailable right now.'));
      await this.reelsLab(artistId, 'uploaded', { item_id: itemId, attempt_id: started.attempt_id });
    },

    /** Metadata only. An empty query is Meta's own trending list. */
    async searchReelAudio(artistId: string, type: 'music' | 'original_sound', query: string): Promise<ReelTrack[]> {
      const result = await call(`/v1/reels/audio?${new URLSearchParams({ artist_id: artistId, type, q: query })}`, {
        method: 'GET', redirect: 'error', cache: 'no-store',
      });
      if (!Array.isArray(result?.tracks)) throw new ApiError(apiMessage('The Instagram connector returned an invalid Reels Lab answer.'));
      return result.tracks;
    },

    /**
     * Returns the Meta authorization URL for this artist. The CRM never builds
     * that URL itself, because doing so would mean the browser choosing the
     * app id, the scopes and the redirect.
     */
    async startInstagramConnection(artistId: string, insights = false): Promise<{ authorize_url: string }> {
      const result = await call('/v1/connections/start', {
        method: 'POST',
        body: JSON.stringify({ artist_id: artistId, ...(insights === true ? { insights: true } : {}) }),
      });
      if (insights === true) {
        const scopes = result?.scopes;
        if (!Array.isArray(scopes) || scopes.length !== 3
          || !['instagram_business_basic', 'instagram_business_manage_messages', 'instagram_business_manage_insights'].every(scope => scopes.includes(scope))) {
          throw new ApiError(apiMessage('Reels insights consent is not available for this Instagram connection.'));
        }
      }
      return result;
    },

    async disconnectInstagram(artistId: string): Promise<{ connected: boolean }> {
      return call('/v1/connections/disconnect', {
        method: 'POST',
        body: JSON.stringify({ artist_id: artistId }),
      });
    },
  };
}

export type InstagramConnectionsApi = ReturnType<typeof createInstagramConnectionsApi>;
