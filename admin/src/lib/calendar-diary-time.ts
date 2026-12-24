import { DEFAULT_TIMEZONE, zoneOffsetMs, zonedParts } from './calendar-week';
import type { Language } from './i18n';

export function diaryDateTime(value: string, language: Language, timeZone: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone,
  };
  const locale = language === 'ru' ? 'ru-RU' : 'en-GB';
  try { return new Intl.DateTimeFormat(locale, options).format(date); }
  catch { return new Intl.DateTimeFormat(locale, { ...options, timeZone: DEFAULT_TIMEZONE }).format(date); }
}

const pad = (value: number) => String(value).padStart(2, '0');
export function diaryInputValue(value: string, timeZone: string): string {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return '';
  const p = zonedParts(instant, timeZone);
  return String(p.year).padStart(4, '0') + '-' + pad(p.month) + '-' + pad(p.day)
    + 'T' + pad(p.hour) + ':' + pad(p.minute);
}

// Preserve an unchanged stored instant. For a new wall-clock time, accept only
// an exact, unique instant: never silently shift a nonexistent spring time or
// choose one of two autumn times. The user can choose a different time.
export function diaryInputIso(value: string, timeZone: string, original: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  if (diaryInputValue(original, timeZone) === value) return new Date(original).toISOString();
  const wall = Date.parse(value + ':00Z');
  if (!Number.isFinite(wall)) return null;
  const offsets = new Set([-86400000, 0, 86400000].map(delta => zoneOffsetMs(wall + delta, timeZone)));
  const candidates = [...offsets].map(offset => wall - offset).filter(instant =>
    diaryInputValue(new Date(instant).toISOString(), timeZone) === value);
  return candidates.length === 1 ? new Date(candidates[0]).toISOString() : null;
}

/** The hour alone, for a list that already stands under its date. */
export function diaryTime(value: string, language: Language, timeZone: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat(language === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit', timeZone }).format(date);
}
