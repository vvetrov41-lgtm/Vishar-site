import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppointmentAttendanceBadge } from '../components/AppointmentAttendanceBadge';
import type { Appointment } from '../lib/appointment-api';
import { SESSION } from './fixtures';

describe('shared appointment attendance badge', () => {
  it('keeps lifecycle separate from current client attendance and consultation outcome', () => {
    vi.useFakeTimers({ now: new Date('2026-09-01T08:00:00Z') });
    try {
      const base = { ...SESSION, status: 'confirmed', calendar_version: 2 } as Appointment;
      const cases: Array<{ fields: Partial<Appointment>; label: string; tone: string }> = [
        { fields: { client_response: null, client_response_calendar_version: null }, label: 'Awaiting client confirmation', tone: 'badge' },
        { fields: { client_response: 'attendance_confirmed', client_response_calendar_version: 1 }, label: 'Awaiting client confirmation', tone: 'badge' },
        { fields: { client_response: 'attendance_confirmed', client_response_calendar_version: 2 }, label: 'Client confirmed', tone: 'badge ok' },
        { fields: { client_response: 'reschedule_requested', client_response_calendar_version: 2 }, label: 'Client requested reschedule', tone: 'badge warn' },
        { fields: { appointment_type: 'video_consultation', end_at: '2026-09-01T07:00:00Z', client_response: 'attendance_confirmed', client_response_calendar_version: 2 }, label: 'Ended, outcome not confirmed', tone: 'badge warn' },
        { fields: { status: 'proposed' }, label: 'Proposed', tone: 'badge' },
      ];
      const { rerender } = render(<AppointmentAttendanceBadge appointment={base} language="en" lifecycleLabel="Proposed" />);
      for (const item of cases) {
        rerender(<AppointmentAttendanceBadge appointment={{ ...base, ...item.fields }} language="en" lifecycleLabel="Proposed" />);
        expect(screen.getByText(item.label).className).toBe(item.tone);
      }
      rerender(<AppointmentAttendanceBadge appointment={{ ...base, client_response: 'attendance_confirmed', client_response_calendar_version: 2 }} language="ru" lifecycleLabel="Подтверждена" />);
      expect(screen.getByText('Клиент подтвердил')).toHaveClass('badge', 'ok');
    } finally {
      vi.useRealTimers();
    }
  });
});
