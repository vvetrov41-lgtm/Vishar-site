import { appointmentAttendanceState, appointmentDisplayStatus } from '../lib/appointment-display-status';
import type { Appointment } from '../lib/appointment-api';
import type { Language } from '../lib/i18n';

/** Lifecycle is not attendance; show only a current reply as confirmation. */
export function AppointmentAttendanceBadge({ appointment, language, lifecycleLabel }: {
  appointment: Appointment;
  language: Language;
  lifecycleLabel: string;
}) {
  const state = appointmentAttendanceState(appointment);
  const tone = state === 'client_confirmed' ? 'badge ok'
    : state === 'reschedule_requested' || state === 'outcome_pending' ? 'badge warn' : 'badge';
  return <span className={tone}>{appointmentDisplayStatus(appointment, language, lifecycleLabel)}</span>;
}
