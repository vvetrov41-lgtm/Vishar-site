import { describe, expect, it } from 'vitest';
import { buildMonthCalendar, calendarMonthWindow } from '../lib/calendar-month';
import type { Appointment } from '../lib/appointment-api';
import type { AvailabilityBlock } from '../lib/availability-api';
const appointment = { id:'appointment-1', artist_id:'artist-1', client_id:'client-1', project_id:'project-1', enquiry_id:null, appointment_type:'tattoo_session', status:'confirmed', start_at:'2026-09-01T10:00:00Z', end_at:'2026-09-01T16:00:00Z', duration_hours:6, currency:'GBP', payment_status:'unpaid', calendar_provider:'none', calendar_event_id:null, calendar_version:0, calendar_sync_status:'not_connected', calendar_last_synced_version:null, calendar_last_synced_at:null, calendar_last_error_code:null, client_response:null, client_response_at:null, client_response_calendar_version:null, notes:null, cancelled_at:null } satisfies Appointment;
// The month grid buckets time off by local day, including during summer time.
const timeOff = { block_id:'block-1', artist_id:'artist-1', block_kind:'holiday', start_at:new Date(2026,7,11).toISOString(), end_at:new Date(2026,7,14).toISOString(), is_all_day:true, note:null, cancelled_at:null, created_at:'2026-08-01T00:00:00Z', updated_at:'2026-08-01T00:00:00Z' } satisfies AvailabilityBlock;
describe('month calendar', () => { it('builds a Monday-first six-week grid and keeps adjacent-month appointments visible', () => { const month = buildMonthCalendar({ month:new Date(2026,7,1), now:new Date(2026,7,31,12), appointments:[appointment], timeOff:[] }); expect(month.days).toHaveLength(42); expect(new Date(month.days[0].date).getDay()).toBe(1); const septemberFirst = month.days.find((day) => { const date = new Date(day.date); return date.getFullYear()===2026 && date.getMonth()===8 && date.getDate()===1; }); expect(septemberFirst?.isCurrentMonth).toBe(false); expect(septemberFirst?.entries[0]?.kind).toBe('appointment'); }); it('marks every day covered by time off', () => { const month = buildMonthCalendar({ month:new Date(2026,7,1), now:new Date(2026,7,1,12), appointments:[], timeOff:[timeOff] }); const covered=month.days.filter((day)=>day.entries.some((entry)=>entry.kind==='time_off')); expect(covered.map((day) => new Date(day.date).getDate())).toEqual([11, 12, 13]); }); it('returns a six-week availability window', () => { const window=calendarMonthWindow(new Date(2026,7,1)); const start=new Date(window.start); const end=new Date(window.end); expect(start.getDay()).toBe(1); expect(end.getFullYear()).toBe(2026); expect(end.getMonth()).toBe(8); expect(end.getDate()).toBe(7); }); });


// T060: the diary uses its selected scope zone, not the operator's browser
// zone. Compare two named zones to make this regression host-TZ independent.
describe('month diary civil dates', () => {
  const lateUtcAppointment = {
    ...appointment,
    start_at: '2026-08-31T23:30:00Z',
    end_at: '2026-09-01T00:30:00Z',
  };
  const base = {
    month: new Date(2026, 8, 1),
    now: new Date('2026-08-31T23:30:00Z'),
    appointments: [lateUtcAppointment],
    timeOff: [],
  };
  function facts(timeZone: string) {
    const month = buildMonthCalendar(Object.assign({}, base, { timeZone }));
    const booked = month.days.find(day => day.entries.some(entry => entry.kind === 'appointment'));
    const today = month.days.find(day => day.isToday);
    const civil = (value: number | undefined) => {
      const date = new Date(value ?? NaN);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()];
    };
    return { booked: civil(booked?.date), today: civil(today?.date) };
  }
  it('places the same instant on the appropriate London or New York civil date', () => {
    expect(facts('Europe/London')).toEqual({ booked: [2026, 9, 1], today: [2026, 9, 1] });
    expect(facts('America/New_York')).toEqual({ booked: [2026, 8, 31], today: [2026, 8, 31] });
  });
});


describe('month diary time-off boundaries', () => {
  it('places a timed block crossing London midnight on both civil dates', () => {
    const block = { ...timeOff, is_all_day: false, start_at: '2026-08-31T22:30:00Z', end_at: '2026-08-31T23:30:00Z' };
    const month = buildMonthCalendar({ month: new Date(2026, 8, 1), now: new Date('2026-09-01T10:00:00Z'), appointments: [], timeOff: [block], timeZone: 'Europe/London' });
    expect(month.days.filter(day => day.entries.some(entry => entry.kind === 'time_off')).map(day => new Date(day.date).getDate())).toEqual([31, 1]);
  });
});
