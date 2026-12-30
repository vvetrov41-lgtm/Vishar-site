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
import { isTransientFailure, noteFailure } from '../lib/session-recheck';
import { useTodayResource, useTodayView } from '../lib/today-resource';
import { todayNavigationStart, todayRequest, todayTiming } from '../lib/today-performance';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { formatDate, formatDateTime, relativeDue } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { can, canAccess } from '../lib/permissions';
import { Link, recalledScroll, useRouter } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { useArtistScope } from '../lib/artist-scope';
import { groupEmailThreads, type EmailThread } from '../lib/email-threads';
import { integrationAttentionItems, summariseToday, WAITING_ON_CLIENT_KINDS, type GmailAwaitingReply, type TodayItem } from '../lib/today-workspace';
import { WaitingOnClients } from '../components/WaitingOnClients';
import { HealingReviews } from '../components/HealingReviews';
import { TodayScheduledCheckins } from '../components/TodayScheduledCheckins';
import { VisitOutcomeCard } from '../components/VisitOutcomeCard';
import { pulseToTodayItems, type TodayPulse } from '../lib/today-pulse';
import { typeLabel } from './AppointmentsPage';
import { calendarSyncItems } from '../lib/today-calendar';
import { daysAgoIso } from '../lib/appointment-api';
import type { Appointment } from '../lib/appointment-api';
import type { ConversationSummary } from '../lib/communications-api';
import type { MonzoReconciliationCandidate } from '../lib/payment-api';
import type { Enquiry, FollowUp, Project } from '../lib/types';
import type { AttentionAcknowledgement, AttentionItemRef } from '../lib/attention-api';
import { integrationHealth, type IntegrationStatus } from '../lib/integration-health';
import { visibleIntegrationArtistIds } from '../lib/integration-visibility';
import { enquiryTargetsForToday } from '../lib/today-navigation';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';

interface TodayData {
  appointments: Appointment[];
  integrationStatuses: IntegrationStatus[] | null;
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
  emailUnavailable?: boolean;
  /** A source or the names could not be read; the rest is still shown. */
  partial: boolean;
}

interface TodaySupplementalData {
  projects: Project[];
  followUps: FollowUp[];
  candidates: MonzoReconciliationCandidate[];
  candidatesUnavailable?: boolean;
  failedJobCount: number;
  acknowledgements: AttentionAcknowledgement[];
  clientNames: Map<string, string>;
  partial: boolean;
}

const EMPTY_SUPPLEMENTAL_DATA: TodaySupplementalData = {
  projects: [],
  followUps: [],
  candidates: [],
  failedJobCount: 0,
  acknowledgements: [],
  clientNames: new Map(),
  partial: false,
};

/**
 * Reads several sources so that one failing does not take the others with it.
 * Only when every one of them failed is there nothing to show. A refusal among
 * the failures speaks for the lane: a timeout beside it must not keep old rows.
 */
function tolerantReads() {
  let failure: unknown = null;
  let answered = false;
  let gap = false;
  const note = (cause: unknown) => {
    noteFailure(cause);
    if (failure === null || isTransientFailure(failure)) failure = cause;
  };
  return {
    /** The failure of a source that has its own notice on screen. */
    note,
    async read<T>(request: Promise<T[]>): Promise<T[]> {
      try { const rows = await request; answered = true; return rows; }
      catch (cause) {
        note(cause);
        gap = true;
        return [];
      }
    },
    get partial() { return gap; },
    orThrow() { if (failure !== null && !answered) throw failure; },
  };
}

/** For an optional read: its loss is shown as a gap, but a refusal is still noticed. */
function unread(cause: unknown): null { noteFailure(cause); return null; }

export function DashboardPage() {
  const api = useApi();
  const { profile, memberships, checkinHost, checkinDue } = useSession();
  const { t, label, language } = useLanguage();
  const role = profile?.role;
  const { selectedArtistId, artists, loading: scopeLoading, error: scopeError } = useArtistScope();
  // Healing and review suggestions ask per artist; "all artists" asks each one.
  const healingArtistIds = selectedArtistId ? [selectedArtistId] : artists.map((artist) => artist.id);
  const mayManageReviews = can(role, 'manageFollowUps');
  const mayManageFinance = canAccess(role, 'manageFinance', memberships);
  const mayManageIntegrations = canAccess(role, 'manageIntegrations', memberships);
  const mayDismissAttention = can(role, 'manageNotifications');
  const mayViewEnquiries = can(role, 'viewEnquiries');
  const [dismissing, setDismissing] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [savedVisits, setSavedVisits] = useState<string[]>([]);

  // Every cache key includes the authenticated profile, capabilities, artist
  // and calendar day. Customer data stays in memory, never browser storage.
  const scopeKey = JSON.stringify([profile?.id, role, memberships, selectedArtistId, new Date().toDateString()]);
  const readyKey = scopeLoading ? null : scopeKey;
  // What the operator narrowed or unfolded is still so after a visit elsewhere.
  const [showAll, setShowAll] = useTodayView(api, scopeKey, 'show-all', false);
  const [group, setGroup] = useTodayView<TodayGroup | null>(api, scopeKey, 'group', null);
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
    api.getTodayPulse(selectedArtistId ?? undefined));
  const serverPulse = pulseState.data?.enabled ? pulseState.data : null;
  // The browser list is built only when the server has no list to give. Its
  // reads are heavy, and next to an enabled pulse nothing on screen uses them.
  const fallbackKey = !serverPulse && (pulseState.data || pulseState.error) ? readyKey : null;
  const scheduleState = useTodayResource<{ appointments: Appointment[]; clientNames: Map<string, string>; partial: boolean }>(
    api, readyKey, 'schedule', async () => {
      const appointments = can(role, 'viewSessions')
        ? await todayRequest('appointments', () => api.listAppointments({ artistId: selectedArtistId ?? undefined, from: daysAgoIso(90) })) : [];
      // Times without names still say when the day starts.
      const clients = await todayRequest('names', () => api.listClientsByIds(appointments.map((row) => row.client_id))).catch(unread);
      return { appointments, clientNames: new Map((clients ?? []).map((row) => [row.id, row.full_name])), partial: clients === null };
    }, undefined, (answer) => answer.partial);

  // These records enrich reply links and power the browser fallback. Their
  // errors cannot hide an enabled server pulse or a completed schedule.
  const coreState = useTodayResource<TodayCoreData>(api, readyKey, 'navigation', async () => {
    const artistId = selectedArtistId ?? undefined;
    const sources = tolerantReads();
    let emailUnavailable = false;
    const [enquiries, conversations, emailMessages] = await Promise.all([
      mayViewEnquiries ? sources.read(todayRequest('enquiries', () => api.listEnquiries({ artistId }))) : Promise.resolve([]),
      mayViewEnquiries ? sources.read(todayRequest('conversations', () => api.listConversations({ limit: 50 }))) : Promise.resolve([]),
      mayViewEnquiries ? todayRequest('email', () => api.listEmailMessages({ artistId, limit: 200 })).catch((cause: unknown) => { sources.note(cause); emailUnavailable = true; return []; }) : Promise.resolve([]),
    ]);
    sources.orThrow();

    const emailThreads = groupEmailThreads(emailMessages);

    // Resolve only names needed by the critical path. Project/follow-up-only
    // clients are resolved in the supplemental lane and merged later.
    const clients = await todayRequest('names', () => api.listClientsByIds([
      ...enquiries.map((enquiry) => enquiry.client_id),
      ...emailThreads.map((thread) => thread.client_id ?? ''),
    ])).catch(unread);

    return {
      enquiries,
      conversations,
      emailThreads,
      emailUnavailable,
      partial: sources.partial || clients === null,
      clientNames: new Map((clients ?? []).map((entry) => [entry.id, entry.full_name])),
    };
  }, undefined, (answer) => answer.partial || Boolean(answer.emailUnavailable));

  // The same people, and below the same rows, as the Integrations page.
  const integrationState = useTodayResource<IntegrationStatus[]>(api, readyKey, 'integrations', async () =>
    mayManageIntegrations ? api.listIntegrationStatus() : []);

  const supplementalState = useTodayResource<TodaySupplementalData>(api, fallbackKey, 'supplemental', async () => {
    const sources = tolerantReads();
    const artistId = selectedArtistId ?? undefined;

    let candidatesUnavailable = false;
    const candidatesPromise: Promise<MonzoReconciliationCandidate[]> = mayManageFinance
      ? (async () => {
        const artistIds = selectedArtistId
          ? [selectedArtistId]
          // Already read for the artist switcher, unless that read failed.
          : (scopeError ? (await api.listAccessibleArtists()).filter((artist) => artist.is_active) : artists).map((artist) => artist.id);
        // The database refuses artists whose finance this person cannot see;
        // asking for them would make an expected refusal look like a failure.
        const readable = role === 'owner' ? artistIds : artistIds.filter((id) => memberships.some(
          (membership) => membership.artist_id === id && membership.is_active
            && (membership.can_view_finance || membership.can_manage_finance)));
        return (await Promise.all(
          readable.map((id) => api.listMonzoReconciliationCandidates(id).catch((cause: unknown) => {
            sources.note(cause);
            candidatesUnavailable = true;
            return [];
          })),
        )).flat();
      })().catch((cause: unknown) => { sources.note(cause); candidatesUnavailable = true; return []; })
      : Promise.resolve([]);

    const [projects, followUps, failedJobs, acknowledgements, candidates] = await Promise.all([
      can(role, 'viewProjects') ? sources.read(api.listProjects(undefined, artistId)) : Promise.resolve([]),
      can(role, 'viewFollowUps') ? sources.read(api.listFollowUps({ open: true, artistId })) : Promise.resolve([]),
      can(role, 'viewIntegrationJobs') ? sources.read(api.listFailedJobs(artistId)) : Promise.resolve([]),
      can(role, 'viewNotifications')
        ? api.listAttentionAcknowledgements(artistId).catch((cause: unknown) => { sources.note(cause); return []; })
        : Promise.resolve([]),
      candidatesPromise,
    ]);
    sources.orThrow();

    const clients = await api.listClientsByIds([
      ...projects.map((project) => project.client_id),
      ...followUps.map((followUp) => followUp.client_id ?? ''),
    ]).catch(unread);

    return {
      projects,
      followUps,
      candidates,
      candidatesUnavailable,
      failedJobCount: failedJobs.length,
      acknowledgements,
      partial: sources.partial || clients === null,
      clientNames: new Map((clients ?? []).map((entry) => [entry.id, entry.full_name])),
    };
  }, undefined, (answer) => answer.partial || Boolean(answer.candidatesUnavailable));

  // `failed` is part of the cached value, so the warning survives a revalidation.
  const gmailState = useTodayResource<{ items: GmailAwaitingReply[]; failed: boolean }>(api, fallbackKey, 'gmail', async () => {
    if (!mayViewEnquiries) return { items: [], failed: false };
    return api.listGmailMetadataSnapshots(selectedArtistId ?? undefined)
      .then((snapshots) => ({ failed: false, items: snapshots.map((entry) => ({
        artist_id: entry.artist_id, client_id: entry.client_id, client_name: null,
        subject: entry.subject, last_message_at: entry.last_message_at, direction: entry.direction,
      })) })).catch((cause: unknown) => { noteFailure(cause); return { items: [], failed: true }; });
  }, undefined, (answer) => answer.failed);

  const fallbackReady = fallbackKey !== null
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
  // A lane that failed or came back incomplete is read again; the others only
  // if they are out of date. A request already on its way is never repeated.
  const reload = () => {
    for (const [state, incomplete] of [
      [pulseState, false], [scheduleState, scheduleState.data?.partial],
      [coreState, coreState.data?.partial || coreState.data?.emailUnavailable],
      [integrationState, false],
      [supplementalState, supplementalState.data?.partial || supplementalState.data?.candidatesUnavailable],
      [gmailState, gmailState.data?.failed],
    ] as const) void (!state.loading && (state.error || incomplete) ? state.reload() : state.refresh());
  };
  // Coming back to the browser tab updates what is on screen in place: each lane
  // in use at most once, and only if it is out of date, failed or incomplete.
  useAppointmentResponseRefresh(() => {
    for (const state of [pulseState, scheduleState, coreState, integrationState, supplementalState, gmailState]) void state.refresh();
  });
  // "Today" in the menu opens a new history entry, which the router starts at
  // the top. The same content is already here, so the operator's place is too.
  const { fullPath, search } = useRouter();
  const returning = useRef(pulseState.data !== null || scheduleState.data !== null);
  useEffect(() => {
    const y = returning.current && search.get('waiting') !== '1' ? recalledScroll(fullPath) : null;
    if (!y) return undefined;
    const frame = requestAnimationFrame(() => window.scrollTo({ top: y, left: 0, behavior: 'auto' }));
    return () => cancelAnimationFrame(frame);
    // Once per visit: later changes must not move the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const coreData = coreState.data;
  const supplementalData = supplementalState.data ?? EMPTY_SUPPLEMENTAL_DATA;
  const data: TodayData = {
    appointments: scheduleState.data?.appointments ?? [],
    enquiries: coreData?.enquiries ?? [],
    conversations: coreData?.conversations ?? [],
    emailThreads: coreData?.emailThreads ?? [],
    ...supplementalData,
    // Null when the status could not be read, which must not look like health.
    integrationStatuses: integrationState.data ?? (integrationState.error ? null : []),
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
  const gmailAwaitingReply = gmailState.data?.items ?? [];

  const visibleIntegrationArtists = visibleIntegrationArtistIds(profile, artists, memberships);
  const integrationStatuses = (data.integrationStatuses ?? []).filter(
    (status) => status.owner_kind !== 'artist' || visibleIntegrationArtists.has(status.owner_id));
  const integrationStatusUnavailable = mayManageIntegrations
    && Boolean(integrationState.error);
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
    integrationStatuses,
    artistId: selectedArtistId ?? null,
    clientName: (clientId) => data.clientNames.get(clientId) ?? null,
  });
  // One engine for Today and Telegram once the server pulse is switched on.
  // The schedule below still comes from the appointments read here.
  const triage = enquiryTargetsForToday(
    serverPulse
      // Authorised integration status is added beside the server rows, never merged into them:
      // the server's integration_failure counts failed jobs, integration_attention means a grant needs action.
      ? [...pulseToTodayItems(serverPulse), ...integrationAttentionItems(integrationStatuses, selectedArtistId ?? null)]
      : fallbackReady ? snapshot.needsYou : [],
    data.enquiries,
    conversations,
    data.emailThreads,
  );
  // Clients the studio waits on are not waiting on anyone here: they get their
  // own folded block below the schedule, so they never push urgent work down.
  // Visit outcomes are their own block of interactive cards, never mixed into
  // the urgent list: a missing outcome is ordinary work, not a CRM fault.
  const visitOutcomes = triage.filter((item) => item.kind === 'visit_outcome');
  // Calendar rows come from the schedule, not from either triage engine.
  const needsYou = [
    ...triage.filter((item) => !WAITING_ON_CLIENT_KINDS.includes(item.kind) && item.kind !== 'visit_outcome'),
    ...calendarSyncItems(data.appointments, { now, language, clientName: (clientId) => data.clientNames.get(clientId) ?? null }),
  ];
  // Everything is shown until the operator narrows it, and the filter lets go
  // by itself once its last row is dealt with, so no row can stay hidden.
  const groupCounts = countTodayGroups(needsYou);
  const showGroups = needsYou.length > 4 && TODAY_GROUPS.filter((value) => groupCounts[value] > 0).length > 1;
  const activeGroup = showGroups && group && groupCounts[group] > 0 ? group : null;
  const shownNeedsYou = gatherByClient(activeGroup ? needsYou.filter((item) => todayGroupFor(item.kind) === activeGroup) : needsYou);
  const waitingOnClients = triage.filter((item) => WAITING_ON_CLIENT_KINDS.includes(item.kind));

  // Saying nothing needs attention is a claim about every source this person
  // may read, so it waits for all of them and is withheld if any failed.
  // Old or missing Gmail data is a gap only while the mailbox is in use: enabled,
  // or waiting for someone to reconnect it. One switched off on purpose is not a
  // source. A stale snapshot with no status to explain it stays a gap, and so does
  // anything behind a status read this person lacks or that failed.
  const gmailSources = (serverPulse?.artists ?? []).flatMap((artist) => {
    const source = artist.sources?.gmail_snapshot;
    if (!mayManageIntegrations || data.integrationStatuses === null) return [{ source, gap: source !== 'fresh' }];
    const mailboxes = data.integrationStatuses.filter((status) => status.integration_type === 'email'
      && status.owner_kind === 'artist' && status.owner_id === artist.artist_id);
    const inUse = mailboxes.some((status) => status.is_enabled || integrationHealth(status) === 'needs_attention');
    if (mailboxes.length > 0 && !inUse) return [];
    return [{ source, gap: source === 'stale' || (source === 'unavailable' && inUse) }];
  });
  const pulseGmailGap = !gmailSources.some((entry) => entry.gap) ? null
    : gmailSources.some((entry) => entry.source === 'unavailable') ? 'today.gmailUnavailable' : 'today.gmailStale';
  const attentionPending = scopeLoading
    || (!scheduleState.data && !scheduleState.error)
    || (mayManageIntegrations && !integrationState.data && !integrationState.error)
    || (!serverPulse && (!fallbackReady || (!gmailState.data && !gmailState.error)));
  const attentionIncomplete = Boolean(scopeError) || integrationStatusUnavailable || Boolean(scheduleState.error)
    || Boolean(pulseState.error)
    || (serverPulse
      ? pulseGmailGap !== null
      : Boolean(coreState.error || supplementalState.error || coreData?.partial || supplementalData.partial
        || supplementalData.candidatesUnavailable || coreData?.emailUnavailable
        || gmailState.data?.failed || gmailState.error));

  // A failed refresh leaves the previous answer up, and says how old it is.
  const outdated = [pulseState, scheduleState, ...(serverPulse ? [] : [coreState, supplementalState, gmailState])].filter((state) => state.data && state.error);
  const staleSince = outdated.length ? Math.min(...outdated.map((state) => state.updatedAt)) : null;
  // The server list failing is not an error yet: the browser list replaces it.
  const fallbackError = [coreState, supplementalState, scheduleState].find((state) => state.error && !state.data && !state.loading)?.error ?? null;
  // An enabled server pulse is complete by itself; the lanes beside it only enrich links.
  const listPartial = !serverPulse && fallbackReady && Boolean(coreData?.partial || supplementalData.partial);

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
      navigationPending={!coreData && !coreState.error && ['reply', 'email_send_failed', 'email_draft_to_approve'].includes(item.kind)}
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

      {staleSince ? (
        <p className="notice warn" role="status">
          {t('today.refreshFailed', { time: compactMoment(new Date(staleSince).toISOString(), now, language) })}{' '}
          <button type="button" className="badge" onClick={reload}>{t('common.tryAgain')}</button>
        </p>
      ) : null}

      {scheduleState.data?.partial ? (
        <p className="notice warn" role="status">
          {t('today.schedulePartial')}{' '}
          <button type="button" className="badge" onClick={reload}>{t('common.tryAgain')}</button>
        </p>
      ) : null}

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
        {serverPulse ? <PulseSummary pulse={serverPulse} gmailNotice={pulseGmailGap} /> : null}
        {serverPulse && coreState.error ? <ErrorState message={coreState.error} onRetry={() => { void coreState.reload(); }} /> : null}
        {/* The server pulse carries its own Gmail notice. */}
        {!serverPulse && (coreData?.emailUnavailable || gmailState.data?.failed)
          ? <p className="notice warn" role="alert">{t('today.messagesUnknown')}</p> : null}
        {integrationStatusUnavailable ? <p className="notice warn" role="alert">{t('today.integrationsUnknown')}</p> : null}
        {listPartial && needsYou.length > 0 ? <p className="notice warn" role="status">{t('today.partial')}</p> : null}
        {!serverPulse && !fallbackReady ? (
          fallbackError ? <ErrorState message={fallbackError} onRetry={reload} /> :
            <LoadingState label={t('today.loading')} />
        ) : needsYou.length === 0 ? (
          attentionPending ? <LoadingState label={t('today.loading')} />
            : attentionIncomplete ? (
              <>
                <p className="notice warn" role="status">{t('today.incomplete')}</p>
                <button type="button" className="button" onClick={reload}>{t('common.tryAgain')}</button>
              </>
            ) : <EmptyState compact title={t('today.allClear')} hint={t('today.allClearHint')} />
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
                scope={scopeKey}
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
        name="schedule" scope={scopeKey}
        fixed={!scheduleState.data || snapshot.today.length === 0}
        hint={scheduleState.data && snapshot.today.length > 0
          ? confirmedLabel(language, snapshot.today.filter((row) => appointmentAttendanceState(row, now.getTime()) === 'client_confirmed').length, snapshot.today.length)
          : ''}
      >
        {!scheduleState.data ? (
          scheduleState.error && !scheduleState.loading ? <ErrorState message={scheduleState.error} onRetry={() => { void scheduleState.reload(); }} />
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

      {import.meta.env.VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED==='true' && !scopeLoading && profile?.id && checkinHost && checkinDue ? (
        <TodayScheduledCheckins actorId={profile.id} artists={artists.filter(artist=>!selectedArtistId||artist.id===selectedArtistId)}
          reader={checkinDue} factory={checkinHost} language={language}
          clientNamesBySession={new Map(data.appointments.flatMap(appointment=>{
            const name=data.clientNames.get(appointment.client_id);return name?[[appointment.id,name] as const]:[];
          }))}/>
      ):null}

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
          name="ahead" scope={scopeKey}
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
function ScheduleFold({ name, scope, title, hint, fixed = false, children }: {
  name: string;
  scope: string;
  title: string;
  hint: string;
  /** Loading, a failed read or an empty day is shown, not folded away. */
  fixed?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useTodayView(useApi(), scope, `fold-${name}`, false);
  return (
    <section className="card today-fold">
      <details open={fixed || open || undefined} onToggle={(event) => { if (!fixed) setOpen(event.currentTarget.open); }}>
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

function NeedsYouGroup({ rows, scope, title, first, render }: {
  rows: TodayItem[];
  scope: string;
  /** Who the block is about. A single row keeps its own title. */
  title: string;
  first: boolean;
  render: (item: TodayItem, options: RowOptions) => ReactNode;
}) {
  const { language } = useLanguage();
  const [open, setOpen] = useTodayView(useApi(), scope, `client-${rows[0]!.clientId ?? rows[0]!.key}`, false);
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
function PulseSummary({ pulse, gmailNotice }: {
  pulse: TodayPulse;
  gmailNotice: 'today.gmailStale' | 'today.gmailUnavailable' | null;
}) {
  const { t } = useLanguage();
  if (pulse.artists.length === 0) return null;
  const sum = (pick: (a: TodayPulse['artists'][number]) => number) =>
    pulse.artists.reduce((total, artist) => total + (Number(pick(artist)) || 0), 0);
  const medians = pulse.artists
    .map((artist) => artist.median_first_reply_hours)
    .filter((value): value is number => typeof value === 'number');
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
