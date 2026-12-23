// The next person through the door, above everything else on Today.
//
// The schedule used to start below the whole attention list, so on a phone
// "who is next and when" was a long scroll away. This is the same schedule
// data the page has already read; it asks for nothing new.

import { useEffect, useState } from 'react';
import { appointmentAttendanceState, appointmentDisplayStatus } from '../lib/appointment-display-status';
import type { Appointment } from '../lib/appointment-api';
import { useLanguage } from '../lib/i18n';
import { Link } from '../lib/router';
import { compactMoment } from '../lib/today-groups';
import { typeLabel } from './AppointmentRow';
import './TodayNextUp.css';

const COPY = {
  en: { region: 'Next booking', now: 'Now', next: 'Next', until: 'until', later: 'Later today', done: 'No more bookings today' },
  ru: { region: 'Ближайшая запись', now: 'Сейчас', next: 'Дальше', until: 'до', later: 'Позже сегодня', done: 'На сегодня записей больше нет' },
} as const;

const OPEN_STATUSES = ['draft', 'proposed', 'confirmed'];

/** Open bookings that have not ended, earliest first. */
export function upcomingBookings(appointments: Appointment[], now: number): Appointment[] {
  return appointments
    .filter((row) => OPEN_STATUSES.includes(row.status) && Date.parse(row.end_at) > now)
    .sort((left, right) => Date.parse(left.start_at) - Date.parse(right.start_at));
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

  return (
    <section className="next-up" aria-label={copy.region}>
      <Link to={`/appointments/${next.id}`} className="next-up-main">
        <span className="next-up-when">
          <span className="next-up-label">{running ? copy.now : copy.next}</span>
          <span className="next-up-time">{running ? `${copy.until} ${moment(next.end_at)}` : moment(next.start_at)}</span>
        </span>
        <span className="next-up-who">
          <span className="next-up-client">{clientName(next.client_id)}</span>
          <span className="next-up-facts">
            {typeLabel(next.appointment_type, language)}
            {' · '}
            <span className={attendance === 'client_confirmed' ? 'tone-ok' : attendance === 'reschedule_requested' ? 'tone-warn' : undefined}>
              {appointmentDisplayStatus(next, language, label('sessionStatus', next.status), now)}
            </span>
          </span>
        </span>
      </Link>
      {later.length > 0 ? (
        <p className="next-up-later">
          <span className="next-up-label">{copy.later}</span>
          {later.map((row) => (
            <Link key={row.id} to={`/appointments/${row.id}`}>
              {moment(row.start_at)} {clientName(row.client_id)}
            </Link>
          ))}
        </p>
      ) : todayOpen.length === 0 && today.length > 0 ? (
        <p className="next-up-later">{copy.done}</p>
      ) : null}
    </section>
  );
}
