// The next person through the door, above everything else on Today.
//
// The schedule used to start below the whole attention list, so on a phone
// "who is next and when" was a long scroll away. This is the same schedule
// data the page has already read; it asks for nothing new.

import { useEffect, useState, type CSSProperties } from 'react';
import { appointmentAttendanceState, appointmentDisplayStatus } from '../lib/appointment-display-status';
import type { Appointment } from '../lib/appointment-api';
import { buildDayLine } from '../lib/day-line';
import { useLanguage, type Language } from '../lib/i18n';
import { Link } from '../lib/router';
import { compactMoment } from '../lib/today-groups';
import { typeLabel } from './AppointmentRow';
import './TodayNextUp.css';

const COPY = {
  en: { region: 'Next booking', now: 'Now', next: 'Next', until: 'until', done: 'No more bookings today', line: 'The day' },
  ru: { region: 'Ближайшая запись', now: 'Сейчас', next: 'Дальше', until: 'до', done: 'На сегодня записей больше нет', line: 'День' },
} as const;

const OPEN_STATUSES = ['draft', 'proposed', 'confirmed'];

/** Open bookings that have not ended, earliest first. */
export function upcomingBookings(appointments: Appointment[], now: number): Appointment[] {
  return appointments
    .filter((row) => OPEN_STATUSES.includes(row.status) && Date.parse(row.end_at) > now)
    .sort((left, right) => Date.parse(left.start_at) - Date.parse(right.start_at));
}

/** "in 1 h 40 min", while it is close enough for the minutes to matter. */
export function timeUntil(startAt: string, now: number, language: Language): string | null {
  const minutes = Math.ceil((Date.parse(startAt) - now) / 60_000);
  if (!(minutes > 0) || minutes > 12 * 60) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [hours ? `${hours} ${language === 'ru' ? 'ч' : 'h'}` : '', rest ? `${rest} ${language === 'ru' ? 'мин' : 'min'}` : ''].filter(Boolean).join(' ');
  return language === 'ru' ? `через ${parts}` : `in ${parts}`;
}

export function TodayNextUp({ today, ahead, clientName }: {
  today: Appointment[];
  ahead: Appointment[];
  clientName: (clientId: string) => string;
}) {
  const { language, label } = useLanguage();
  const copy = COPY[language];
  // A page left open all morning must not keep calling a finished session next.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const todayOpen = upcomingBookings(today, now);
  const next = todayOpen[0] ?? upcomingBookings(ahead, now)[0];
  if (!next) return null;

  const running = Date.parse(next.start_at) <= now;
  const later = todayOpen.slice(1);
  const attendance = appointmentAttendanceState(next, now);
  const moment = (value: string) => compactMoment(value, new Date(now), language);
  const until = running ? null : timeUntil(next.start_at, now, language);
  // The line is about today; a booking on another day has no place on it.
  const onLine = today.filter((row) => !['cancelled', 'no_show'].includes(row.status));
  const line = todayOpen.length > 0
    ? buildDayLine(onLine.map((row) => ({ id: row.id, start: Date.parse(row.start_at), end: Date.parse(row.end_at) })))
    : null;

  return (
    <section className="next-up" aria-label={copy.region}>
      <Link to={`/appointments/${next.id}`} className="next-up-main">
        <span className="next-up-when">
          <span className="next-up-label">{running ? copy.now : copy.next}</span>
          <span className="next-up-time">{running ? `${copy.until} ${moment(next.end_at)}` : moment(next.start_at)}</span>
          {until ? <span className="next-up-label">{until}</span> : null}
        </span>
        <span className="next-up-client">{clientName(next.client_id)}</span>
        <span className="next-up-facts">
          {typeLabel(next.appointment_type, language)}
          {' · '}
          <span className={attendance === 'client_confirmed' ? 'tone-ok' : attendance === 'reschedule_requested' ? 'tone-warn' : undefined}>
            {appointmentDisplayStatus(next, language, label('sessionStatus', next.status), now)}
          </span>
        </span>
      </Link>
      {line ? (
        <div className="day-line" role="group" aria-label={copy.line}>
          <div className="day-line-hours" aria-hidden="true">
            {line.hours.map((hour) => (
              <span key={hour} style={{ left: `${(hour - line.from) / (line.to - line.from) * 100}%` }}>
                {moment(new Date(hour).toISOString())}
              </span>
            ))}
          </div>
          <div className="day-line-lanes" style={{ '--lanes': line.lanes } as CSSProperties}>
            {line.blocks.map((block) => {
              const row = onLine.find((item) => item.id === block.id)!;
              const place = { left: `${block.left * 100}%`, width: `${block.width * 100}%`, '--lane': block.lane } as CSSProperties;
              const past = !later.includes(row) && row !== next;
              const text = <><span className="day-line-time">{moment(row.start_at)}</span> <span className="day-line-name">{clientName(row.client_id)}</span></>;
              // The next booking is already the large link above.
              return row === next
                ? <span key={row.id} className="day-line-block is-next" style={place} aria-hidden="true">{text}</span>
                : <Link key={row.id} to={`/appointments/${row.id}`} className={past ? 'day-line-block is-past' : 'day-line-block'} style={place}>{text}</Link>;
            })}
            {now >= line.from && now <= line.to
              ? <span className="day-line-now" aria-hidden="true" style={{ left: `${(now - line.from) / (line.to - line.from) * 100}%` }} /> : null}
          </div>
        </div>
      ) : today.length > 0 && todayOpen.length === 0 ? <p className="next-up-later">{copy.done}</p> : null}
    </section>
  );
}
