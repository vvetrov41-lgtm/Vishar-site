import { zonedParts, zonedTimestamp } from './calendar-week';
import type { Appointment } from './appointment-api';
import type { AvailabilityBlock } from './availability-api';
export interface MonthAppointmentEntry { kind: 'appointment'; key: string; at: number; appointment: Appointment; }
export interface MonthTimeOffEntry { kind: 'time_off'; key: string; at: number; block: AvailabilityBlock; }
export type MonthCalendarEntry = MonthAppointmentEntry | MonthTimeOffEntry;
export interface MonthCalendarDay { date: number; isCurrentMonth: boolean; isToday: boolean; entries: MonthCalendarEntry[]; }
export interface MonthCalendar { start: number; end: number; days: MonthCalendarDay[]; }
function parsedTime(value: string | null | undefined): number { if (!value) return Number.NaN; const parsed = new Date(value).getTime(); return Number.isNaN(parsed) ? Number.NaN : parsed; }
export function startOfLocalDay(value: Date | number): number { const date = value instanceof Date ? value : new Date(value); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); }
export function startOfLocalMonth(value: Date | number): number { const date = value instanceof Date ? value : new Date(value); return new Date(date.getFullYear(), date.getMonth(), 1).getTime(); }
function addLocalDays(value: Date | number, days: number): number { const date = value instanceof Date ? value : new Date(value); return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime(); }
export function calendarMonthWindow(month: Date | number): { start: number; end: number } { const monthStart = new Date(startOfLocalMonth(month)); const mondayOffset = (monthStart.getDay() + 6) % 7; const start = addLocalDays(monthStart, -mondayOffset); return { start, end: addLocalDays(start, 42) }; }
type DayWindow = { start: number; end: number };
function localDateParts(instant: number) {
  const date = new Date(instant);
  return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}
// The grid's local-midnight keys represent civil dates, not booking instants.
// Project a real instant into the selected diary zone before choosing a key.
export function monthCivilDay(value: Date | number, timeZone?: string): number {
  if (!timeZone) return startOfLocalDay(value);
  const parts = zonedParts(value instanceof Date ? value.getTime() : value, timeZone);
  return new Date(parts.year, parts.month - 1, parts.day).getTime();
}
function civilDateKey(parts: { year: number; month: number; day: number }): number {
  return parts.year * 10000 + parts.month * 100 + parts.day;
}

// Read the union of browser-local, diary-zone and artist-zone boundaries so
// neither timed entries nor artist-civil all-day blocks are missed at an edge.
export function monthTimeOffReadWindow(window: DayWindow, artistTimeZone: string, diaryTimeZone = artistTimeZone): DayWindow {
  return {
    start: Math.min(window.start, zonedTimestamp(localDateParts(window.start), artistTimeZone), zonedTimestamp(localDateParts(window.start), diaryTimeZone)),
    end: Math.max(window.end, zonedTimestamp(localDateParts(window.end), artistTimeZone), zonedTimestamp(localDateParts(window.end), diaryTimeZone)),
  };
}
export function buildMonthCalendar(input: { month: Date | number; now: Date; appointments: Appointment[]; timeOff: AvailabilityBlock[]; artistTimeZones?: ReadonlyMap<string, string>; timeZone?: string; }): MonthCalendar { const monthStart = startOfLocalMonth(input.month); const monthDate = new Date(monthStart); const currentMonth = monthDate.getMonth(); const currentYear = monthDate.getFullYear(); const today = monthCivilDay(input.now, input.timeZone); const window = calendarMonthWindow(monthStart); const days: MonthCalendarDay[] = []; for (let offset = 0; offset < 42; offset += 1) { const date = addLocalDays(window.start, offset); const local = new Date(date); days.push({ date, isCurrentMonth: local.getMonth() === currentMonth && local.getFullYear() === currentYear, isToday: date === today, entries: [] }); } const byDate = new Map(days.map((day) => [day.date, day])); for (const appointment of input.appointments) { const at = parsedTime(appointment.start_at); if (Number.isNaN(at)) continue; const day = byDate.get(monthCivilDay(at, input.timeZone)); day?.entries.push({ kind: 'appointment', key: `appointment-${appointment.id}`, at, appointment }); } for (const block of input.timeOff) { if (block.cancelled_at !== null) continue; const from = parsedTime(block.start_at); const to = parsedTime(block.end_at); if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue;
    const artistZone = block.is_all_day ? input.artistTimeZones?.get(block.artist_id) : undefined;
    if (artistZone) {
      // The API stores all-day blocks as inclusive artist-local dates with an
      // exclusive midnight end. Compare civil dates, not browser-zone instants.
      const first = civilDateKey(zonedParts(from, artistZone));
      const last = civilDateKey(zonedParts(to - 1, artistZone));
      for (const day of days) {
        const date = civilDateKey(localDateParts(day.date));
        if (date < first || date > last) continue;
        day.entries.push({ kind: 'time_off', key: `time-off-${block.block_id}-${day.date}`, at: input.timeZone ? zonedTimestamp(localDateParts(day.date), input.timeZone) : day.date, block });
      }
      continue;
    }
    for (const day of days) { const nextDay = addLocalDays(day.date, 1); const dayStart = input.timeZone ? zonedTimestamp(localDateParts(day.date), input.timeZone) : day.date; const dayEnd = input.timeZone ? zonedTimestamp(localDateParts(nextDay), input.timeZone) : nextDay; if (to <= dayStart || from >= dayEnd) continue; day.entries.push({ kind: 'time_off', key: `time-off-${block.block_id}-${day.date}`, at: Math.max(from, dayStart), block }); } } for (const day of days) { day.entries.sort((left, right) => { if (left.at !== right.at) return left.at - right.at; if (left.kind !== right.kind) return left.kind === 'time_off' ? -1 : 1; return 0; }); } return { ...window, days }; }
