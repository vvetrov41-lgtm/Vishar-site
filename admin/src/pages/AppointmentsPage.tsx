import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTodayResource } from '../lib/today-resource';
import { AppointmentRow } from '../components/AppointmentRow';
import { appointmentDisplayStatus } from '../lib/appointment-display-status';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';
import { BookingPanel } from '../components/BookingPanel';
import { ClientPicker } from '../components/ClientPicker';
import { ConsultationOutcomes } from '../components/ConsultationOutcomes';
import { MonthCalendarView, dayHeading, timeOffLabel } from '../components/MonthCalendarView';
import {
  WeekCalendarView,
  weekHeading,
  type WeekMoveRequest,
  type WeekResizeRequest,
} from '../components/WeekCalendarView';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { useArtistScope } from '../lib/artist-scope';
import { buildMonthCalendar, calendarMonthWindow, monthTimeOffReadWindow, monthCivilDay, startOfLocalMonth } from '../lib/calendar-month';
import {
  DEFAULT_TIMEZONE,
  addZonedDays,
  buildWeekCalendar,
  rescheduleTarget,
  resizeTarget,
  startOfZonedDay,
  startOfZonedWeek,
  zonedTimeLabel,
} from '../lib/calendar-week';
import { diaryDateTime } from '../lib/calendar-diary-time';
import { useLanguage, type Language } from '../lib/i18n';
import { can, canManageArtistSessions } from '../lib/permissions';
import { useApi, useSession } from '../lib/session';
import { reveal } from '../lib/use-chat-chrome';
import type { AvailabilityBlock } from '../lib/availability-api';
import type { Client, Enquiry, Project, SessionStatus } from '../lib/types';
import type { Appointment, AppointmentType } from '../lib/appointment-api';
import './AppointmentsPage.css';

export { AppointmentRow, clientResponseLabel, typeLabel } from '../components/AppointmentRow';

type PageData = { artistId: string | null; windowKey: string; appointments: Appointment[]; projects: Project[]; enquiries: Enquiry[]; clients: Client[]; timeOff: AvailabilityBlock[]; timeOffUnavailable: boolean; };
type TypeFilter = AppointmentType | 'all';
type CalendarView = 'month' | 'week' | 'day';
const TYPES: AppointmentType[] = ['tattoo_session', 'in_person_consultation', 'video_consultation', 'touch_up'];
const VIEWS: CalendarView[] = ['month', 'week', 'day'];

/** An appointment held at the position the operator dropped it on, until the server answers. */
interface OptimisticMove { appointmentId: string; startAt: string; endAt: string; }

function showBooking() {
  const section = document.getElementById('new-booking');
  reveal(section, { block: 'start' });
  section?.querySelector<HTMLElement>('input, select, button')?.focus({ preventScroll: true });
}

export function AppointmentsPage() {
  const api = useApi();
  const { profile, memberships, accessKey } = useSession();
  const { artists, selectedArtistId, setSelectedArtistId, loading: scopeLoading, error: scopeError } = useArtistScope();
  const { language, label } = useLanguage();
  const copy = COPY[language];
  const mayManage = can(profile?.role, 'manageSessions');
  const [view, setView] = useState<CalendarView>('month');
  const artistTimeZones = useMemo(() => new Map(
    artists.map((artist) => [artist.id, artist.timezone || DEFAULT_TIMEZONE] as const)
  ), [artists]);

  // The diary is the artist's, so its day boundaries are theirs. With no artist
  // chosen the installation's own zone is the honest default; the database has
  // every artist on Europe/London today.
  const timeZone = useMemo(() => {
    const scoped = artists.find((artist) => artist.id === selectedArtistId)
      ?? (artists.length === 1 ? artists[0] : null);
    return scoped?.timezone || DEFAULT_TIMEZONE;
  }, [artists, selectedArtistId]);
  const [visibleMonth, setVisibleMonth] = useState(() => startOfLocalMonth(monthCivilDay(Date.now(), timeZone)));
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const monthWindow = useMemo(() => calendarMonthWindow(visibleMonth), [visibleMonth]);

  const [anchor, setAnchor] = useState<number>(() => Date.now());
  const gridWindow = useMemo(() => {
    const days = view === 'day' ? 1 : 7;
    const start = days === 1
      ? startOfZonedDay(anchor, timeZone)
      : startOfZonedWeek(anchor, timeZone);
    return { start, end: startOfZonedDay(addZonedDays(start, days, timeZone), timeZone), days };
  }, [anchor, timeZone, view]);

  // Every view reads only what it draws. An unbounded month read came back
  // oldest first and capped, so a long history hid today's bookings. The month
  // keys its days in this zone; the helper also covers the browser's midnights.
  const readWindow = view === 'month' ? monthTimeOffReadWindow(monthWindow, timeZone) : gridWindow;
  const readFrom = new Date(readWindow.start).toISOString();
  const readTo = new Date(readWindow.end).toISOString();

  // Bind every successful snapshot to the calendar range that requested it.
  // Each cache entry belongs to exactly one access, artist and date window.
  const windowKey = JSON.stringify([
    view, timeZone,
    ...(view === 'month' ? [monthWindow.start, monthWindow.end] : [gridWindow.start, gridWindow.end]),
    [...artistTimeZones.entries()].sort(([left], [right]) => left.localeCompare(right)),
  ]);

  const scope = profile && !scopeLoading && !scopeError ? JSON.stringify([profile.id, accessKey, selectedArtistId, windowKey]) : null;
  const resource = useTodayResource<PageData>(api, scope, 'calendar-window', async () => {
    // Availability has no dependency on the appointment/project/client rows.
    // Start both bounded branches together, but publish the calendar only after
    // both finish, so an unfinished time-off read is never treated as free time.
    const records = async () => {
      const [appointmentRows, projectRows, enquiryRows] = await Promise.all([
        api.listAppointments({
          artistId: selectedArtistId ?? undefined,
          from: readFrom,
          to: readTo,
        }),
        api.listProjects(undefined, selectedArtistId ?? undefined),
        api.listEnquiries({ artistId: selectedArtistId ?? undefined }),
      ]);
      const appointments = appointmentRows.filter(row => !selectedArtistId || row.artist_id === selectedArtistId);
      const projects = projectRows.filter(row => !selectedArtistId || row.artist_id === selectedArtistId);
      const enquiries = enquiryRows.filter(row => !selectedArtistId || row.artist_id === selectedArtistId);
      const clients = await api.listClientsByIds([
        ...appointments.map((appointment) => appointment.client_id),
        ...projects.map((project) => project.client_id),
        ...enquiries.map((enquiry) => enquiry.client_id),
      ]);
      return { appointments, projects, enquiries, clients };
    };
    const availability = async () => {
      const calendarArtistIds = selectedArtistId
        ? [selectedArtistId]
        : (await api.listAccessibleArtists()).filter((artist) => artist.is_active).map((artist) => artist.id);
      // Keep available calendars readable, but do not confuse an unavailable
      // time-off read with an authoritative empty list of blocked dates.
      return Promise.all(calendarArtistIds.map(async (id) => {
        try {
          const window = view === 'month'
            ? monthTimeOffReadWindow(monthWindow, artistTimeZones.get(id) || DEFAULT_TIMEZONE, timeZone)
            : gridWindow;
          return await api.listAvailabilityBlocks({
            artistId: id, from: new Date(window.start).toISOString(), to: new Date(window.end).toISOString(),
          });
        } catch { return null; }
      }));
    };
    const [{ appointments, projects, enquiries, clients }, timeOffResults] = await Promise.all([records(), availability()]);
    const timeOff = timeOffResults.flatMap(rows => rows ?? []);
    return { artistId: selectedArtistId, windowKey, appointments, projects, enquiries, clients,
      timeOff: timeOff.filter(row => !selectedArtistId || row.artist_id === selectedArtistId),
      timeOffUnavailable: timeOffResults.some(rows => rows === null) };
  }, 30_000, (snapshot) => snapshot.timeOffUnavailable, { revalidateOnOpen: true });
  const { data, loading, error, reload } = resource;
  const actionable = resource.isCurrentForAction();
  const actionScope = useRef({ key: scope, epoch: 0, claim: null as symbol | null });
  if (actionScope.current.key !== scope) {
    actionScope.current.key = scope;
    actionScope.current.epoch += 1;
  }
  const epoch = actionScope.current.epoch;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function stillHere() {
    return mounted.current && actionScope.current.key === scope && actionScope.current.epoch === epoch && resource.isCurrentScope();
  }
  // Children also dispatch writes after their own dialogs/read flows. An
  // old callback must never become authority again after navigation or refresh.
  function canMutate() {
    if (!stillHere() || actionScope.current.claim !== null) return false;
    if (!resource.isCurrentForAction()) { void resource.refresh(); return false; }
    return true;
  }
  function startAction() {
    if (!canMutate()) return null;
    const claim = Symbol('calendar action');
    actionScope.current.claim = claim;
    return claim;
  }
  function finishAction(claim: symbol) {
    if (actionScope.current.claim === claim) actionScope.current.claim = null;
  }

  useAppointmentResponseRefresh(reload);

  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [clientId, setClientId] = useState('');
  // Keep only an already-open same-scope booking panel mounted so its
  // receipt survives the authoritative refresh, never a previous actor/window.
  const activeBookingScope = useRef<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [changingAppointmentId, setChangingAppointmentId] = useState<string | null>(null);
  const [optimisticMove, setOptimisticMove] = useState<OptimisticMove | null>(null);

  // Fresh rows have arrived, so the held position has served its purpose.
  useEffect(() => { setOptimisticMove(null); }, [data]);

  const visibleAppointments = useMemo(() => {
    const rows = (data?.appointments ?? []).map((appointment) => (
      optimisticMove && optimisticMove.appointmentId === appointment.id
        ? { ...appointment, start_at: optimisticMove.startAt, end_at: optimisticMove.endAt }
        : appointment
    ));
    return typeFilter === 'all' ? rows : rows.filter((appointment) => appointment.appointment_type === typeFilter);
  }, [data?.appointments, optimisticMove, typeFilter]);

  // Choosing the artist reloads the page's data and with it the whole screen:
  // come back to the booking, not to the top of the month.
  const resumeBooking = useRef(false);
  useEffect(() => {
    if (!resumeBooking.current || !document.getElementById('smart-booking-client-search')) return;
    resumeBooking.current = false;
    showBooking();
  });

  if (scopeError) return <ErrorState message={copy.loadingFailed} />;
  if (scopeLoading || (loading && !data)) return <LoadingState label={copy.loading} />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <EmptyState title={copy.none} />;
  // Only the same-window month may show known occupancy while revalidating.
  // Week/day availability remains cold until the new authoritative read.
  if (data.artistId !== selectedArtistId || data.windowKey !== windowKey) return <LoadingState label={copy.loading} />;

  const nowDate = new Date();
  const month = buildMonthCalendar({ month: visibleMonth, now: nowDate, appointments: visibleAppointments, timeOff: data.timeOff, artistTimeZones, timeZone });
  const today = monthCivilDay(nowDate, timeZone);
  const defaultSelectedDay = month.days.find((day) => day.date === today && day.entries.length > 0)?.date
    ?? month.days.find((day) => day.date >= today && day.entries.length > 0)?.date
    ?? month.days.find((day) => day.date === today)?.date
    ?? startOfLocalMonth(visibleMonth);
  const effectiveSelectedDay = selectedDay !== null && month.days.some((day) => day.date === selectedDay)
    ? selectedDay
    : defaultSelectedDay;
  const selectedCalendarDay = month.days.find((day) => day.date === effectiveSelectedDay) ?? null;
  const bookingArtistId = selectedArtistId ?? (artists.length === 1 ? artists[0].id : null);
  const bookingScope = JSON.stringify([scope, epoch, bookingArtistId, clientId]);
  if (actionable) activeBookingScope.current = bookingArtistId && clientId ? bookingScope : null;
  const keepBookingPanel = activeBookingScope.current === bookingScope;

  const week = buildWeekCalendar({
    anchor,
    now: nowDate,
    timeZone,
    days: gridWindow.days,
    appointments: visibleAppointments,
    timeOff: data.timeOff,
  });
  const artistNames: Record<string, string> = {};
  for (const artist of artists) artistNames[artist.id] = artist.display_name;

  async function changeStatus(appointmentId: string, status: SessionStatus) {
    const claim = startAction();
    if (!claim) return;
    setChangingAppointmentId(appointmentId);
    setStatusError(null);
    try { await api.setAppointmentStatus(appointmentId, status); if (stillHere()) void reload(); }
    catch (cause) { if (stillHere()) { setStatusError(cause instanceof Error ? cause.message : copy.statusFailed); void reload(); } }
    finally { finishAction(claim); if (mounted.current) setChangingAppointmentId(null); }
  }

  async function rescheduleAppointment(appointmentId: string, nextStartAt: string, nextEndAt: string) {
    const claim = startAction();
    if (!claim) return;
    setChangingAppointmentId(appointmentId);
    setStatusError(null);
    try { await api.rescheduleAppointment({ appointmentId, startAt: nextStartAt, endAt: nextEndAt }); if (stillHere()) void reload(); }
    catch (cause) { if (stillHere()) { setStatusError(cause instanceof Error ? cause.message : copy.rescheduleFailed); void reload(); } throw cause; }
    finally { finishAction(claim); if (mounted.current) setChangingAppointmentId(null); }
  }

  /**
   * A moved or resized appointment. The optimistic block reflects the proposed
   * window while the server decides; any conflict or refusal drops that hold
   * and the grid returns to the authoritative stored window.
   */
  async function applyAppointmentWindow(
    appointment: Appointment,
    target: { startAt: string; endAt: string },
    kind: 'move' | 'resize',
  ) {
    if (
      Date.parse(target.startAt) === Date.parse(appointment.start_at)
      && Date.parse(target.endAt) === Date.parse(appointment.end_at)
    ) return;
    // A second change while the first is still in flight would send another
    // reschedule for the same row and make the optimistic block ambiguous.
    const claim = startAction();
    if (!claim) return;

    setStatusError(null);
    setOptimisticMove({ appointmentId: appointment.id, startAt: target.startAt, endAt: target.endAt });
    setChangingAppointmentId(appointment.id);
    try {
      const conflicts = await api.listAppointmentConflicts({
        artistId: appointment.artist_id,
        startAt: target.startAt,
        endAt: target.endAt,
        excludeAppointmentId: appointment.id,
      });
      if (!stillHere() || actionScope.current.claim !== claim || !resource.isCurrentForAction()) {
        if (mounted.current) setOptimisticMove(null);
        return;
      }
      if (conflicts.length > 0) {
        setOptimisticMove(null);
        setStatusError(conflictMessage(
          conflicts[0].start_at,
          conflicts[0].end_at,
          timeZone,
          language,
          kind,
        ));
        return;
      }
      await api.rescheduleAppointment({
        appointmentId: appointment.id,
        startAt: target.startAt,
        endAt: target.endAt,
      });
      if (stillHere()) void reload();
    } catch (cause) {
      setOptimisticMove(null);
      if (stillHere()) {
        setStatusError(
          cause instanceof Error
            ? cause.message
            : (kind === 'resize' ? copy.resizeFailed : copy.rescheduleFailed)
        );
        // A refused write still invalidates the cache. Keep its error visible
        // and read the server's actual unchanged (or uncertain) window again.
        void reload();
      }
    } finally {
      finishAction(claim);
      if (mounted.current) setChangingAppointmentId(null);
    }
  }

  async function moveAppointment(request: WeekMoveRequest) {
    const target = rescheduleTarget({
      appointment: request.appointment,
      dayStart: request.dayStart,
      minutesFromMidnight: request.minutesFromMidnight,
      timeZone,
    });
    if (!target) return;
    await applyAppointmentWindow(request.appointment, target, 'move');
  }

  async function resizeAppointment(request: WeekResizeRequest) {
    const target = resizeTarget({
      appointment: request.appointment,
      endDayStart: request.endDayStart,
      endMinutesFromMidnight: request.endMinutesFromMidnight,
      timeZone,
    });
    if (!target) return;
    await applyAppointmentWindow(request.appointment, target, 'resize');
  }

  function moveGrid(offset: number) {
    setAnchor((current) => addZonedDays(current, offset * gridWindow.days, timeZone));
  }

  function moveMonth(offset: number) { const current = new Date(visibleMonth); setVisibleMonth(new Date(current.getFullYear(), current.getMonth() + offset, 1).getTime()); setSelectedDay(null); }
  function showToday() {
    const current = new Date();
    setVisibleMonth(startOfLocalMonth(monthCivilDay(current, timeZone)));
    setSelectedDay(monthCivilDay(current, timeZone));
    setAnchor(current.getTime());
  }

  // Booking sat below the month and the day, two screens down on a phone.
  const newBooking = mayManage ? (
    <button type="button" className="primary calendar-new" disabled={!actionable} onClick={showBooking}><span aria-hidden="true">+</span><span className="calendar-new-label">{copy.newBooking}</span></button>
  ) : null;

  // One card holds the controls and the grid they control. Two cards, titled
  // "Calendar" and then "Month", spent a heading saying what the button row
  // already said.
  const controls = (
        <div className="calendar-controls">
          <div className="calendar-view-switch" role="group" aria-label={copy.viewLabel} style={{ '--segment': VIEWS.indexOf(view), '--segments': VIEWS.length } as CSSProperties}>
            {VIEWS.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={view === option}
                onClick={() => setView(option)}
              >
                {copy[`view_${option}`]}
              </button>
            ))}
          </div>
          <label className="calendar-type"><span className="visually-hidden">{copy.filterType}</span><select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value as TypeFilter)}><option value="all">{copy.allTypes}</option>{TYPES.map((type) => <option key={type} value={type}>{appointmentTypeLabel(type, language)}</option>)}</select></label>
          {newBooking}
        </div>
  );
  const bookingSection = mayManage && (actionable || keepBookingPanel) ? <Section title={copy.findTime} id="new-booking">{!bookingArtistId ? <>
      <p className="meta">{copy.chooseArtistFirst}</p>
      <div className="actions">{artists.map((artist) => <button key={artist.id} type="button" onClick={() => { resumeBooking.current = true; setSelectedArtistId(artist.id); }}>{artist.display_name}</button>)}</div>
    </> : clientId ? <fieldset disabled={!actionable} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}><BookingPanel key={bookingScope} artistId={bookingArtistId} clientId={clientId} clientName={clientName(data.clients, clientId) ?? copy.thisClient} projectOptions={data.projects.filter((project) => project.client_id === clientId).map((project) => ({ id: project.id, label: project.title, enquiryId: project.enquiry_id }))} enquiryOptions={data.enquiries.filter((enquiry) => enquiry.client_id === clientId).map((enquiry) => ({ id: enquiry.id, label: enquiry.reference_number }))} canMutate={canMutate} onBooked={() => { if (stillHere()) void reload(); }} /></fieldset> : <div className="client-picker-field"><span className="client-picker-heading">{copy.whoFor}</span><ClientPicker value={clientId} language={language} inputId="smart-booking-client-search" onChange={setClientId} /></div>}</Section> : null;
  return (
    <>
      {statusError ? <p className="notice warn" role="alert">{statusError}</p> : null}
      {data.timeOffUnavailable ? (
        <div className="notice warn" role="status">
          <p>{copy.timeOffUnavailable}</p>
          <button type="button" disabled={loading} onClick={reload}>{copy.retryTimeOff}</button>
        </div>
      ) : null}
      <ConsultationOutcomes artistId={selectedArtistId ?? null} mayManage={mayManage} authorityReady={actionable} canMutate={canMutate} onChanged={() => { if (stillHere()) void reload(); }} />
      {!actionable ? <div className="notice" role="status">{copy.updating}{!loading ? <button type="button" onClick={reload}>{copy.retryTimeOff}</button> : null}</div> : null}
      {view === 'month' ? (
        <div className="calendar-layout">
          <section className="card calendar-card">
            <h2 className="visually-hidden">{copy.title}</h2>
            {controls}
            <MonthCalendarView month={month} visibleMonth={visibleMonth} selectedDay={effectiveSelectedDay} language={language} clients={data.clients} onSelectDay={setSelectedDay} onPreviousMonth={() => moveMonth(-1)} onNextMonth={() => moveMonth(1)} onToday={showToday} timeZone={timeZone} />
            <p className="calendar-zone">{copy.timeZoneNote.replace('{zone}', timeZone)}</p>
          </section>
          <div className="calendar-rail">
          {actionable || (selectedCalendarDay?.entries.length ?? 0) > 0 ? <Section title={dayHeading(effectiveSelectedDay, language)}>
            <div className="calendar-selected-day">
              {!selectedCalendarDay || selectedCalendarDay.entries.length === 0 ? <EmptyState compact title={copy.dayFree} /> : selectedCalendarDay.entries.map((entry) => entry.kind === 'time_off' ? (
                <div key={entry.key} className="row calendar-time-off-detail"><div className="title">{timeOffLabel(entry.block.block_kind, language)}</div><div className="meta">{entry.block.is_all_day ? copy.allDay : `${diaryDateTime(entry.block.start_at, language, timeZone)} - ${diaryDateTime(entry.block.end_at, language, timeZone)}`}{entry.block.note ? ` · ${entry.block.note}` : ''}</div></div>
              ) : (
                <AppointmentRow key={entry.key} timeZone={timeZone} underDate appointment={entry.appointment} client={data.clients.find((client) => client.id === entry.appointment.client_id) ?? null} enquiry={data.enquiries.find((enquiry) => enquiry.id === entry.appointment.enquiry_id) ?? null} project={data.projects.find((project) => project.id === entry.appointment.project_id) ?? null} language={language} statusLabel={label('sessionStatus', entry.appointment.status)} paymentLabel={label('paymentStatus', entry.appointment.payment_status)} mayManage={mayManage && actionable} changing={changingAppointmentId === entry.appointment.id} onStatus={(status) => { void changeStatus(entry.appointment.id, status); }} onReschedule={(nextStartAt, nextEndAt) => rescheduleAppointment(entry.appointment.id, nextStartAt, nextEndAt)} />
              ))}
            </div>
          </Section> : null}
          {bookingSection}
          </div>
        </div>
      ) : (
        <>
        <section className="card calendar-card">
            <h2 className="visually-hidden">{copy.title}</h2>
          {controls}
          {actionable || changingAppointmentId !== null ? <WeekCalendarView
            calendar={week}
            language={language}
            clients={data.clients}
            projects={data.projects}
            artistNames={artistNames}
            statusLabelFor={(appointment) => appointmentDisplayStatus(appointment, language, label('sessionStatus', appointment.status))}
            canMove={(appointment) => actionable && canManageArtistSessions(profile?.role, memberships, appointment.artist_id)}
            movingAppointmentId={changingAppointmentId}
            onMove={(request) => { void moveAppointment(request); }}
            onResize={(request) => { void resizeAppointment(request); }}
            onPrevious={() => moveGrid(-1)}
            onNext={() => moveGrid(1)}
            onToday={showToday}
            heading={weekHeading(week, language)}
          /> : loading ? <LoadingState label={copy.loading} /> : null}
          <p className="calendar-zone">{copy.timeZoneNote.replace('{zone}', timeZone)}</p>
        </section>
        {bookingSection}
        </>
      )}
    </>
  );
}
function clientName(clients: Client[], clientId: string): string | null { return clients.find((client) => client.id === clientId)?.full_name ?? null; }
function conflictMessage(
  startAt: string,
  endAt: string,
  timeZone: string,
  language: Language,
  kind: 'move' | 'resize',
): string {
  const window = `${zonedTimeLabel(startAt, timeZone)}–${zonedTimeLabel(endAt, timeZone)}`;
  const template = kind === 'resize' ? COPY[language].resizeConflict : COPY[language].conflict;
  return template.replace('{window}', window);
}
function appointmentTypeLabel(type: AppointmentType, language: Language): string { const labels: Record<Language, Record<AppointmentType, string>> = { en: { tattoo_session: 'Tattoo session', in_person_consultation: 'In-person consultation', video_consultation: 'Video consultation', touch_up: 'Touch-up' }, ru: { tattoo_session: 'Тату-сеанс', in_person_consultation: 'Очная консультация', video_consultation: 'Видеоконсультация', touch_up: 'Коррекция' } }; return labels[language][type]; }
const COPY: Record<Language, Record<string, string>> = { en: { title:'Calendar', loading:'Loading appointments…', loadingFailed:'Could not load calendar access.', updating:'Updating calendar. Previously shown appointments are not confirmation of availability.', none:'No appointments yet', filterType:'Filter by type', allTypes:'All appointment types', viewLabel:'Calendar view', view_month:'Month', view_week:'Week', view_day:'Day', monthView:'Month', weekView:'Week', dayView:'Day', dayFree:'Nothing booked', timeOffUnavailable:'Some time off could not be loaded. Empty dates do not confirm availability.', retryTimeOff:'Retry calendar availability', allDay:'All day', findTime:'New booking', newBooking:'New booking', chooseArtistFirst:'Whose calendar? Free times are searched for one artist.', whoFor:'Who is this for?', thisClient:'this client', statusFailed:'Could not change that appointment.', rescheduleFailed:'Could not reschedule that appointment.', resizeFailed:'Could not change that appointment duration.', conflict:'That time is already taken ({window}). The appointment has not moved.', resizeConflict:'That duration overlaps another appointment ({window}). The duration has not changed.', timeZoneNote:'Times are shown in {zone}.' }, ru: { title:'Календарь', loading:'Загрузка записей…', loadingFailed:'Не удалось загрузить доступ к календарю.', updating:'Обновляем календарь. Предыдущие записи не подтверждают доступность времени.', none:'Записей пока нет', filterType:'Фильтр по типу', allTypes:'Все типы записей', viewLabel:'Вид календаря', view_month:'Месяц', view_week:'Неделя', view_day:'День', monthView:'Месяц', weekView:'Неделя', dayView:'День', dayFree:'Записей нет', timeOffUnavailable:'Не удалось загрузить часть выходных и отпусков. Пустые даты не означают, что время свободно.', retryTimeOff:'Повторить загрузку доступности', allDay:'Весь день', findTime:'Новая запись', newBooking:'Новая запись', chooseArtistFirst:'К кому запись? Свободное время ищем у одного мастера.', whoFor:'Для кого?', thisClient:'этот клиент', statusFailed:'Не удалось изменить статус записи.', rescheduleFailed:'Не удалось перенести запись.', resizeFailed:'Не удалось изменить длительность записи.', conflict:'Это время уже занято ({window}). Запись осталась на месте.', resizeConflict:'Новая длительность пересекается с другой записью ({window}). Длительность не изменена.', timeZoneNote:'Время показано в зоне {zone}.' } };
