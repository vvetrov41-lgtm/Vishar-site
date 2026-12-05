import { describe, expect, it } from 'vitest';
import { buildMonthCalendar, calendarMonthWindow, monthTimeOffReadWindow } from '../lib/calendar-month';
import type { AvailabilityBlock } from '../lib/availability-api';

function block(input: Partial<AvailabilityBlock> = {}): AvailabilityBlock {
  return {
    block_id: 'block', artist_id: 'london', block_kind: 'holiday', note: null,
    is_all_day: true, cancelled_at: null,
    start_at: '2026-09-02T23:00:00Z', end_at: '2026-09-04T23:00:00Z',
    created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-01T00:00:00Z', ...input,
  };
}
const month = new Date(2026, 8, 1);
const artistTimeZones = new Map([['london', 'Europe/London'], ['ny', 'America/New_York']]);
const occupied = (timeOff: AvailabilityBlock[]) => buildMonthCalendar({
  month, now: month, appointments: [], timeOff, artistTimeZones,
}).days.filter(day => day.entries.length).map(day => new Date(day.date).getDate());

describe('all-day month time off follows the artist’s civil dates', () => {
  it('shows the two dates written by the London availability form', () => {
    expect(occupied([block()])).toEqual([3, 4]);
  });

  it('uses each row’s own artist zone rather than the selected or browser zone', () => {
    expect(occupied([block({ artist_id: 'ny', start_at: '2026-09-07T04:00:00Z',
      end_at: '2026-09-09T04:00:00Z' })])).toEqual([7, 8]);
  });

  it('keeps date coverage for a 25-hour all-day block at the autumn transition', () => {
    const autumn = new Date(2026, 9, 1);
    const days = buildMonthCalendar({ month: autumn, now: autumn, appointments: [], artistTimeZones,
      timeOff: [block({ start_at: '2026-10-24T23:00:00Z', end_at: '2026-10-26T00:00:00Z' })] }).days;
    expect(days.filter(day => day.entries.length).map(day => new Date(day.date).getDate())).toEqual([25]);
  });

  it('includes both browser and artist midnights at the visible window edges', () => {
    const window = calendarMonthWindow(month);
    // September's grid spans 31 August through the exclusive 12 October.
    const london = monthTimeOffReadWindow(window, 'Europe/London');
    const newYork = monthTimeOffReadWindow(window, 'America/New_York');
    expect(london.start).toBe(Math.min(window.start, Date.parse('2026-08-30T23:00:00Z')));
    expect(london.end).toBe(Math.max(window.end, Date.parse('2026-10-11T23:00:00Z')));
    expect(newYork.start).toBe(Math.min(window.start, Date.parse('2026-08-31T04:00:00Z')));
    expect(newYork.end).toBe(Math.max(window.end, Date.parse('2026-10-12T04:00:00Z')));
  });

  it('leaves timed blocks in the browser’s local day and cancelled rows hidden', () => {
    const start = new Date(2026, 8, 14, 10).toISOString();
    const end = new Date(2026, 8, 14, 11).toISOString();
    expect(occupied([block({ is_all_day: false, start_at: start, end_at: end }),
      block({ cancelled_at: start })])).toEqual([14]);
  });
});
