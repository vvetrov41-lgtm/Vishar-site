// Owner-only diagnostic RPC client. Server grants and live capability checks
// remain authoritative; never expose database service credentials in the UI.
import type { CrmClient } from './api';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE = /^TEST[0-9]{1,20}$/;

export interface MetaDiagnosticRun {
  eventId: string;
  token: string;
  expiresAt: string;
  datasetId: string;
}
export interface MetaDiagnosticStatus {
  eventId: string;
  datasetId: string;
  expiresAt: string;
  cancelled: boolean;
  expired: boolean;
  claimed: boolean;
  intakeState: 'complete' | 'not_recorded';
  consentGranted: boolean | null;
  referenceCount: number | null;
  deliveryState: 'not_queued' | 'pending' | 'leased' | 'succeeded' | 'failed' | 'expired';
  attempts: number;
  providerAcknowledgedAt: string | null;
  browserLeadVerified: false;
  deduplicationVerified: false;
}

function fail(): never { throw new Error('meta_diagnostic_unavailable'); }
function validId(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }
function validDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function createMetaDiagnosticApi(client: CrmClient) {
  return {
    async issueMetaDiagnostic(artistId: string, testCode: string): Promise<MetaDiagnosticRun> {
      if (!validId(artistId) || !CODE.test(testCode)) return fail();
      const { data, error } = await client.rpc('issue_meta_booking_diagnostic', {
        p_artist_id: artistId, p_test_event_code: testCode,
      });
      if (error || !validId(data?.eventId) || typeof data?.token !== 'string' || !/^[0-9a-f]{64}$/.test(data.token)
        || !validDate(data.expiresAt) || !/^[1-9][0-9]{5,24}$/.test(data.datasetId ?? '')) return fail();
      return {eventId:data.eventId,token:data.token,expiresAt:data.expiresAt,datasetId:data.datasetId};
    },
    async getMetaDiagnostic(eventId: string): Promise<MetaDiagnosticStatus> {
      if (!validId(eventId)) return fail();
      const {data,error} = await client.rpc('get_meta_booking_diagnostic',{p_event_id:eventId});
      if (error || data?.eventId !== eventId || !validDate(data.expiresAt)
        || !/^[1-9][0-9]{5,24}$/.test(data.datasetId ?? '')
        || typeof data.cancelled !== 'boolean' || typeof data.expired !== 'boolean' || typeof data.claimed !== 'boolean'
        || !['complete','not_recorded'].includes(data.intakeState)
        || !['not_queued','pending','leased','succeeded','failed','expired'].includes(data.deliveryState)
        || !Number.isInteger(data.attempts) || data.attempts < 0 || data.attempts > 3
        || (data.consentGranted !== null && typeof data.consentGranted !== 'boolean')
        || (data.referenceCount !== null && (!Number.isInteger(data.referenceCount) || data.referenceCount < 1 || data.referenceCount > 6))
        || (data.providerAcknowledgedAt !== null && !validDate(data.providerAcknowledgedAt))) return fail();
      return {
        eventId,
        datasetId:data.datasetId,expiresAt:data.expiresAt,cancelled:data.cancelled,expired:data.expired,
        claimed:data.claimed,intakeState:data.intakeState,consentGranted:data.consentGranted,referenceCount:data.referenceCount,
        deliveryState:data.deliveryState,attempts:data.attempts,providerAcknowledgedAt:data.providerAcknowledgedAt,
        browserLeadVerified:false,deduplicationVerified:false,
      };
    },
    async cancelMetaDiagnostic(eventId: string): Promise<void> {
      if (!validId(eventId)) return fail();
      const {data,error} = await client.rpc('cancel_meta_booking_diagnostic',{p_event_id:eventId});
      if (error || data !== true) return fail();
    },
  };
}
