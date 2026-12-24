// Today — the daily triage screen.
//
// This was a dashboard of enquiry counters. A counter tells the operator a
// number and then makes them go somewhere else to act on it, which is the
// opposite of what the first screen of the day is for. The question being
// answered here is "what needs me today?", so the screen is a list of things
// that need them, then what is actually happening today, then what is coming.
//
// Every row names a person and opens the place the work is done. Nothing above
// the schedule is a counter, a form or an instruction.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RecordRow } from '../components/RecordRow';
import { TodayNextUp } from '../components/TodayNextUp';
import { compactMoment, countTodayGroups, TODAY_GROUPS, clientGroupTitle, gatherByClient, groupByClient, todayShort, todayGroupFor, todayVerb, type TodayGroup } from '../lib/today-groups';
import './Today.css';
import { ArtistRelationship } from '../components/ArtistRelationship';
import { appointmentAttendanceState, appointmentDisplayStatus } from '../lib/appointment-display-status';
import { useTodayResource } from '../lib/today-resource';
import { todayNavigationStart, todayRequest, todayTiming } from '../lib/today-performance';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { formatDate, formatDateTime, relativeDue } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { can, canAccess } from '../lib/permissions';
import { Link } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { useArtistScope } from '../lib/artist-scope';
import { groupEmailThreads, type EmailThread } from '../lib/email-threads';
import { summariseToday, WAITING_ON_CLIENT_KINDS, type GmailAwaitingReply, type TodayItem } from '../lib/today-workspace';
import { WaitingOnClients } from '../components/WaitingOnClients';
import { HealingReviews } from '../components/HealingReviews';
import { VisitOutcomeCard } from '../components/VisitOutcomeCard';
import { pulseToTodayItems, type TodayPulse } from '../lib/today-pulse';
import { typeLabel } from './AppointmentsPage';
import { daysAgoIso } from '../lib/appointment-api';
import type { Appointment } from '../lib/appointment-api';
import type { ConversationSummary } from '../lib/communications-api';
import type { MonzoReconciliationCandidate } from '../lib/payment-api';
import type { Enquiry, FollowUp, Project } from '../lib/types';
import type { AttentionAcknowledgement, AttentionItemRef } from '../lib/attention-api';
import { enquiryTargetsForToday } from '../lib/today-navigation';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';

interface TodayData {
  appointments: Appointment[];
  enquiries: Enquiry[];
  projects: Project[];
  followUps: FollowUp[];
  conversations: ConversationSummary[];
  emailThreads: EmailThread[];
  candidates: MonzoReconciliationCandidate[];
  failedJobCount: number;
  acknowledgements: AttentionAcknowledgement[];
  clientNames: Map<string, string>;
  /** The server pulse, when it answered. Rendered only while it is enabled. */
  pulse: TodayPulse | null;
}

interface TodayCoreData {
  enquiries: Enquiry[];
  conversations: ConversationSummary[];
  emailThreads: EmailThread[];
  clientNames: Map<string, string>;
}

interface TodaySupplementalData {
  projects: Project[];
  followUps: FollowUp[];
  candidates: MonzoReconciliationCandidate[];
  failedJobCount: number;
  acknowledgements: AttentionAcknowledgement[];
  clientNames: Map<string, string>;
}

const EMPTY_SUPPLEMENTAL_DATA: TodaySupplementalData = {
  projects: [],
  followUps: [],
  candidates: [],
  failedJobCount: 0,
  acknowledgements: [],
  clientNames: new Map(),
};

export function DashboardPage() {
  const api = useApi();
  const { profile, memberships } = useSession();
  const { t, label, language } = useLanguage();
  const role = profile?.role;
  const { selectedArtistId, artists, loading: scopeLoading } = useArtistScope();
  // Healing and review suggestions ask per artist; "all artists" asks each one.
  const healingArtistIds = selectedArtistId ? [selectedArtistId] : artists.map((artist) => artist.id);
  const mayManageReviews = can(role, 'manageFollowUps');
  const mayManageFinance = canAccess(role, 'manageFinance', memberships);
  const mayDismissAttention = can(role, 'manageNotifications');
  const mayViewEnquiries = can(role, 'viewEnquiries');
  const [showAll, setShowAll] = useState(false);
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedVisits, setSavedVisits] = useState<string[]>([]);
  const [group, setGroup] = useState<TodayGroup | null>(null);

  // Every cache key includes the authenticated profile, capabilities, artist
  // and calendar day. Customer data stays in memory, never browser storage.
  const scopeKey = JSON.stringify([profile?.id, role, memberships, selectedArtistId, new Date().toDateString()]);
  const readyKey = scopeLoading ? null : scopeKey;
  const mountedAt = useRef(todayNavigationStart());
  const contentMeasured = useRef(false);
  useEffect(() => {
    mountedAt.current = todayNavigationStart();
    contentMeasured.current = false;
    todayTiming('mounted', performance.now() - mountedAt.current);
    todayTiming('skeleton', performance.now() - mountedAt.current);
  }, [scopeKey]);

  // Pulse already contains client names. It must not wait for navigation,
  // email grouping, the schedule, or a second name-resolution request.
  const pulseState = useTodayResource<TodayPulse | null>(api, readyKey, 'pulse', () =>
    api.getTodayPulse(selectedArtistId ?? undefined).catch(() => null), 1000);
  const scheduleState = useTodayResource<{ appointments: Appointment[]; clientNames: Map<string, string> }>(
    api, readyKey, 'schedule', async () => {
      const appointments = can(role, 'viewSessions')
        ? await todayRequest('appointments', () => api.listAppointments({ artistId: selectedArtistId ?? undefined, from: daysAgoIso(90) })) : [];
      const clients = await todayRequest('names', () => api.listClientsByIds(appointments.map((row) => row.client_id)));
      return { appointments, clientNames: new Map(clients.map((row) => [row.id, row.full_name])) };
    }, 1000);

  // These records enrich reply links and power the browser fallback. Their
  // errors cannot hide an enabled server pulse or a completed schedule.
  const coreState = useTodayResource<TodayCoreData>(api, readyKey, 'navigation', async () => {
    const artistId = selectedArtistId ?? undefined;
    const [enquiries, conversations, emailMessages] = await Promise.all([
      mayViewEnquiries ? todayRequest('enquiries', () => api.listEnquiries({ artistId })) : Promise.resolve([]),
      mayViewEnquiries ? todayRequest('conversations', () => api.listConversations({ limit: 50 })) : Promise.resolve([]),
      mayViewEnquiries ? todayRequest('email', () => api.listEmailMessages({ artistId, limit: 200 })).catch(() => []) : Promise.resolve([]),
    ]);

    const emailThreads = groupEmailThreads(emailMessages);

    // Resolve only names needed by the critical path. Project/follow-up-only
    // clients are resolved in the supplemental lane and merged later.
    const clients = await todayRequest('names', () => api.listClientsByIds([
      ...enquiries.map((enquiry) => enquiry.client_id),
      ...emailThreads.map((thread) => thread.client_id ?? ''),
    ]));

    return {
      enquiries,
      conversations,
      emailThreads,
      clientNames: new Map(clients.map((entry) => [entry.id, entry.full_name])),
    };
  });

  const supplementalState = useTodayResource<TodaySupplementalData>(api, readyKey, 'supplemental', async () => {
    const artistId = selectedArtistId ?? undefined;

    const candidatesPromise: Promise<MonzoReconciliationCandidate[]> = mayManageFinance
      ? (async () => {
        const artistIds = selectedArtistId
          ? [selectedArtistId]
          : (await api.listAccessibleArtists()).filter((artist) => artist.is_active).map((artist) => artist.id);
        return (await Promise.all(
          artistIds.map((id) => api.listMonzoReconciliationCandidates(id).catch(() => [])),
        )).flat();
      })()
      : Promise.resolve([]);

    const [projects, followUps, failedJobs, acknowledgements, candidates] = await Promise.all([
      can(role, 'viewProjects') ? api.listProjects(undefined, artistId) : Promise.resolve([]),
      can(role, 'viewFollowUps') ? api.listFollowUps({ open: true, artistId }) : Promise.resolve([]),
      can(role, 'viewIntegrationJobs') ? api.listFailedJobs(artistId) : Promise.resolve([]),
      can(role, 'viewNotifications')
        ? api.listAttentionAcknowledgements(artistId).catch(() => [])
        : Promise.resolve([]),
      candidatesPromise,
    ]);

    const clients = await api.listClientsByIds([
      ...projects.map((project) => project.client_id),
      ...followUps.map((followUp) => followUp.client_id ?? ''),
    ]);

    return {
      projects,
      followUps,
      candidates,
      failedJobCount: failedJobs.length,
      acknowledgements,
      clientNames: new Map(clients.map((entry) => [entry.id, entry.full_name])),
    };
  });

  const gmailState = useTodayResource<GmailAwaitingReply[]>(api, readyKey, 'gmail', async () => {
    if (!mayViewEnquiries) return [];
    return api.listGmailMetadataSnapshots(selectedArtistId ?? undefined)
      .then((snapshots) => snapshots.map((entry) => ({
        artist_id: entry.artist_id, client_id: entry.client_id, client_name: null,
        subject: entry.subject, last_message_at: entry.last_message_at, direction: entry.direction,
      }))).catch(() => []);
  });

  const serverPulse = pulseState.data?.enabled ? pulseState.data : null;
  const fallbackReady = !scopeLoading && !pulseState.loading && !serverPulse
    && coreState.data !== null && scheduleState.data !== null && supplementalState.data !== null;
  const meaningful = Boolean(serverPulse || scheduleState.data || fallbackReady);
  useEffect(() => {
    if (!meaningful || contentMeasured.current) return;
    const frame = requestAnimationFrame(() => {
      contentMeasured.current = true;
      todayTiming('content', performance.now() - mountedAt.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [meaningful, scopeKey]);
  const reload = () => {
    pulseState.reload(); scheduleState.reload(); coreState.reload();
    supplementalState.reload(); gmailState.reload();
  };
  useAppointmentResponseRefresh(() => {
    pulseState.reload();
    scheduleState.reload();
  });
  const coreData = coreState.data;
  const supplementalData = supplementalState.data ?? EMPTY_SUPPLEMENTAL_DATA;
  const data: TodayData = {
    appointments: scheduleState.data?.appointments ?? [],
    enquiries: coreData?.enquiries ?? [],
    conversations: coreData?.conversations ?? [],
    emailThreads: coreData?.emailThreads ?? [],
    ...supplementalData,
    clientNames: new Map([
      ...(coreData?.clientNames ?? []), ...supplementalData.clientNames,
      ...(scheduleState.data?.clientNames ?? []),
    ]),
    pulse: pulseState.data,
  };

  const now = new Date();
  const conversations = data.conversations.filter(
    (conversation) => !selectedArtistId || conversation.artist_id === selectedArtistId,
  );
  const gmailAwaitingReply = gmailState.data ?? [];

  const snapshot = summariseToday({
    now,
    appointments: data.appointments,
    enquiries: data.enquiries,
    projects: serverPulse ? [] : data.projects,
    followUps: serverPulse ? [] : data.followUps,
    conversations: serverPulse ? [] : conversations,
    emailThreads: (serverPulse ? [] : data.emailThreads).filter(
      (thread) => !selectedArtistId || thread.artist_id === selectedArtistId,
    ),
    gmailAwaitingReply: serverPulse ? [] : gmailAwaitingReply,
    acknowledgements: data.acknowledgements,
    reconciliationCandidates: data.candidates,
    failedJobCount: data.failedJobCount,
    clientName: (clientId) => data.clientNames.get(clientId) ?? null,
  });
  // One engine for Today and Telegram once the server pulse is switched on.
  // The schedule below still comes from the appointments read here.
  const triage = enquiryTargetsForToday(
    serverPulse ? pulseToTodayItems(serverPulse) : fallbackReady ? snapshot.needsYou : [],
    data.enquiries,
    conversations,
    data.emailThreads,
  );
  // Clients the studio waits on are not waiting on anyone here: they get their
  // own folded block below the schedule, so they never push urgent work down.
  // Visit outcomes are their own block of interactive cards, never mixed into
  // the urgent list: a missing outcome is ordinary work, not a CRM fault.
  const visitOutcomes = triage.filter((item) => item.kind === 'visit_outcome');
  const needsYou = triage.filter((item) => !WAITING_ON_CLIENT_KINDS.includes(item.kind) && item.kind !== 'visit_outcome');
  // Everything is shown until the operator narrows it, and the filter lets go
  // by itself once its last row is dealt with, so no row can stay hidden.
  const groupCounts = countTodayGroups(needsYou);
  const showGroups = needsYou.length > 4 && TODAY_GROUPS.filter((value) => groupCounts[value] > 0).length > 1;
  const activeGroup = showGroups && group && groupCounts[group] > 0 ? group : null;
  const shownNeedsYou = gatherByClient(activeGroup ? needsYou.filter((item) => todayGroupFor(item.kind) === activeGroup) : needsYou);
  const waitingOnClients = triage.filter((item) => WAITING_ON_CLIENT_KINDS.includes(item.kind));

  const scheduleRows = (rows: Appointment[]) => (
    <div className="list">
      {rows.map((appointment) => (
        <RecordRow
          key={appointment.id}
          plain
          lead={compactMoment(appointment.start_at, now, language)}
          leadLabel={formatDateTime(appointment.start_at, language)}
          to={`/appointments/${appointment.id}`}
          title={data.clientNames.get(appointment.client_id) ?? t('today.noSubject')}
          summary={<>
            <span className="badge">{typeLabel(appointment.appointment_type, language)}</span>{' · '}
            <ScheduleAttendance appointment={appointment} language={language} now={now.getTime()} lifecycleLabel={label('sessionStatus', appointment.status)} />
          </>}
          context={<ArtistRelationship artistIds={[appointment.artist_id]} showEmpty bare />}
        />
      ))}
    </div>
  );
  const needsGroups = groupByClient(shownNeedsYou);
  const visibleGroups = showAll ? needsGroups : needsGroups.slice(0, FIRST_CLIENTS);
  const foldedMatters = needsGroups.slice(visibleGroups.length).reduce((sum, rows) => sum + rows.length, 0);
  const renderRow = (item: TodayItem, options: RowOptions) => (
    <NeedsYouRow
      key={item.key}
      item={item}
      groupTitle={options.groupTitle}
      continued={options.continued}
      lead={options.lead}
      now={now}
      navigationPending={!coreData && ['reply', 'email_send_failed', 'email_draft_to_approve'].includes(item.kind)}
      canDismiss={mayDismissAttention && options.dismissable !== false}
      dismissing={dismissing === item.key}
      onDismiss={(target) => { void dismissAttention(target, item.key); }}
    />
  );

  async function dismissAttention(item: AttentionItemRef, key: string) {
    setDismissing(key);
    setActionError(null);
    try {
      await api.acknowledgeAttentionItem(item);
      // Acknowledgement changes only the pulse and its fallback acknowledgement
      // state. Re-reading the schedule, email, conversations and projects is
      // redundant and can block a fast return to Today on mobile.
      pulseState.reload();
      supplementalState.reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('today.dismissFailed'));
    } finally {
      setDismissing(null);
    }
  }

  return (
    <>
      <p className="today-context">
        {formatDate(now.toISOString(), language)} · {sessionCountLabel(language, snapshot.today.length)}
      </p>

      {scheduleState.data ? (
        <TodayNextUp
          today={snapshot.today}
          ahead={snapshot.ahead}
          clientName={(clientId) => data.clientNames.get(clientId) ?? t('today.noSubject')}
        />
      ) : null}

      <div className="today-grid">
      <div>
      {visitOutcomes.length > 0 || savedVisits.length > 0 ? (
        <Section title={`${t('today.visitOutcomes')}${visitOutcomes.length ? ` · ${visitOutcomes.length}` : ''}`}>
          {savedVisits.map((name, index) => (
            <p key={`${name}-${index}`} className="notice ok" role="status">{t('today.visitOutcomeSaved', { name })}</p>
          ))}
          {visitOutcomes.length > 0 ? <p className="meta today-visit-hint">{t('today.visitOutcomesHint')}</p> : null}
          <div className="list visit-outcome-list">
            {visitOutcomes.map((item) => (
              <VisitOutcomeCard
                key={item.key}
                sessionId={item.key.replace(/^visit-outcome-/, '')}
                subject={item.subject}
                at={item.at}
                appointmentType={(item.detail as Appointment['appointment_type'] | null) ?? null}
                onSaved={() => {
                  setSavedVisits((names) => [...names.slice(-2), item.subject ?? t('today.noSubject')]);
                  pulseState.reload();
                  scheduleState.reload();
                  // A visit outcome can also change an enquiry, follow-up or
                  // project finance. Refresh those lanes to avoid stale totals
                  // while preserving the original calendar event.
                  coreState.reload();
                  supplementalState.reload();
                }}
              />
            ))}
          </div>
        </Section>
      ) : null}

      <Section title={t('today.needsYou')}>
        {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}
        {serverPulse ? <PulseSummary pulse={serverPulse} /> : null}
        {serverPulse && coreState.error ? <ErrorState message={coreState.error} onRetry={coreState.reload} /> : null}
        {!serverPulse && !fallbackReady ? (
          coreState.error || supplementalState.error || pulseState.error ?
            <ErrorState message={coreState.error ?? supplementalState.error ?? pulseState.error!} onRetry={reload} /> :
            <LoadingState label={t('today.loading')} />
        ) : needsYou.length === 0 ? (
          <EmptyState compact title={t('today.allClear')} hint={t('today.allClearHint')} />
        ) : (
          <>
          {showGroups ? (
            <div className="today-filter" role="group" aria-label={language === 'ru' ? 'Показать' : 'Show'}>
              {([null, ...TODAY_GROUPS] as (TodayGroup | null)[])
                .filter((value) => value === null || groupCounts[value] > 0)
                .map((value) => (
                  <button key={value ?? 'all'} type="button" aria-pressed={activeGroup === value} onClick={() => { setGroup(value); setShowAll(false); }}>
                    {GROUP_LABELS[language][value ?? 'all']}
                    <span className="today-filter-count">{value ? groupCounts[value] : needsYou.length}</span>
                  </button>
                ))}
            </div>
          ) : null}
          <div className="list today-needs">
            {visibleGroups.map((rows, index) => (
              <NeedsYouGroup
                key={rows[0]!.clientId ? `client-${rows[0]!.clientId}` : rows[0]!.key}
                rows={rows}
                title={clientGroupTitle(rows, data.clientNames.get(rows[0]!.clientId ?? '') ?? null) ?? t('today.noSubject')}
                first={index === 0}
                render={renderRow}
              />
            ))}
          </div>
          {foldedMatters > 0 || (showAll && needsGroups.length > FIRST_CLIENTS) ? (
            <button type="button" className="today-more" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
              {showAll ? (language === 'ru' ? 'Свернуть' : 'Show less')
                : language === 'ru' ? `Показать ещё: ${foldedMatters}` : `Show ${foldedMatters} more`}
            </button>
          ) : null}
          </>
        )}
      </Section>
      </div>

      <div>

      {/* One block through loading, empty and ready, so nothing jumps. */}
      <ScheduleFold
        title={t('today.schedule')}
        fixed={!scheduleState.data || snapshot.today.length === 0}
        hint={scheduleState.data && snapshot.today.length > 0
          ? confirmedLabel(language, snapshot.today.filter((row) => appointmentAttendanceState(row, now.getTime()) === 'client_confirmed').length, snapshot.today.length)
          : ''}
      >
        {!scheduleState.data ? (
          scheduleState.error ? <ErrorState message={scheduleState.error} onRetry={scheduleState.reload} />
            : <LoadingState label={t('today.loading')} />
        ) : (
          <>
            {snapshot.today.length === 0
              ? <EmptyState compact title={t('today.noSchedule')} hint={t('today.noScheduleHint')} />
              : scheduleRows(snapshot.today)}
            <Link to="/appointments" className="badge today-link">{t('today.openCalendar')}</Link>
          </>
        )}
      </ScheduleFold>

      <WaitingOnClients
        // A new artist scope is a new list: no undo carried over from another artist.
        key={selectedArtistId ?? 'all'}
        items={waitingOnClients}
        now={now}
        canDecide={mayDismissAttention}
        unavailable={!serverPulse && !pulseState.loading}
        onChanged={() => pulseState.reload()}
      />

      {mayManageReviews && !scopeLoading ? (
        <HealingReviews
          // A new artist scope is a new block: nothing in flight carries over.
          // The prefix keeps the key distinct from its sibling WaitingOnClients.
          key={`healing-${selectedArtistId ?? 'all'}`}
          artistIds={healingArtistIds}
          canDecide={mayManageReviews}
        />
      ) : null}

      {!scheduleState.data ? null : snapshot.ahead.length === 0 ? (
        <Section title={t('today.ahead')}><EmptyState compact title={t('today.noAhead')} /></Section>
      ) : (
        <ScheduleFold
          title={t('today.ahead')}
          hint={`${snapshot.ahead.length} · ${compactMoment(snapshot.ahead[0]!.start_at, now, language)}, ${data.clientNames.get(snapshot.ahead[0]!.client_id) ?? t('today.noSubject')}`}
        >
          {scheduleRows(snapshot.ahead)}
          <Link to="/appointments" className="badge today-link">{t('today.openCalendar')}</Link>
        </ScheduleFold>
      )}
      </div>
      </div>
    </>
  );
}

const GROUP_LABELS: Record<Language, Record<TodayGroup | 'all', string>> = {
  en: { all: 'All', clients: 'Clients', bookings: 'Bookings', money: 'Money', system: 'System' },
  ru: { all: 'Все', clients: 'Клиенты', bookings: 'Записи', money: 'Деньги', system: 'Система' },
};

/** A day's or a week's bookings in one line until they are asked for. */
function ScheduleFold({ title, hint, fixed = false, children }: {
  title: string;
  hint: string;
  /** Loading, a failed read or an empty day is shown, not folded away. */
  fixed?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="card today-fold">
      <details open={fixed || undefined}>
        <summary><h2>{title}</h2><span className="today-fold-hint">{hint}</span></summary>
        {children}
      </details>
    </section>
  );
}

function confirmedLabel(language: Language, confirmed: number, total: number): string {
  return language === 'ru' ? `подтвердили ${confirmed} из ${total}` : `${confirmed} of ${total} confirmed`;
}

/** Everything wanted by one client: the most urgent in view, the rest one tap away. */
interface RowOptions { groupTitle?: string; continued?: boolean; lead?: boolean; dismissable?: boolean }

const FIRST_CLIENTS = 5;

function NeedsYouGroup({ rows, title, first, render }: {
  rows: TodayItem[];
  /** Who the block is about. A single row keeps its own title. */
  title: string;
  first: boolean;
  render: (item: TodayItem, options: RowOptions) => ReactNode;
}) {
  const { language } = useLanguage();
  const [open, setOpen] = useState(false);
  const [top, ...rest] = rows;
  if (rest.length === 0) return <>{render(top!, { lead: first })}</>;
  const words = [...new Set(rest.map((item) => todayShort(item.kind, language)))].join(', ');
  return (
    <div className="today-group">
      {/* Dismissing belongs to the opened client, so a closed row stays calm. */}
      {render(top!, { groupTitle: title, lead: first, dismissable: open })}
      {open ? rest.map((item) => render(item, { groupTitle: title, continued: true })) : null}
      <button type="button" className="today-rest" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="visually-hidden">{title}. </span>
        {open ? (language === 'ru' ? 'Свернуть' : 'Show less')
          : language === 'ru' ? `Ещё ${rest.length}: ${words}` : `${rest.length} more: ${words}`}
      </button>
    </div>
  );
}

/** A studio-confirmed booking is not proof of client attendance. */
function ScheduleAttendance({ appointment, language, lifecycleLabel, now }: {
  appointment: Appointment;
  language: Language;
  lifecycleLabel: string;
  now: number;
}) {
  const state = appointmentAttendanceState(appointment, now);
  const tone = state === 'client_confirmed' ? 'badge ok'
    : state === 'reschedule_requested' || state === 'outcome_pending' ? 'badge warn'
    : 'badge';
  // The ended-consultation label must use the same clock as Today's grouping.
  return <span className={tone}>{appointmentDisplayStatus(appointment, language, lifecycleLabel, now)}</span>;
}

/**
 * One thing that needs the operator. The person is the row title; what is
 * wanted and when is the line beneath it. Tapping the row opens where the work
 * is done, never a list the operator then has to search.
 */
function NeedsYouRow({
  item,
  groupTitle,
  continued = false,
  lead = false,
  now,
  canDismiss,
  navigationPending,
  dismissing,
  onDismiss,
}: {
  item: TodayItem;
  /** Set inside a client's block: the person, while the row keeps its own subject below. */
  groupTitle?: string;
  /** The row above is about the same client, so the name is not shown twice. */
  continued?: boolean;
  /** The most urgent row on the screen: the one filled button. */
  lead?: boolean;
  now: Date;
  canDismiss: boolean;
  navigationPending?: boolean;
  dismissing: boolean;
  onDismiss: (target: AttentionItemRef) => void;
}) {
  const { t, label, language } = useLanguage();

  const kindLabel = t(`today.item.${item.kind}`);
  const kindBadgeClass = item.kind === 'new_enquiry' ? 'badge today-new-enquiry' : item.urgent ? 'badge warn' : 'badge';
  // A row about a person is titled with the person. A row about the system - a
  // batch of failed integration jobs - has no person to name, so it is titled
  // with what happened rather than with an apology for a missing name.
  const title = groupTitle ?? item.subject ?? kindLabel;
  const ownSubject = groupTitle && item.subject !== groupTitle ? item.subject : null;

  const when = item.kind === 'overdue_follow_up' && item.at
    ? relativeDue(item.at, now, language).label
    : item.at
      ? compactMoment(item.at, now, language)
      : null;

  const detail = item.kind === 'deposit_outstanding' && item.detail
    ? label('depositStatus', item.detail)
    : item.kind === 'integration_failure' && item.detail
      ? t('today.failedJobs', { count: item.detail })
      : item.kind === 'reply' && item.detail
        ? channelLabel(item.detail)
        : item.kind === 'conflict' && item.detail
          ? t(`today.conflict.${item.detail}`)
          : item.kind === 'unmatched_inbound' && item.detail
            ? t('today.unknownSenders', { count: item.detail })
            : item.kind === 'client_follow_up_due' || item.kind === 'client_cold'
              ? null
              : item.detail;
  // An AI next action is shown as what it is: a suggestion, labelled, never
  // the reason the row exists.
  const suggestion = item.aiSuggestion
    ? t('today.aiSuggestion', { action: t(`today.aiAction.${item.aiSuggestion.action_type}`) })
    : null;

  const content = (
    <>
      <div className={continued ? 'title visually-hidden' : 'title'}>{title}</div>
      <div className="meta">
        {groupTitle || item.subject ? (
          <><span className={kindBadgeClass}>{kindLabel}</span>{' '}</>
        ) : null}
        {ownSubject ? <><span className="badge">{ownSubject}</span>{' '}</> : null}
        {detail ? <><span className="badge">{detail}</span>{' '}</> : null}
        {when ? <span className="today-when" title={item.at ? formatDateTime(item.at, language) : undefined}>{when}</span> : null}
      </div>
      {suggestion ? <div className="meta today-ai-suggestion">{suggestion}</div> : null}
    </>
  );

  if (!item.href || navigationPending) return <div className="row" aria-busy={navigationPending}>{content}</div>;

  return (
    <div className={['row today-attention-row', item.urgent ? 'is-urgent' : '', continued ? 'is-continued' : '', lead ? 'is-lead' : ''].filter(Boolean).join(' ')}>
      <Link to={item.href} className="today-attention-main has-verb">
        <div>{content}</div>
        <span className="today-verb">{todayVerb(item.kind, language)}</span>
      </Link>
      {canDismiss && item.acknowledgement ? (
        <button
          type="button"
          className="badge today-dismiss"
          aria-label={t('today.dismiss')}
          title={t('today.dismiss')}
          disabled={dismissing}
          onClick={() => onDismiss(item.acknowledgement!)}
        >
          ×
        </button>
      ) : <span className="today-no-dismiss" aria-hidden="true" />}
    </div>
  );
}

/**
 * "What changed since yesterday" and the two speed numbers, from the server
 * pulse. A source that could not be read is said out loud rather than shown
 * as nothing having happened.
 */
function PulseSummary({ pulse }: { pulse: TodayPulse }) {
  const { t } = useLanguage();
  if (pulse.artists.length === 0) return null;
  const sum = (pick: (a: TodayPulse['artists'][number]) => number) =>
    pulse.artists.reduce((total, artist) => total + (Number(pick(artist)) || 0), 0);
  const medians = pulse.artists
    .map((artist) => artist.median_first_reply_hours)
    .filter((value): value is number => typeof value === 'number');
  const gmailSnapshots = pulse.artists.map((artist) => artist.sources?.gmail_snapshot);
  const gmailNotice = gmailSnapshots.includes('unavailable') ? 'today.gmailUnavailable'
    : gmailSnapshots.includes('stale') ? 'today.gmailStale' : null;
  return (
    <div className="today-pulse-summary">
      <p className="meta">
        {t('today.sinceYesterday', {
          enquiries: sum((a) => a.changes.new_enquiries),
          messages: sum((a) => a.changes.inbound_messages),
          sessions: sum((a) => a.changes.sessions_booked),
          payments: sum((a) => a.changes.payments_received),
        })}
        {medians.length ? <>{' · '}{t('today.medianFirstReply', { hours: Math.max(...medians) })}</> : null}
      </p>
      {gmailNotice ? <p className="notice warn">{t(gmailNotice)}</p> : null}
    </div>
  );
}

/** Channel names are product names; they are the same in both languages. */
function channelLabel(channel: string): string {
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'instagram') return 'Instagram';
  return channel;
}

function sessionCountLabel(language: Language, count: number): string {
  if (language === 'en') return `${count} ${count === 1 ? 'session' : 'sessions'} today`;

  const lastTwo = count % 100;
  const last = count % 10;
  const noun = lastTwo >= 11 && lastTwo <= 14
    ? 'сеансов'
    : last === 1
      ? 'сеанс'
      : last >= 2 && last <= 4
        ? 'сеанса'
        : 'сеансов';
  return `сегодня ${count} ${noun}`;
}
