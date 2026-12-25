// A booking that did not reach Google Calendar has to be visible on Today: the
// badge inside the appointment card is only seen by somebody already looking.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { calendarSyncItems } from '../lib/today-calendar';
import type { Appointment } from '../lib/appointment-api';
import { SESSION, renderWithSession } from './fixtures';

const NOW = new Date('2026-09-01T08:00:00Z');

const booking = (changes: Partial<Appointment>) => ({
  ...SESSION,
  status: 'confirmed',
  calendar_sync_status: 'failed',
  calendar_last_error_code: 'calendar_oauth_expired',
  ...changes,
}) as unknown as Appointment;

const rows = (appointments: Appointment[], language: 'en' | 'ru' = 'en') =>
  calendarSyncItems(appointments, { now: NOW, language, clientName: () => 'Synthetic Client' });

describe('calendar rows for Today', () => {
  it('names the appointment, says what is wrong and what to do, and opens it', () => {
    expect(rows([booking({ id: 'a1' })])).toEqual([expect.objectContaining({
      key: 'calendar-sync-a1',
      kind: 'calendar_sync',
      href: '/appointments/a1',
      subject: 'Synthetic Client',
      at: SESSION.start_at,
      detail: 'Not added — reconnect the calendar in Integrations',
      acknowledgement: null,
    })]);
  });

  it('tells an old version and a cancelled booking left behind apart', () => {
    const items = rows([
      booking({ id: 'moved', calendar_event_id: 'evt-1', calendar_last_error_code: 'calendar_token_invalid' }),
      booking({ id: 'left', status: 'cancelled', cancelled_at: '2026-08-31T12:00:00Z', calendar_event_id: 'evt-2' }),
    ]);
    expect(items.map((item) => item.detail)).toEqual([
      'Still shows the old version — reconnect the calendar in Integrations',
      'Cancelled here, still in the calendar — reconnect the calendar in Integrations',
    ]);
  });

  it('does not promise a retry that may never come', () => {
    const [item] = rows([booking({ calendar_last_error_code: 'calendar_provider_unavailable' })]);
    expect(item.detail).toBe('Not added — Google did not answer, check the calendar');
  });

  it('lists the soonest first, in Russian too', () => {
    const items = rows([
      booking({ id: 'later', start_at: '2026-10-01T10:00:00Z', end_at: '2026-10-01T12:00:00Z' }),
      booking({ id: 'sooner' }),
    ], 'ru');
    expect(items.map((item) => item.key)).toEqual(['calendar-sync-sooner', 'calendar-sync-later']);
    expect(items[0].detail).toBe('Не добавлена — переподключите календарь в разделе «Интеграции»');
  });

  it.each([
    ['synced', { calendar_sync_status: 'synced' }],
    ['queued', { calendar_sync_status: 'queued' }],
    ['retrying', { calendar_sync_status: 'retrying' }],
    ['not connected', { calendar_sync_status: 'not_connected' }],
    ['already over', { start_at: '2026-08-30T10:00:00Z', end_at: '2026-08-30T12:00:00Z' }],
    ['cancelled with nothing in the calendar', { status: 'cancelled', cancelled_at: '2026-08-31T12:00:00Z' }],
    ['a no-show', { status: 'no_show' }],
  ] as [string, Partial<Appointment>][])('stays quiet when the booking is %s', (_, changes) => {
    expect(rows([booking(changes)])).toEqual([]);
  });
});

describe('Today', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const needsYou = async () => {
    const section = (await screen.findByRole('heading', { level: 2, name: 'Needs you now' }))
      .closest('section') as HTMLElement;
    await waitFor(() => expect(within(section).queryByText('Loading today…')).not.toBeInTheDocument());
    // A client's further matters are folded under the most urgent one.
    for (const more of within(section).queryAllByRole('button', { name: /more:/ })) fireEvent.click(more);
    return section;
  };
  const failed = {
    ...SESSION,
    id: 'f5555555-5555-4555-8555-555555555555',
    status: 'confirmed',
    calendar_sync_status: 'failed',
    calendar_last_error_code: 'calendar_oauth_expired',
  };

  it.each([
    ['without the server pulse', undefined],
    ['with the server pulse on', { generated_at: NOW.toISOString(), enabled: true, items: [], artists: [] }],
  ])('shows the failed booking %s, with nothing to dismiss', async (_, todayPulse) => {
    renderWithSession(<App />, { role: 'owner', path: '/', extraSessions: [failed], todayPulse });

    const section = await needsYou();
    const row = (await within(section).findByText('Calendar not updated')).closest('a') as HTMLElement;
    expect(row).toHaveAttribute('href', `#/appointments/${failed.id}`);
    expect(within(section).getByText(/Not added — reconnect the calendar/)).toBeInTheDocument();
    expect(within(row.closest('.row') as HTMLElement).queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
  });

  it('says nothing about the calendar when every booking is fine', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/' });

    expect(within(await needsYou()).queryByText('Calendar not updated')).not.toBeInTheDocument();
  });
});
