import { useState } from 'react';
import '../pages/AppointmentsPage.css';
import { calendarSyncLabel } from '../lib/calendar-sync';
import { MoreActions, type MoreAction } from './MoreActions';
import { SessionCheckout } from './SessionCheckout';
import { VisitOutcomePanel } from './VisitOutcomeCard';
import { CancelledSlotPanel } from './CancelledSlotPanel';
import { AppointmentAttendanceBadge } from './AppointmentAttendanceBadge';
import { confirmDialog } from '../lib/confirm-dialog';
import { formatDateTime } from '../lib/format';
import { diaryDateTime, diaryInputValue, diaryInputIso } from '../lib/calendar-diary-time';
import type { Language } from '../lib/i18n';
import { Link } from '../lib/router';
import type { Client, Enquiry, Project, SessionStatus } from '../lib/types';
import type { Appointment, AppointmentClientResponse, AppointmentType } from '../lib/appointment-api';

export function AppointmentRow({
  appointment,
  client,
  enquiry,
  project,
  language,
  statusLabel,
  paymentLabel,
  mayManage,
  changing,
  onStatus,
  onReschedule,
  outcomeOpen = false,
  onOutcomeSaved,
  timeZone,
}: {
  appointment: Appointment;
  client: Client | null;
  enquiry: Enquiry | null;
  project: Project | null;
  language: Language;
  statusLabel: string;
  paymentLabel: string;
  mayManage: boolean;
  changing: boolean;
  onStatus: (status: SessionStatus) => void;
  onReschedule: (startAt: string, endAt: string) => Promise<void>;
  /** The focused appointment page opens the visit outcome directly. */
  outcomeOpen?: boolean;
  onOutcomeSaved?: () => void;
  /** The calendar supplies its diary zone; other consumers keep their existing convention. */
  timeZone?: string;
}) {
  const copy = COPY[language];
  const displayTime = timeZone ? diaryDateTime(appointment.start_at, language, timeZone) : formatDateTime(appointment.start_at, language);
  const appointmentName = `${typeLabel(appointment.appointment_type, language)} · ${displayTime}`;
  const isActive = ['draft', 'proposed', 'confirmed'].includes(appointment.status);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const inputValue = (value: string) => timeZone ? diaryInputValue(value, timeZone) : toDateTimeLocal(new Date(value));
  const [nextStartAt, setNextStartAt] = useState(() => inputValue(appointment.start_at));
  const [nextEndAt, setNextEndAt] = useState(() => inputValue(appointment.end_at));
  const nextStartIso = timeZone ? diaryInputIso(nextStartAt, timeZone, appointment.start_at) : inputToIso(nextStartAt);
  const nextEndIso = timeZone ? diaryInputIso(nextEndAt, timeZone, appointment.end_at) : inputToIso(nextEndAt);
  const rescheduleValid = Boolean(nextStartIso && nextEndIso && nextEndIso > nextStartIso);

  // One step stays in view: the one this booking is waiting for. A visit that
  // has not begun cannot be finished yet, so finishing it moves behind "more".
  const step = (status: SessionStatus, label: string): MoreAction => (
    { label, ariaLabel: `${label}: ${appointmentName}`, onSelect: () => onStatus(status) });
  // The server lets neither a cancelled nor a no-show booking back to an active
  // state, and both sit one tap away, so each asks first.
  const askThenClose = async (status: 'cancelled' | 'no_show') => {
    const which = client ? `${client.full_name} · ${appointmentName}` : appointmentName;
    const final = Date.parse(appointment.start_at) > Date.now() ? ` ${copy.closeFinal}` : '';
    const noShow = status === 'no_show';
    if (await confirmDialog({
      title: noShow ? copy.noShowTitle! : copy.cancelTitle!,
      message: `${which}.${final}`,
      confirmLabel: noShow ? copy.markNoShow! : copy.cancelBooking!,
      cancelLabel: copy.keepBooking!,
      tone: 'danger',
    })) onStatus(status);
  };
  const begun = appointment.status === 'confirmed' && Date.parse(appointment.start_at) <= Date.now();
  const complete = step('completed', copy.markCompleted);
  const steps = [
    ...(['draft', 'proposed'].includes(appointment.status) ? [{ ...step('confirmed', copy.confirm), primary: true }] : []),
    ...(begun ? [{ ...complete, primary: true }] : []),
  ];
  const rest: MoreAction[] = [
    ...(appointment.status === 'confirmed' ? [...(begun ? [] : [complete]), { ...step('no_show', copy.markNoShow), onSelect: () => { void askThenClose('no_show'); } }] : []),
    { ...step('cancelled', copy.cancel), danger: true, onSelect: () => { void askThenClose('cancelled'); } },
  ];

  return (
    <div className="row appointment-row">
      <div className="appointment-head">
        <div className="title">{displayTime}</div>
        <AppointmentAttendanceBadge appointment={appointment} language={language} lifecycleLabel={statusLabel} />
      </div>
      {client ? (
        <Link to={`/clients/${client.id}`} className="appointment-client" ariaLabel={`${copy.client}: ${client.full_name}`}>
          {client.full_name}
        </Link>
      ) : null}
      <div className="meta appointment-facts">
        <span>{typeLabel(appointment.appointment_type, language)}</span>
        <span>{durationValue(appointment.duration_hours, language)}</span>
        <span>{paymentLabel}</span>
        {appointment.status === 'confirmed' && appointment.client_response && appointment.client_response_calendar_version === appointment.calendar_version && appointment.client_response_at ? (
          <span>{copy.answered} {formatDateTime(appointment.client_response_at, language)}</span>
        ) : null}
        <span className={appointment.calendar_sync_status === 'failed' ? 'tone-warn' : undefined}>
          {copy.calendar}: {calendarSyncLabel(appointment, language)}
        </span>
      </div>
      <div className="meta appointment-links">
        {enquiry ? (
          <Link to={`/enquiries/${enquiry.id}`}>{copy.enquiry}: {enquiry.reference_number}</Link>
        ) : null}
        {project ? (
          <Link to={`/projects/${project.id}`}>{copy.project}: {project.title}</Link>
        ) : (
          <span>{copy.noProject}</span>
        )}
      </div>
      <VisitOutcomePanel appointment={appointment} initiallyOpen={outcomeOpen} onSaved={onOutcomeSaved} />
      <div className="appointment-foot">
      {mayManage && isActive ? (
        <div className="actions appointment-actions">
          {steps.map((step) => (
            <button key={step.label} type="button" className={step.primary ? 'primary' : undefined} disabled={changing} aria-label={step.ariaLabel} onClick={step.onSelect}>{step.label}</button>
          ))}
          <button type="button" disabled={changing} aria-expanded={rescheduleOpen} onClick={() => { if (!rescheduleOpen && timeZone) { setNextStartAt(inputValue(appointment.start_at)); setNextEndAt(inputValue(appointment.end_at)); } setRescheduleOpen((open) => !open); }}>{copy.reschedule}</button>
          <MoreActions label={appointmentName} title={client?.full_name ?? typeLabel(appointment.appointment_type, language)} detail={appointmentName} actions={rest} disabled={changing} />
        </div>
      ) : null}
      <SessionCheckout appointment={appointment} />
      </div>
      <CancelledSlotPanel appointment={appointment} />
      {mayManage && isActive ? (
        <>
          {rescheduleOpen ? (
            <div className="notice" style={{ marginTop: 12 }}>
              {timeZone ? <p className="meta">{language === 'ru' ? 'Часовой пояс: ' : 'Time zone: '}{timeZone}</p> : null}
              {timeZone && ((nextStartAt && !nextStartIso) || (nextEndAt && !nextEndIso)) ? <p role="alert">{language === 'ru' ? 'Это время не существует или неоднозначно. Выбери другое время.' : 'This time does not exist or is ambiguous. Choose another time.'}</p> : null}
              <div className="form-grid">
                <label><span>{copy.newStart}</span><input type="datetime-local" value={nextStartAt} onChange={(event) => setNextStartAt(event.target.value)} /></label>
                <label><span>{copy.newEnd}</span><input type="datetime-local" value={nextEndAt} onChange={(event) => setNextEndAt(event.target.value)} /></label>
              </div>
              <div className="actions">
                <button type="button" disabled={changing || !rescheduleValid} onClick={() => { if (!nextStartIso || !nextEndIso) return; void onReschedule(nextStartIso, nextEndIso).then(() => setRescheduleOpen(false)); }}>{changing ? copy.saving : copy.saveReschedule}</button>
                <button type="button" disabled={changing} onClick={() => setRescheduleOpen(false)}>{copy.goBack}</button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function typeLabel(type: AppointmentType, language: Language): string { return TYPE_LABELS[language][type]; }
export function clientResponseLabel(response: AppointmentClientResponse, language: Language): string {
  const labels: Record<Language, Record<AppointmentClientResponse, string>> = { en: { attendance_confirmed: 'Client confirmed', reschedule_requested: 'Client requested reschedule' }, ru: { attendance_confirmed: 'Клиент подтвердил', reschedule_requested: 'Клиент просит перенос' } };
  return labels[language][response];
}
function durationShortcut(minutes: number, language: Language): string { if (minutes < 60) return language === 'ru' ? `${minutes} мин` : `${minutes} min`; const hours = minutes / 60; return language === 'ru' ? `${hours} ч` : `${hours} h`; }
function durationValue(hours: number | null, language: Language): string { if (hours === null) return '-'; if (hours < 1) return durationShortcut(Math.round(hours * 60), language); return language === 'ru' ? `${hours} ч` : `${hours} h`; }
function inputToIso(value: string): string | null { if (!value) return null; const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString(); }
function toDateTimeLocal(value: Date): string { const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000); return local.toISOString().slice(0, 16); }
const TYPE_LABELS: Record<Language, Record<AppointmentType, string>> = { en: { tattoo_session: 'Tattoo session', in_person_consultation: 'In-person consultation', video_consultation: 'Video consultation', touch_up: 'Touch-up' }, ru: { tattoo_session: 'Тату-сеанс', in_person_consultation: 'Очная консультация', video_consultation: 'Видеоконсультация', touch_up: 'Коррекция' } };
const COPY: Record<Language, Record<string, string>> = { en: { project: 'Project', enquiry: 'Enquiry', client: 'Client', noProject: 'No project', reschedule: 'Reschedule', newStart: 'New start', newEnd: 'New end', saveReschedule: 'Save new time', goBack: 'Go back', saving: 'Saving…', confirm: 'Confirm', markCompleted: 'Mark completed', markNoShow: 'Mark no-show', cancel: 'Cancel', cancelTitle: 'Cancel this booking?', closeFinal: 'This booking cannot be restored afterwards, only booked again.', noShowTitle: 'Mark as no-show?', cancelBooking: 'Cancel booking', keepBooking: 'Keep booking', calendar: 'Calendar', answered: 'client replied' }, ru: { project: 'Проект', enquiry: 'Заявка', client: 'Клиент', noProject: 'Без проекта', reschedule: 'Перенести', newStart: 'Новое начало', newEnd: 'Новое окончание', saveReschedule: 'Сохранить новое время', goBack: 'Назад', saving: 'Сохраняем…', confirm: 'Подтвердить', markCompleted: 'Завершить', markNoShow: 'Не пришёл', cancel: 'Отменить', cancelTitle: 'Отменить запись?', closeFinal: 'Вернуть эту запись потом нельзя, только создать новую.', noShowTitle: 'Отметить, что клиент не пришёл?', cancelBooking: 'Отменить запись', keepBooking: 'Оставить запись', calendar: 'Календарь', answered: 'ответ клиента' } };
