import { describe, expect, it } from 'vitest';
import type { Appointment } from '../lib/appointment-api';
import { nextEnquiryAction } from '../lib/enquiry-next-action';

const NOW = Date.parse('2026-08-30T12:00:00Z');

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'appointment', artist_id: 'artist', client_id: 'client', enquiry_id: 'enquiry',
    project_id: 'project', appointment_type: 'tattoo_session', status: 'confirmed',
    start_at: '2026-09-01T10:00:00Z', end_at: '2026-09-01T17:00:00Z',
    duration_hours: 7, currency: 'GBP', payment_status: 'unpaid',
    calendar_provider: 'google', calendar_event_id: null, calendar_version: 2,
    calendar_sync_status: 'synced', calendar_last_synced_version: 2,
    calendar_last_synced_at: null, calendar_last_error_code: null,
    client_response: null, client_response_at: null, client_response_calendar_version: null,
    notes: null, cancelled_at: null, ...overrides,
  };
}

function action(overrides: Partial<Appointment> = {}) {
  return nextEnquiryAction({
    status: 'new', intakeComplete: true, hasUpcomingAppointment: true,
    upcomingAppointment: appointment(overrides), now: NOW,
  });
}

describe('enquiry and client attendance consistency', () => {
  it('separates draft/proposed studio confirmation from waiting for the client', () => {
    expect(action({ status: 'draft' })).toBe('confirmStudioBooking');
    expect(action({ status: 'proposed' })).toBe('confirmStudioBooking');
    expect(action()).toBe('awaitAppointment');
  });

  it('does not chase a client who confirmed the current booking', () => {
    expect(action({ client_response: 'attendance_confirmed', client_response_calendar_version: 2 }))
      .toBe('awaitVisit');
  });

  it('treats a reply for an earlier calendar version as stale', () => {
    expect(action({ client_response: 'attendance_confirmed', client_response_calendar_version: 1 }))
      .toBe('awaitAppointment');
    expect(action({ client_response: 'reschedule_requested', client_response_calendar_version: 1 }))
      .toBe('awaitAppointment');
  });

  it('recommends agreeing another time for a current reschedule request', () => {
    expect(action({ client_response: 'reschedule_requested', client_response_calendar_version: 2 }))
      .toBe('rescheduleBooking');
  });

  it('does not reopen a declined or closed enquiry', () => {
    for (const status of ['declined', 'closed'] as const) {
      expect(nextEnquiryAction({ status, intakeComplete: true, hasUpcomingAppointment: true,
        upcomingAppointment: appointment(), now: NOW })).toBe('none');
    }
  });
});
