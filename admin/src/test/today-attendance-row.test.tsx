import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { SESSION, renderWithSession } from './fixtures';

describe('Today schedule attendance', () => {
  it('uses current client confirmation, not studio booking status, in today and ahead', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
    try {
      const cases = [
        { id: '11111111-2222-4111-8111-111111111111', client_response: null, client_response_calendar_version: null, expected: 'Awaiting client confirmation', ok: false },
        { id: '22222222-2222-4222-8222-222222222222', client_response: 'attendance_confirmed', client_response_calendar_version: 2, expected: 'Client confirmed', ok: true },
        { id: '33333333-2222-4333-8333-333333333333', client_response: 'attendance_confirmed', client_response_calendar_version: 1, expected: 'Awaiting client confirmation', ok: false },
        { id: '44444444-2222-4444-8444-444444444444', client_response: 'reschedule_requested', client_response_calendar_version: 2, start_at: '2026-09-02T10:00:00Z', end_at: '2026-09-02T16:00:00Z', expected: 'Client requested reschedule', ok: false },
      ];
      renderWithSession(<App />, {
        role: 'owner', path: '/',
        extraSessions: cases.map(({ expected, ok, ...fields }) => ({
          ...SESSION, status: 'confirmed', calendar_version: 2, ...fields,
        })),
      });
      await screen.findByRole('heading', { level: 2, name: 'Today' });
      for (const item of cases) {
        const links = await screen.findAllByRole('link', { name: /Fixture Client/ });
        const row = links.find(link => link.getAttribute('href') === `#/appointments/${item.id}` && link.classList.contains('crm-record-row'));
        expect(row).toBeDefined();
        const badge = within(row!).getByText(item.expected, { exact: true });
        expect(badge.classList.contains('ok')).toBe(item.ok);
        expect(within(row!).getByLabelText('Artist: Vladimir Vishar')).toBeInTheDocument();
        if (item.client_response === 'reschedule_requested') expect(badge).toHaveClass('warn');
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
