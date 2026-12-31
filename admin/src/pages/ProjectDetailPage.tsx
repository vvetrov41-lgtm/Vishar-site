import { isBlockingDetailLoad } from '../lib/detail-loading';
import { useEffect, useState } from 'react';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';
import { useApi, useSession } from '../lib/session';
import { useAsync } from '../components/AsyncData';
import { ActivityFeed } from '../components/ActivityFeed';
import { InternalNotesList } from '../components/InternalNotes';
import { AppointmentAttendanceBadge } from '../components/AppointmentAttendanceBadge';
import { DetailHeader } from '../components/DetailContext';
import { BookingDisclosure } from '../components/BookingDisclosure';
import { BookingPanel } from '../components/BookingPanel';
import { ProjectAppointmentEditor } from '../components/ProjectAppointmentEditor';
import { BookingCardStatusLine } from '../components/BookingCardStatusLine';
import { SessionPricesPanel } from '../components/SessionPricesPanel';
import { SessionCheckout } from '../components/SessionCheckout';
import { ProjectDepositPanel } from '../components/ProjectDepositPanel';
import { GroupedDepositReceiptPanel } from '../components/GroupedDepositReceiptPanel';
import { TransferProofsSection } from '../components/TransferProofsSection';
import { ProjectInvoicesPanel } from '../components/ProjectInvoicesPanel';
import { ProjectDepositRequirementControl } from '../components/ProjectDepositRequirementControl';
import { ProjectEstimatePanel } from '../components/ProjectEstimatePanel';
import { ProjectSourceEnquiry } from '../components/ProjectSourceEnquiry';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { calendarSyncLabel } from '../lib/calendar-sync';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import { confirmCloseBooking } from '../lib/confirm-close-booking';
import { MoreActions } from '../components/MoreActions';
import { Link } from '../lib/router';
import { can, canAccess } from '../lib/permissions';
import { formatDateTime, formatMoney } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { typeLabel } from './AppointmentsPage';
import type { Appointment } from '../lib/appointment-api';
import type { SessionStatus } from '../lib/types';
import type {
  InternalNote, Project, ProjectFinance, ProjectStatus, SessionFinance,
} from '../lib/types';

interface ProjectData {
  project: Project | null;
  clientName: string | null;
  finance: ProjectFinance | null;
  appointments: Appointment[];
  outcomeMinutes: Map<string, number>;
  outcomesUnread: boolean;
  sessionFinance: SessionFinance[];
  notes: InternalNote[];
}

const PROJECT_STATUSES: ProjectStatus[] = ['draft', 'active', 'on_hold', 'completed', 'cancelled'];

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const api = useApi();
  const { profile, memberships } = useSession();
  const { t, label, language } = useLanguage();
  const role = profile?.role;
  const copy = COPY[language];
  const [busy, setBusy] = useState(false);
  const [financeRefreshKey, incrementFinanceRefresh] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const [projectStatus, setProjectStatus] = useState<ProjectStatus>('draft');
  const [editingDescription, setEditingDescription] = useState(false);
  const [draftDescription, setDraftDescription] = useState('');

  const { data, loading, error, reload } = useAsync<ProjectData>(async () => {
    const project = await api.getProject(projectId);
    if (!project) {
      return {
        project: null,
        clientName: null,
        finance: null,
        appointments: [],
        outcomeMinutes: new Map(),
        outcomesUnread: false,
        sessionFinance: [],
        notes: [],
      };
    }

    const scopedMemberships = memberships.filter((membership) => membership.artist_id === project.artist_id);
    const mayViewFinance = canAccess(role, 'viewFinance', scopedMemberships);
    const [finance, appointments, sessionFinance, notes, outcomes] = await Promise.all([
      mayViewFinance ? api.getProjectFinance(projectId) : Promise.resolve(null),
      api.listAppointments({ projectId }),
      mayViewFinance ? api.listSessionFinance(projectId) : Promise.resolve([]),
      can(role, 'viewNotes') ? api.listNotes({ projectId }) : Promise.resolve([]),
      api.listClientVisitOutcomes(project.client_id).catch(() => null),
    ]);

    const [clientRow] = await api.listClientsByIds([project.client_id]);

    return {
      project,
      clientName: clientRow?.full_name ?? null,
      finance,
      appointments,
      outcomesUnread: outcomes === null,
      outcomeMinutes: new Map((outcomes ?? []).filter((row) => row.state === 'confirmed' && row.outcome === 'attended'
        && row.worked_minutes != null).map((row) => [row.session_id, row.worked_minutes!])),
      sessionFinance,
      notes,
    };
  }, [api, projectId, role, memberships]);
  function reloadAfterFinancialChange() {
    reload();
    incrementFinanceRefresh((value) => value + 1);
  }
  useAppointmentResponseRefresh(reloadAfterFinancialChange, !editingDescription && !busy);

  useEffect(() => {
    if (data?.project) setProjectStatus(data.project.status);
  }, [data?.project?.status]);

  useEffect(() => {
    setDraftDescription(data?.project?.description ?? '');
    setEditingDescription(false);
  }, [projectId, data?.project?.description]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('project.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (isBlockingDetailLoad(loading, data?.project?.id, projectId)) return <LoadingState label={t('project.loading')} />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data?.project) return <EmptyState title={t('project.notFound')} />;

  const { project, clientName, finance, appointments, sessionFinance, notes } = data;
  const scopedMemberships = memberships.filter((membership) => membership.artist_id === project.artist_id);
  const mayViewFinance = canAccess(role, 'viewFinance', scopedMemberships);
  const isArchived = Boolean(project.archived_at);
  const mayManageFinance = !isArchived && canAccess(role, 'manageFinance', scopedMemberships);
  const mayManageAppointments = !isArchived && (role === 'owner' || (
    role === 'booking_manager'
    && scopedMemberships.some((membership) => membership.is_active && membership.can_manage_sessions)
  ));
  const mayManageProject = !isArchived && (role === 'owner' || (
    role === 'booking_manager'
    && scopedMemberships.some((membership) => membership.is_active && membership.access_level !== 'read_only')
  ));
  const mayEditEstimate = role === 'owner' && !isArchived;
  const unfinishedAppointments = appointments.some((appointment) =>
    appointment.cancelled_at === null
    && ['draft', 'proposed', 'confirmed'].includes(appointment.status)
  );
  const canArchive = ['completed', 'cancelled'].includes(project.status) && !unfinishedAppointments;
  const priceFor = (appointmentId: string) =>
    sessionFinance.find((entry) => entry.session_id === appointmentId)?.price ?? null;
  const hasConfirmedWork = appointments.some((appointment) => ['confirmed', 'completed'].includes(appointment.status));
  const lifecycleMismatch = project.status === 'draft' && (project.deposit_status === 'paid' || hasConfirmedWork);
  const now = Date.now();
  const nextAppointment = [...appointments]
    .filter((appointment) => ['draft', 'proposed', 'confirmed'].includes(appointment.status))
    .filter((appointment) => {
      const endAt = new Date(appointment.end_at).getTime();
      if (Number.isFinite(endAt)) return endAt > now;
      const startAt = new Date(appointment.start_at).getTime();
      return Number.isFinite(startAt) && startAt >= now;
    })
    .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime())[0] ?? null;

  async function saveDescription() {
    if (busy || isArchived) return;
    setBusy(true);
    setActionError(null);
    try {
      await api.updateProjectDescription(project.id, draftDescription, project.description);
      setEditingDescription(false);
      reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('project.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function changeArchiveState(archived: boolean) {
    if (busy) return;
    const confirmed = await confirmDialog({
      title: archived
        ? (language === 'ru' ? 'Архивировать проект?' : 'Archive this project?')
        : (language === 'ru' ? 'Восстановить проект?' : 'Restore this project?'),
      message: archived
        ? (language === 'ru'
          ? 'Проект исчезнет из активного списка, но записи, платежи и история сохранятся.'
          : 'The project will leave active lists. Bookings, payments and history will remain.')
        : (language === 'ru'
          ? 'Проект снова появится в активном списке без изменения его статуса.'
          : 'The project will reappear in active lists without changing its status.'),
      confirmLabel: archived
        ? (language === 'ru' ? 'Архивировать' : 'Archive project')
        : (language === 'ru' ? 'Восстановить' : 'Restore project'),
      cancelLabel: cancelLabelFor(language),
    });
    if (confirmed) await run(() => api.setProjectArchiveState(project.id, archived));
  }

  async function changeProjectStatus(nextStatus: ProjectStatus) {
    if (nextStatus === project.status) return;
    if (nextStatus === 'cancelled') {
      const approved = await confirmDialog({
        title: copy.cancelProjectTitle,
        message: copy.cancelProjectConfirm,
        confirmLabel: copy.cancelProjectAction,
        cancelLabel: cancelLabelFor(language),
      });
      if (!approved) {
        setProjectStatus(project.status);
        return;
      }
    }

    setProjectStatus(nextStatus);
    setBusy(true);
    setActionError(null);
    try {
      await api.setProjectStatus(project.id, nextStatus);
      reload();
    } catch (cause) {
      setProjectStatus(project.status);
      setActionError(cause instanceof Error ? cause.message : t('project.actionFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DetailHeader to="/projects" sectionLabel={t('nav.projects')} artistId={project.artist_id} />

      <div className="card record-hero">
        <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0 }}>
            <h2 className="record-headline">{clientName ?? project.title}</h2>
            {clientName ? (
              <p style={{ color: 'var(--muted)', fontSize: '0.9rem', margin: '0 0 8px' }}>{project.title}</p>
            ) : null}
          </div>
          <span className={project.status === 'active' && !isArchived ? 'badge ok' : 'badge'}>
            {projectStatusLabel(project.status, language)}
            {isArchived ? ` · ${language === 'ru' ? 'в архиве' : 'archived'}` : ''}
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <span className={project.deposit_status === 'paid' ? 'badge ok' : 'badge'}>
            {copy.deposit}: {depositStatusLabel(project.deposit_status, language, finance?.deposit_amount ?? null)}
            {mayViewFinance && finance?.deposit_amount !== null && finance?.deposit_amount !== undefined
              ? ` · ${formatMoney(finance.deposit_amount, project.currency, language)}`
              : ''}
          </span>
          {nextAppointment ? (
            <>
              <span className="badge">
                {copy.next}: {formatDateTime(nextAppointment.start_at, language)} · {durationValue(nextAppointment.duration_hours, language)}
              </span>
              <AppointmentAttendanceBadge appointment={nextAppointment} language={language} lifecycleLabel={label('sessionStatus', nextAppointment.status)} />
            </>
          ) : null}
        </div>

        {project.description ? (
          <p style={{ whiteSpace: 'pre-wrap', color: 'var(--muted)', marginBlock: 10 }}>{project.description}</p>
        ) : null}
        {mayManageProject ? (
          <div style={{ marginTop: 10 }}>
            {!editingDescription ? (
              <button type="button" onClick={() => setEditingDescription(true)}>
                {language === 'ru' ? 'Редактировать описание' : 'Edit description'}
              </button>
            ) : (
              <div>
                <label htmlFor="project-description">
                  {language === 'ru' ? 'Описание проекта' : 'Project description'}
                </label>
                <textarea
                  id="project-description"
                  value={draftDescription}
                  onChange={(event) => setDraftDescription(event.target.value)}
                  maxLength={4000}
                  rows={4}
                  disabled={busy}
                />
                <div className="actions">
                  <button type="button" className="primary" disabled={busy} onClick={() => { void saveDescription(); }}>
                    {language === 'ru' ? 'Сохранить' : 'Save'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => { setDraftDescription(project.description ?? ''); setEditingDescription(false); }}>
                    {language === 'ru' ? 'Отмена' : 'Cancel'}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : null}
        <div className="actions" style={{ marginTop: 10 }}>
          <Link to={`/clients/${project.client_id}`} className="badge">{t('project.openClient')}</Link>
          {project.enquiry_id ? <Link to={`/enquiries/${project.enquiry_id}`} className="badge">{t('project.openEnquiry')}</Link> : null}
        </div>

        {mayManageProject ? (
          <div style={{ marginTop: 12 }}>
            <label htmlFor="project-status">{copy.projectStatus}</label>
            <select
              id="project-status"
              value={projectStatus}
              disabled={busy}
              onChange={(event) => { void changeProjectStatus(event.target.value as ProjectStatus); }}
            >
              {PROJECT_STATUSES.map((status) => (
                <option key={status} value={status}>{projectStatusLabel(status, language)}</option>
              ))}
            </select>
          </div>
        ) : null}
        {role === 'owner' ? (
          <div className="actions" style={{ marginTop: 12 }}>
            {isArchived ? (
              <button type="button" disabled={busy} onClick={() => { void changeArchiveState(false); }}>
                {language === 'ru' ? 'Восстановить из архива' : 'Restore from archive'}
              </button>
            ) : canArchive ? (
              <button type="button" className="danger" disabled={busy} onClick={() => { void changeArchiveState(true); }}>
                {language === 'ru' ? 'Архивировать проект' : 'Archive project'}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {isArchived ? (
        <p className="notice" role="status">
          {language === 'ru'
            ? 'Проект в архиве. История доступна для просмотра, новые записи и изменения отключены.'
            : 'This project is archived. History remains available; new bookings and edits are disabled.'}
        </p>
      ) : null}

      {lifecycleMismatch ? <div className="notice warn" role="status">{copy.draftMismatch}</div> : null}
      {actionError ? <div className="notice warn" role="alert">{actionError}</div> : null}

      <ProjectSectionNav
        ru={language === 'ru'}
        showNotes={can(role, 'viewNotes')}
        showActivity={can(role, 'viewActivity')}
      />

      {project.enquiry_id ? <ProjectSourceEnquiry enquiryId={project.enquiry_id} artistId={project.artist_id} clientId={project.client_id} role={role} /> : null}

      <Section title={copy.appointments} id="project-sessions">
        {mayManageFinance ? (
          <SessionPricesPanel
            artistId={project.artist_id}
            appointments={appointments}
            priceFor={priceFor}
            projectHourlyRate={finance?.hourly_rate ?? null}
            currency={finance?.currency ?? project.currency}
            onSaved={reload}
          />
        ) : null}
        {data.outcomesUnread && appointments.length > 0 ? <p className="notice warn">{t('visitOutcomes.unread')}</p> : null}
        {appointments.length === 0 ? (
          <EmptyState title={copy.noAppointments} />
        ) : (
          <div className="list">
            {appointments.map((appointment) => {
              const price = priceFor(appointment.id);
              const worked = data.outcomeMinutes.get(appointment.id);
              const active = ['draft', 'proposed', 'confirmed'].includes(appointment.status);
              return (
                <div key={appointment.id} className="row" style={{ paddingBlock: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <div className="title">{formatDateTime(appointment.start_at, language)}</div>
                    <AppointmentAttendanceBadge appointment={appointment} language={language} lifecycleLabel={label('sessionStatus', appointment.status)} />
                  </div>
                  <div className="meta" style={{ marginTop: 4 }}>
                    {typeLabel(appointment.appointment_type, language)} · {durationValue(worked == null ? appointment.duration_hours : worked / 60, language)}
                    {mayViewFinance && !['cancelled', 'no_show'].includes(appointment.status) ? (
                      <> · {appointment.payment_status === 'unpaid'
                        ? t('sessions.paymentNotRecorded') : label('paymentStatus', appointment.payment_status)}</>
                    ) : null}
                    {mayViewFinance && price !== null ? ` · ${formatMoney(price, appointment.currency, language)}` : ''}
                    {` · ${copy.calendar}: ${calendarSyncLabel(appointment, language)}`}
                  </div>
                  {active ? (
                    <BookingCardStatusLine
                      sessionId={appointment.id}
                      refreshKey={`${appointment.status}:${appointment.start_at}:${appointment.calendar_version}:${price ?? ''}:${project.deposit_status}:${appointment.payment_status}:${worked ?? ''}`}
                    />
                  ) : null}

                  {/* The session's buttons share one row; an opened form takes a row of its own. */}
                  <div className="project-session-tools">
                  {!isArchived ? <SessionCheckout appointment={appointment} onChanged={reloadAfterFinancialChange} /> : null}

                  {mayManageAppointments && active ? (
                    <ProjectAppointmentEditor
                      appointment={appointment}
                      sessionPrice={price}
                      projectHourlyRate={finance?.hourly_rate ?? null}
                      canManagePrice={mayManageFinance}
                      disabled={busy}
                      onSaved={reload}
                    />
                  ) : null}

                  {mayManageAppointments && active ? (() => {
                    // One step stays in view, the one the booking is waiting
                    // for; the rest open from "more" and the final ones ask.
                    const name = `${typeLabel(appointment.appointment_type, language)} · ${formatDateTime(appointment.start_at, language)}`;
                    const set = (status: SessionStatus) => { void run(() => api.setAppointmentStatus(appointment.id, status)); };
                    const close = async (status: 'cancelled' | 'no_show') => {
                      const which = clientName ? `${clientName} · ${name}` : name;
                      if (await confirmCloseBooking(status, which, appointment.start_at, language)) set(status);
                    };
                    const confirmed = appointment.status === 'confirmed';
                    const begun = confirmed && Date.parse(appointment.start_at) <= Date.now();
                    const complete = { label: t('project.markCompleted'), onSelect: () => set('completed') };
                    return (
                      <div className="actions">
                        {!confirmed ? (
                          <button type="button" className="primary" disabled={busy} onClick={() => set('confirmed')}>{t('project.confirm')}</button>
                        ) : null}
                        {begun ? <button type="button" className="primary" disabled={busy} onClick={complete.onSelect}>{complete.label}</button> : null}
                        <MoreActions label={name} title={clientName ?? project.title} detail={name} disabled={busy} actions={[
                          ...(confirmed && !begun ? [complete] : []),
                          ...(confirmed ? [{ label: t('project.markNoShow'), onSelect: () => { void close('no_show'); } }] : []),
                          { label: t('project.cancel'), danger: true, onSelect: () => { void close('cancelled'); } },
                        ]} />
                      </div>
                    );
                  })() : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <details style={{ marginTop: 10 }}>
          <summary className="meta" style={{ cursor: 'pointer' }}>{copy.calendarHelp}</summary>
          <p className="notice" style={{ marginTop: 8 }}>{copy.calendarNotice}</p>
        </details>
      </Section>

      {/* What is already booked comes first. The form opens by itself only
          when there is nothing booked yet, because then it is the next step. */}
      {mayManageAppointments ? (
        <BookingDisclosure id="project-book" defaultOpen={appointments.length === 0}>
          <BookingPanel
            artistId={project.artist_id}
            clientId={project.client_id}
            clientName={clientName ?? project.title}
            projectId={project.id}
            onBooked={() => reload()}
          />
        </BookingDisclosure>
      ) : null}

      <Section title={t('project.estimate')} id="project-money">
        <ProjectEstimatePanel
          project={project}
          finance={finance}
          appointments={appointments}
          mayViewFinance={mayViewFinance}
          mayManage={mayEditEstimate}
          onSaved={reload}
        />
        {!mayViewFinance ? <p className="notice" style={{ marginTop: 12 }}>{t('project.ratesOwnerOnly')}</p> : null}
      </Section>

      {mayManageFinance ? (
        <Section title={copy.deposit}>
          <ProjectDepositRequirementControl project={project} onChanged={reloadAfterFinancialChange} />
          <ProjectDepositPanel project={project} finance={finance} appointments={appointments}
            refreshKey={financeRefreshKey} onChanged={reloadAfterFinancialChange} />
          <GroupedDepositReceiptPanel key={project.id} appointments={appointments} sessionFinance={sessionFinance}
            onChanged={reloadAfterFinancialChange} />
          <TransferProofsSection projectId={project.id} refreshKey={financeRefreshKey} mayManage={mayManageFinance} />
        </Section>
      ) : null}

      {mayViewFinance ? (
        <Section title={copy.invoices}>
          <ProjectInvoicesPanel
            projectId={project.id}
            currency={project.currency}
            mayManage={mayManageFinance}
            refreshKey={financeRefreshKey}
          />
        </Section>
      ) : null}

      {can(role, 'viewNotes') ? (
        <Section title={t('project.notes')} id="project-notes">
          <InternalNotesList notes={notes} emptyTitle={t('project.noNotes')} />
        </Section>
      ) : null}

      {can(role, 'viewActivity') ? (
        <Section title={t('project.activity')} id="project-activity">
          <ActivityFeed
            filter={{ projectId: project.id }}
            emptyTitle={t('project.noActivity')}
            initiallyCollapsed
          />
        </Section>
      ) : null}
    </>
  );
}

function durationShortcut(minutes: number, language: Language): string {
  if (minutes < 60) return language === 'ru' ? `${minutes} мин` : `${minutes} min`;
  const hours = minutes / 60;
  return language === 'ru' ? `${hours} ч` : `${hours} h`;
}

function durationValue(hours: number | null, language: Language): string {
  if (hours === null) return '—';
  if (hours < 1) return durationShortcut(Math.round(hours * 60), language);
  return language === 'ru' ? `${hours} ч` : `${hours} h`;
}

function projectStatusLabel(status: ProjectStatus, language: Language): string {
  const labels = {
    en: { draft: 'draft', active: 'active', on_hold: 'on hold', completed: 'completed', cancelled: 'cancelled' },
    ru: { draft: 'черновик', active: 'активный', on_hold: 'на паузе', completed: 'завершён', cancelled: 'отменён' },
  } as const;
  return labels[language][status];
}

function depositStatusLabel(
  status: Project['deposit_status'],
  language: Language,
  depositAmount: number | null,
): string {
  if (status === 'not_required') {
    return depositAmount === 0
      ? (language === 'ru' ? 'не требуется' : 'not required')
      : (language === 'ru' ? 'ещё не запрошен' : 'not requested yet');
  }

  const labels = {
    en: { requested: 'requested', paid: 'paid', refunded: 'refunded', forfeited: 'forfeited' },
    ru: { requested: 'запрошен', paid: 'оплачен', refunded: 'возвращён', forfeited: 'удержан' },
  } as const;
  return labels[language][status];
}

const COPY = {
  en: {
    deposit: 'Deposit',
    invoices: 'Invoices',
    next: 'Next',
    projectStatus: 'Project status',
    cancelProjectConfirm: 'Mark this project cancelled?',
    cancelProjectTitle: 'Cancel this project?',
    cancelProjectAction: 'Cancel project',
    draftMismatch: 'This project is still a draft even though it already has a paid deposit or confirmed work. Set it to Active if work is proceeding.',
    appointments: 'Appointments',
    noAppointments: 'No appointments planned',
    calendar: 'Calendar',
    calendarHelp: 'How calendar sync works',
    calendarNotice: 'CRM is the schedule source of truth. Proposed appointments stay in CRM; each confirmed appointment shows its actual Google Calendar sync state above.',
  },
  ru: {
    deposit: 'Депозит',
    invoices: 'Счета',
    next: 'Следующий сеанс',
    projectStatus: 'Статус проекта',
    cancelProjectConfirm: 'Отметить этот проект отменённым?',
    cancelProjectTitle: 'Отменить проект?',
    cancelProjectAction: 'Отменить проект',
    draftMismatch: 'Проект всё ещё в черновике, хотя депозит уже оплачен или есть подтверждённая запись. Если работа идёт, переведи проект в статус «активный».',
    appointments: 'Записи',
    noAppointments: 'Записей пока нет',
    calendar: 'Календарь',
    calendarHelp: 'Как работает синхронизация календаря',
    calendarNotice: 'Расписание в CRM является основным. Предложенные записи остаются в CRM, а у каждой подтверждённой записи выше показывается фактический статус синхронизации с Google Calendar.',
  },
} as const;

/**
 * The project page is long: sessions, money, notes and activity. A row of
 * jump buttons under the header reaches each part in one tap. Buttons, not
 * links: the CRM routes with the URL hash, so a #fragment would navigate.
 */
function ProjectSectionNav({ ru, showNotes, showActivity }: { ru: boolean; showNotes: boolean; showActivity: boolean }) {
  const targets = [
    { id: 'project-sessions', label: ru ? 'Сеансы' : 'Sessions' },
    { id: 'project-money', label: ru ? 'Деньги' : 'Money' },
    ...(showNotes ? [{ id: 'project-notes', label: ru ? 'Заметки' : 'Notes' }] : []),
    ...(showActivity ? [{ id: 'project-activity', label: ru ? 'История' : 'Activity' }] : []),
  ];
  return (
    <nav className="section-jump" aria-label={ru ? 'Разделы проекта' : 'Project sections'}>
      {targets.map((target) => (
        <button
          key={target.id}
          type="button"
          className="section-jump-link"
          onClick={() => document.getElementById(target.id)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })}
        >
          {target.label}
        </button>
      ))}
    </nav>
  );
}
