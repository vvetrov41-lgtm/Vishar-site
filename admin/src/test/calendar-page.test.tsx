// The schedule, as an operator reads it in the month calendar.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { SESSION, VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID, renderWithSession } from './fixtures';
import { ARTIST_SCOPE_STORAGE_KEY } from '../lib/artist-scope';

// The morning of the fixture booking, so the calendar is deterministic and the
// fixture session falls on today.
const NOW = new Date('2026-09-01T08:00:00Z');

const DAY_OFF = {
  block_id: 'b1111111-1111-4111-8111-111111111111',
  artist_id: VLADIMIR_ARTIST_ID,
  block_kind: 'holiday',
  // London midnight on 3 and 5 September as written by the availability form.
  start_at: '2026-09-02T23:00:00Z',
  end_at: '2026-09-04T23:00:00Z',
  is_all_day: true,
  note: 'Away',
  cancelled_at: null,
  created_at: '2026-08-01T09:00:00Z',
  updated_at: '2026-08-01T09:00:00Z',
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the schedule as a month calendar', () => {
  it('shows known same-window bookings on warm return, but no stale actions or free days', async () => {
    window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    const tableBarrier: Record<string, Promise<void>> = {};
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', tableBarrier });
    expect(await screen.findByRole('button', { name: /^Confirm:/ })).toBeEnabled();
    fireEvent.click(screen.getAllByRole('link', { name: 'Today' })[0]);
    await waitFor(() => expect(screen.queryByRole('grid', { name: 'September 2026' })).not.toBeInTheDocument());
    let finish!: () => void;
    tableBarrier.sessions = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.click(screen.getAllByRole('link', { name: 'Calendar' })[0]);
      const grid = await screen.findByRole('grid', { name: 'September 2026' });
      expect(screen.getByRole('link', { name: /Client: Fixture Client/ })).toBeInTheDocument();
      expect(screen.getByText(/Previously shown appointments are not confirmation of availability/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Confirm:/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'New booking' })).toBeDisabled();
      fireEvent.click(within(grid).getByRole('gridcell', { name: 'Wed 2 Sept' }));
      expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
    } finally {
      delete tableBarrier.sessions;
      await act(async () => finish());
    }
    expect(await screen.findByText('Nothing booked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New booking' })).toBeEnabled();
  });

  it('starts bounded availability while appointments are pending without publishing an incomplete calendar', async () => {
    window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    let finish!: () => void;
    const tableBarrier = { sessions: new Promise<void>(resolve => { finish = resolve; }) };
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', tableBarrier, rpcCalls });
    try {
      await waitFor(() => expect(rpcCalls.some(call => call.name === 'list_artist_availability_blocks')).toBe(true));
      expect(screen.getByText('Loading appointments…')).toBeInTheDocument();
      expect(screen.queryByRole('grid', { name: 'September 2026' })).not.toBeInTheDocument();
      expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
    } finally {
      await act(async () => finish());
    }
    expect(await screen.findByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
  });

  it('hides previous artist appointments and actions while switching artist scope', async () => {
    window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    const tableBarrier: Record<string, Promise<void>> = {};
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path: '/appointments', tableBarrier, queryCalls,
      accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
    });
    const selector = await screen.findByLabelText('Artist');
    await screen.findByRole('option', { name: 'Kristina Vishar' });
    expect(await screen.findByRole('button', { name: /^Confirm:/ })).toBeEnabled();
    let finish!: () => void;
    tableBarrier.sessions = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.change(selector, { target: { value: KRISTINA_ARTIST_ID } });
      expect(screen.queryByRole('button', { name: /^Confirm:/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Client: Fixture Client/ })).not.toBeInTheDocument();
      await waitFor(() => expect(queryCalls).toContainEqual({
        table: 'sessions', method: 'eq', args: ['artist_id', KRISTINA_ARTIST_ID],
      }));
    } finally {
      delete tableBarrier.sessions;
      await act(async () => finish());
      window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    }
    expect(await screen.findByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Confirm:/ })).not.toBeInTheDocument();
  });

  it('renders a conventional six-week month grid and marks today', async () => {
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments' });

    // Controls and grid share one "Calendar" card; there is no separate
    // "Month" heading repeating the pressed view button.
    const monthSection = (await screen.findByRole('heading', { level: 2, name: 'Calendar' }))
      .closest('section') as HTMLElement;
    expect(screen.queryByRole('heading', { level: 2, name: 'Month' })).not.toBeInTheDocument();
    const grid = within(monthSection).getByRole('grid', { name: 'September 2026' });

    expect(within(grid).getAllByRole('columnheader')).toHaveLength(7);
    expect(within(grid).getAllByRole('gridcell')).toHaveLength(42);
    expect(within(grid).getByRole('gridcell', { name: 'Tue 1 Sept' })).toHaveClass('today');
    expect(within(monthSection).getByRole('button', { name: 'Today' })).toBeInTheDocument();
  });

  it("selects today's booking by default and keeps its operator controls", async () => {
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments' });

    expect(await screen.findByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Client: Fixture Client/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Confirm:/ })).toBeInTheDocument();
    expect(SESSION.start_at).toBe('2026-09-01T10:00:00Z');
    const day = screen.getByRole('heading', { level: 2, name: /1 Sept/ }).closest('section') as HTMLElement;
    expect(within(day).getByText(/1 Sept 2026, 11:00/)).toBeInTheDocument();
    fireEvent.click(within(day).getByRole('button', { name: 'Reschedule' }));
    expect(within(day).getByLabelText('New start')).toHaveValue('2026-09-01T11:00');
    expect(within(day).getByText('Time zone: Europe/London')).toBeInTheDocument();
  });

  it('keeps known bookings visible and marks unavailable time off with a retry', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, {
      role: 'booking_manager', path: '/appointments',
      failRpc: 'list_artist_availability_blocks', rpcCalls,
    });
    expect(await screen.findByText('Some time off could not be loaded. Empty dates do not confirm availability.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Client: Fixture Client/ })).toBeInTheDocument();
    const before = rpcCalls.filter(call => call.name === 'list_artist_availability_blocks').length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry calendar availability' }));
    await waitFor(() => expect(rpcCalls.filter(call => call.name === 'list_artist_availability_blocks').length).toBeGreaterThan(before));
  });

  it('does not warn when the availability read succeeds with no time off', async () => {
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', availabilityBlocks: [] });
    expect(await screen.findByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry calendar availability' })).not.toBeInTheDocument();
  });

  it('shows multi-day time off in the month and its detail when selected', async () => {
    renderWithSession(<App />, {
      role: 'booking_manager',
      path: '/appointments',
      availabilityBlocks: [DAY_OFF],
    });

    const grid = await screen.findByRole('grid', { name: 'September 2026' });
    expect(within(grid).getAllByText('Holiday')).toHaveLength(2);

    fireEvent.click(within(grid).getByRole('gridcell', { name: 'Thu 3 Sept' }));

    const detail = screen.getByRole('heading', { level: 2, name: /3 Sept/ }).closest('section') as HTMLElement;
    expect(within(detail).getByText('Holiday')).toBeInTheDocument();
    expect(within(detail).getByText(/All day/)).toBeInTheDocument();
    expect(within(detail).getByText(/Away/)).toBeInTheDocument();
  });

  it('does not display an empty new month using a previous month snapshot', async () => {
    const tableBarrier: Record<string, Promise<void>> = {};
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', tableBarrier });
    const september = await screen.findByRole('grid', { name: 'September 2026' });
    let finish!: () => void;
    tableBarrier.sessions = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.click(within(september.closest('section') as HTMLElement).getByRole('button', { name: 'Next month' }));
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByRole('grid', { name: 'October 2026' })).not.toBeInTheDocument();
      expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
      expect(screen.getByText('Loading appointments…')).toBeInTheDocument();
    } finally {
      delete tableBarrier.sessions;
      await act(async () => finish());
    }
    expect(await screen.findByRole('grid', { name: 'October 2026' })).toBeInTheDocument();
  });

  it('does not show an apparently empty new week while its bounded read is pending', async () => {
    const tableBarrier: Record<string, Promise<void>> = {};
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const { container } = renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', tableBarrier, queryCalls });
    await screen.findByRole('grid', { name: 'September 2026' });
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    await screen.findByRole('button', { name: /^Move: Tattoo session/ });
    const priorReads = queryCalls.filter(call => call.table === 'sessions').length;
    let finish!: () => void;
    tableBarrier.sessions = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.click(screen.getByRole('button', { name: /^Next$/ }));
      await waitFor(() => expect(queryCalls.filter(call => call.table === 'sessions').length).toBeGreaterThan(priorReads));
      expect(container.querySelector('.week-grid')).not.toBeInTheDocument();
      expect(screen.getByText('Loading appointments…')).toBeInTheDocument();
    } finally {
      delete tableBarrier.sessions;
      await act(async () => finish());
    }
    await waitFor(() => expect(container.querySelector('.week-grid')).toBeInTheDocument());
  });

  it('shows retry after a rejected new month read and recovers that month', async () => {
    const tableBarrier: Record<string, Promise<void>> = {};
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments', tableBarrier });
    const september = await screen.findByRole('grid', { name: 'September 2026' });
    let rejectRead!: (reason: Error) => void;
    tableBarrier.sessions = new Promise<void>((_resolve, reject) => { rejectRead = reject; });
    try {
      fireEvent.click(within(september.closest('section') as HTMLElement).getByRole('button', { name: 'Next month' }));
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText('Loading appointments…')).toBeInTheDocument();
      await act(async () => { rejectRead(new Error('Calendar range unavailable')); });
      expect(await screen.findByRole('alert')).toHaveTextContent('Calendar range unavailable');
      expect(screen.queryByRole('grid', { name: 'October 2026' })).not.toBeInTheDocument();
      expect(screen.queryByText('Nothing booked')).not.toBeInTheDocument();
    } finally {
      delete tableBarrier.sessions;
    }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('grid', { name: 'October 2026' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps later dates reachable with month navigation and Today', async () => {
    renderWithSession(<App />, { role: 'booking_manager', path: '/appointments' });

    const september = (await screen.findByRole('grid', { name: 'September 2026' }))
      .closest('section') as HTMLElement;
    fireEvent.click(within(september).getByRole('button', { name: 'Next month' }));

    expect(await screen.findByRole('grid', { name: 'October 2026' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByRole('grid', { name: 'September 2026' })).toBeInTheDocument();
  });
});
