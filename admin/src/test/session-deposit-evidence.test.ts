import { describe, expect, it } from 'vitest';
import { sessionDepositEvidence } from '../lib/session-deposit-evidence';
import type { Appointment } from '../lib/appointment-api';
import type { VisitOutcomeContext } from '../lib/visit-outcome-api';

const appointment = {
  id: 'session-a', artist_id: 'artist-a', client_id: 'client-a',
  project_id: 'project-a', currency: 'GBP', appointment_type: 'tattoo_session',
} as const satisfies Pick<Appointment, 'id' | 'artist_id' | 'client_id' | 'project_id' | 'currency' | 'appointment_type'>;

function context(overrides: Partial<VisitOutcomeContext> = {}): VisitOutcomeContext {
  return {
    session: {
      ...appointment, client_name: 'Sample', status: 'confirmed',
      start_at: '2026-12-10T10:00:00Z', end_at: '2026-12-10T17:00:00Z',
      scheduled_minutes: 420, enquiry_id: null, enquiry_status: null,
    },
    outcome: null, version: 0, bookings: null, aftercare_sent: null,
    can: { record: true, finance: true, follow_up: true, view_finance: true },
    finance: { currency: 'GBP', price: 980, stored_price: 980, deposit_paid: 100,
      invoiced_paid: 0, due: 880, warnings: [], session_invoice_count: 0,
      payable_invoice_id: null, hourly_rate: 140, project_currency: 'GBP' },
    needs_review: false, server_time: '2026-12-03T10:00:00Z',
    ...overrides,
  };
}

describe('session deposit evidence', () => {
  it('uses the server allocation instead of the project deposit label', () => {
    expect(sessionDepositEvidence(appointment, context())).toEqual({
      kind: 'known', amount: 100, currency: 'GBP', needsReview: false,
    });
  });
  it('preserves a known zero without saying no deposit is required', () => {
    const finance = { ...context().finance!, deposit_paid: 0 };
    expect(sessionDepositEvidence(appointment, context({ finance }))).toEqual({
      kind: 'known', amount: 0, currency: 'GBP', needsReview: false,
    });
  });
  it('keeps review warnings for an incomplete allocation', () => {
    const finance = { ...context().finance!, warnings: ['unallocated_deposit' as const], due: null };
    expect(sessionDepositEvidence(appointment, context({ finance }))).toMatchObject({ kind: 'known', needsReview: true });
  });
  it('rejects denied or missing finance', () => {
    expect(sessionDepositEvidence(appointment, null)).toEqual({ kind: 'unavailable' });
    expect(sessionDepositEvidence(appointment, context({ finance: null }))).toEqual({ kind: 'unavailable' });
    expect(sessionDepositEvidence(appointment, context({ can: { ...context().can, view_finance: false } }))).toEqual({ kind: 'unavailable' });
  });
  it('rejects an unrelated session, artist, client, project or currency', () => {
    for (const mismatch of [{ id: 'other' }, { artist_id: 'other' }, { client_id: 'other' },
      { project_id: 'other' }, { currency: 'USD' }]) {
      expect(sessionDepositEvidence(appointment, context({
        session: { ...context().session, ...mismatch },
      }))).toEqual({ kind: 'unavailable' });
    }
    expect(sessionDepositEvidence(appointment, context({ finance: { ...context().finance!, currency: 'USD' } }))).toEqual({ kind: 'unavailable' });
  });
  it('excludes consultation and invalid deposit values', () => {
    expect(sessionDepositEvidence({ ...appointment, appointment_type: 'video_consultation' }, context())).toEqual({ kind: 'unavailable' });
    for (const deposit_paid of [-1, NaN, Infinity]) {
      expect(sessionDepositEvidence(appointment, context({ finance: { ...context().finance!, deposit_paid } }))).toEqual({ kind: 'unavailable' });
    }
  });
});
