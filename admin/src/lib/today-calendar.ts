// Today rows for bookings Google Calendar does not show as the CRM has them.
//
// The appointment card already carries the sync badge, but only somebody
// already looking at that booking sees it. These rows are built from the
// schedule the screen has read anyway, so they appear with and without the
// server pulse. They cannot be dismissed: they leave when the booking syncs.
//
// `failed` also covers the gap before a scheduled retry, so no wording here
// says whether one is coming.

import type { Appointment } from './appointment-api';
import { calendarRemedy, remedyFor } from './calendar-sync';
import type { Language } from './i18n';
import type { TodayItem } from './today-workspace';

type Problem = 'missing' | 'outdated' | 'leftBehind';

const PROBLEM: Record<Language, Record<Problem, string>> = {
  en: {
    missing: 'Not added',
    outdated: 'Still shows the old version',
    leftBehind: 'Cancelled here, still in the calendar',
  },
  ru: {
    missing: 'Не добавлена',
    outdated: 'Показывает старые данные',
    leftBehind: 'Отменена здесь, но осталась в календаре',
  },
};

// The shared sentence for this one promises another attempt.
const UNANSWERED: Record<Language, string> = {
  en: 'Google did not answer, check the calendar',
  ru: 'Google не ответил, проверьте календарь',
};

function problemOf(appointment: Appointment): Problem | null {
  if (['draft', 'proposed', 'confirmed'].includes(appointment.status) && appointment.cancelled_at === null) {
    return appointment.calendar_event_id ? 'outdated' : 'missing';
  }
  return appointment.status === 'cancelled' && appointment.calendar_event_id ? 'leftBehind' : null;
}

export function calendarSyncItems(
  appointments: Appointment[],
  { now, language, clientName }: { now: Date; language: Language; clientName: (clientId: string) => string | null },
): TodayItem[] {
  return appointments
    .filter((appointment) => appointment.calendar_sync_status === 'failed'
      && Date.parse(appointment.end_at) > now.getTime())
    .sort((left, right) => Date.parse(left.start_at) - Date.parse(right.start_at))
    .flatMap((appointment) => {
      const problem = problemOf(appointment);
      if (!problem) return [];
      const code = appointment.calendar_last_error_code;
      const remedy = remedyFor(code) === 'unavailable' ? UNANSWERED[language] : calendarRemedy(code, language);
      return [{
        key: `calendar-sync-${appointment.id}`,
        kind: 'calendar_sync' as const,
        artistId: appointment.artist_id,
        clientId: appointment.client_id,
        href: `/appointments/${appointment.id}`,
        subject: clientName(appointment.client_id),
        at: appointment.start_at,
        detail: `${PROBLEM[language][problem]} — ${remedy}`,
        urgent: true,
        acknowledgement: null,
      }];
    });
}
