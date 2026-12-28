import { useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews';
import { can } from '../lib/permissions';
import { Link } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { useLanguage } from '../lib/i18n';
import type { Client, Enquiry, Project, SessionStatus } from '../lib/types';
import type { Appointment } from '../lib/appointment-api';
import { AppointmentRow } from './AppointmentsPage';
import { ManagedScheduledCheckin } from '../components/ManagedScheduledCheckin';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';

type PageData = {
  appointments: Appointment[];
  project: Project | null;
  enquiry: Enquiry | null;
  client: Client | null;
};

export function FocusedAppointmentPage({ appointmentId }: { appointmentId: string }) {
  const api = useApi();
  const { profile, checkinHost } = useSession();
  const { language, label } = useLanguage();
  const mayManage = can(profile?.role, 'manageSessions');
  const [changing, setChanging] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // A notification may belong to another Artist than the currently selected
  // usability scope. Load the caller's full RLS-authorised appointment surface,
  // then render only the exact session encoded by the notification entity id.
  const state = useAsync<PageData>(async () => {
    // Audit M-5: read the exact session instead of the first 300 by start.
    const appointments = await api.listAppointments({ id: appointmentId });
    const found = appointments.find((item) => item.id === appointmentId);
    // Its records by id too: the list reads stop at 200, so an older client,
    // project or enquiry would go unnamed. RLS still decides what comes back.
    const [project, enquiry, client] = await Promise.all([
      found?.project_id ? api.getProject(found.project_id) : null,
      found?.enquiry_id ? api.getEnquiry(found.enquiry_id) : null,
      found ? api.getClient(found.client_id) : null,
    ]);
    // Archived and unfinished records stay unlinked, as the lists had them.
    return {
      appointments,
      project: project && !project.archived_at ? project : null,
      enquiry: enquiry && !enquiry.archived_at && enquiry.intake_state === 'complete' ? enquiry : null,
      client,
    };
  }, [api, appointmentId]);

  useAppointmentResponseRefresh(state.reload);

  if (state.loading) {
    return <LoadingState label={language === 'ru' ? 'Загрузка записи…' : 'Loading appointment…'} />;
  }
  if (state.error) return <ErrorState message={state.error} onRetry={state.reload} />;

  const data = state.data;
  const appointment = data?.appointments.find((item) => item.id === appointmentId) ?? null;

  async function changeStatus(status: SessionStatus) {
    if (!appointment) return;
    setChanging(true);
    setActionError(null);
    try {
      await api.setAppointmentStatus(appointment.id, status);
      state.reload();
    } catch (cause) {
      setActionError(cause instanceof Error
        ? cause.message
        : (language === 'ru' ? 'Не удалось изменить запись.' : 'Could not change that appointment.'));
    } finally {
      setChanging(false);
    }
  }

  async function reschedule(startAt: string, endAt: string) {
    if (!appointment) return;
    setChanging(true);
    setActionError(null);
    try {
      await api.rescheduleAppointment({ appointmentId: appointment.id, startAt, endAt });
      state.reload();
    } catch (cause) {
      setActionError(cause instanceof Error
        ? cause.message
        : (language === 'ru' ? 'Не удалось перенести запись.' : 'Could not reschedule that appointment.'));
      throw cause;
    } finally {
      setChanging(false);
    }
  }

  return (
    <div className="stack">
      {/* Opened from Today, the calendar and a notification alike. */}
      <div className="back-line">
        <Link to="/appointments"><span aria-hidden="true">←</span> {language === 'ru' ? 'Все записи' : 'All appointments'}</Link>
        <h2 className="visually-hidden">{language === 'ru' ? 'Запись' : 'Appointment'}</h2>
      </div>

      {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}

      {!data || !appointment ? (
        <EmptyState
          title={language === 'ru' ? 'Запись недоступна' : 'Appointment unavailable'}
          hint={language === 'ru'
            ? 'Она могла быть удалена или у вашего аккаунта больше нет доступа к этому мастеру.'
            : 'It may have been removed or your account may no longer have access to that Artist.'}
        />
      ) : (
        <div className="list" data-focused-appointment-id={appointment.id}>
          <AppointmentRow
            appointment={appointment}
            client={data.client}
            enquiry={data.enquiry}
            project={data.project}
            language={language}
            statusLabel={label('sessionStatus', appointment.status)}
            paymentLabel={label('paymentStatus', appointment.payment_status)}
            mayManage={mayManage}
            changing={changing}
            onStatus={(status) => { void changeStatus(status); }}
            onReschedule={reschedule}
            outcomeOpen
            onOutcomeSaved={state.reload}
          />
          {import.meta.env.VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED==='true' && checkinHost && profile?.id
            && appointment.appointment_type==='tattoo_session' ? (
            <ManagedScheduledCheckin key={JSON.stringify([profile.id,appointment.artist_id,appointment.id,appointment.start_at,appointment.end_at,appointment.status,appointment.calendar_version])}
              factory={checkinHost} scope={{actorId:profile.id,artistId:appointment.artist_id,sessionId:appointment.id}} language={language}/>
          ):null}
        </div>
      )}
    </div>
  );
}
