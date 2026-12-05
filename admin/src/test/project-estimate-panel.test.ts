import { describe, expect, it } from 'vitest';
import { calculateEstimateTotal, plannedWork } from '../components/ProjectEstimatePanel';
import type { Appointment } from '../lib/appointment-api';

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'appointment-1',
    artist_id: 'artist-1',
    client_id: 'client-1',
    enquiry_id: 'enquiry-1',
    project_id: 'project-1',
    appointment_type: 'tattoo_session',
    status: 'confirmed',
    start_at: '2026-10-27T11:00:00.000Z',
    end_at: '2026-10-27T18:00:00.000Z',
    duration_hours: 7,
    currency: 'GBP',
    payment_status: 'unpaid',
    calendar_provider: 'google',
    calendar_event_id: 'calendar-1',
    calendar_version: 1,
    calendar_sync_status: 'synced',
    calendar_last_synced_version: 1,
    calendar_last_synced_at: '2026-08-17T20:00:00.000Z',
    calendar_last_error_code: null,
    client_response: null,
    client_response_at: null,
    client_response_calendar_version: null,
    notes: null,
    cancelled_at: null,
    ...overrides,
  };
}

describe('project estimate planned work', () => {
  it('derives two planned tattoo sessions and ten hours from Charlie-style appointments', () => {
    expect(plannedWork([
      appointment({ id: 'appointment-7h', duration_hours: 7 }),
      appointment({ id: 'appointment-3h', duration_hours: 3 }),
    ])).toEqual({ sessions: 2, hours: 10 });
  });

  it('ignores consultations, cancelled work and no-shows', () => {
    expect(plannedWork([
      appointment({ id: 'kept', duration_hours: 5 }),
      appointment({ id: 'consultation', appointment_type: 'video_consultation', duration_hours: 0.5 }),
      appointment({ id: 'cancelled', status: 'cancelled', duration_hours: 7 }),
      appointment({ id: 'no-show', status: 'no_show', duration_hours: 3 }),
    ])).toEqual({ sessions: 1, hours: 5 });
  });
});

describe('project estimate calculation', () => {
  it.each([['7', ''], ['7', '  '], ['', '140'], ['-1', '140'], ['7', '-1'], ['7', 'invalid'], ['1e308', '1e308']])(
    'does not turn missing or invalid inputs (%s, %s) into a price',
    (hours, rate) => expect(calculateEstimateTotal(hours, rate)).toBeNull(),
  );

  it('preserves intentional zero and calculates a known estimate', () => {
    expect(calculateEstimateTotal('7', '0')).toBe(0);
    expect(calculateEstimateTotal('0', '140')).toBe(0);
    expect(calculateEstimateTotal('7', '140')).toBe(980);
    expect(calculateEstimateTotal('1.25', '123.45')).toBe(154.31);
  });
});
