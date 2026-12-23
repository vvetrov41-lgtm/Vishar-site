// The client workspace.
//
// This is the screen the CRM exists for. An operator opening a client is asking
// a fixed set of questions — who is this, what do they want, what stage are we
// at, when did we last speak, has the deposit been paid, what is booked, what do
// I do next — and the answers used to be spread across four other screens
// because the database keeps them in four other tables.
//
// The page still reads exactly the records the operator is allowed to read; the
// joins happen here rather than in the operator's head. `summariseClientWorkspace`
// owns the reasoning and is tested separately, so what this file does is fetch,
// order and render.

import { isBlockingDetailLoad } from '../lib/detail-loading';
import { appointmentDisplayStatus } from '../lib/appointment-display-status';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';
import { useEffect, useLayoutEffect, useState } from 'react';
import { ManagedScheduledCheckin } from '../components/ManagedScheduledCheckin';
import type {CheckinHostFactory} from '../lib/scheduled-checkin-controller';
import { ArtistRelationship } from '../components/ArtistRelationship';
import { ClientEmailFact } from '../components/ClientEmailFact';
import { ClientEditPanel } from '../components/ClientEditPanel';
import { ClientProjectCreatePanel } from '../components/ClientProjectCreatePanel';
import {
  ClientMobileTabPanel,
  ClientMobileTabs,
  type ClientMobileTab,
} from '../components/ClientMobileTabs';
import { useAsync } from '../components/AsyncData';
import { InternalNoteComposer, InternalNotesList } from '../components/InternalNotes';
import { visitOutcomeLabel } from '../components/VisitOutcomeCard';
import type { ClientVisitOutcome } from '../lib/visit-outcome-api';
import { DetailBackLink } from '../components/DetailContext';
import { BookingDisclosure } from '../components/BookingDisclosure';
import { SessionDepositFact } from '../components/SessionDepositFact';
import { BookingPanel } from '../components/BookingPanel';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { useArtistScope } from '../lib/artist-scope';
import { can } from '../lib/permissions';
import {
  summariseClientWorkspace,
  conversationAwaitsReply,
  type ClientWorkspaceSnapshot,
} from '../lib/client-workspace';
import { formatDate, formatDateTime, localiseKnownValue, relativeDue } from '../lib/format';
import { createGmailClientHistoryCache } from '../lib/gmail-client-cache';
import type { LiveGmailClientHistory } from '../lib/email-api';
import type { Api } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import { formatPhoneForDisplay } from '../lib/phone';
import { Link } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { typeLabel } from './AppointmentsPage';
import type { Appointment } from '../lib/appointment-api';
import type { ClientConversation, ConversationMessage } from '../lib/communications-api';
import { enquiryHeadline } from '../lib/enquiry-summary';
import type {
  Client,
  ClientArtistLink,
  ClientPrivacyAcknowledgement,
  Enquiry,
  FollowUp,
  InternalNote,
  Project,
} from '../lib/types';

interface ClientData {
  client: Client | null;
  enquiries: Enquiry[];
  projects: Project[];
  notes: InternalNote[];
  appointments: Appointment[];
  followUps: FollowUp[];
  conversations: ClientConversation[];
  latestMessages: ConversationMessage[];
  artistLinks: ClientArtistLink[];
  privacyAcknowledgements: ClientPrivacyAcknowledgement[];
}

const CHANNEL_LABELS: Record<'en' | 'ru', Record<ClientConversation['channel'], string>> = {
  en: { whatsapp: 'WhatsApp', instagram: 'Instagram' },
  ru: { whatsapp: 'WhatsApp', instagram: 'Instagram' },
};

export function ClientDetailPage({ clientId }: { clientId: string }) {
  const { selectedArtistId, artists } = useArtistScope();
  const api = useApi();
  const { profile, checkinHost } = useSession();
  const { t, language } = useLanguage();
  const role = profile?.role;
  const [mobileTab, setMobileTab] = useState<ClientMobileTab>('work');

  const { data, loading, error, reload } = useAsync<ClientData>(async () => {
    const client = await api.getClient(clientId);
    if (!client) {
      return {
        client: null,
        enquiries: [],
        projects: [],
        notes: [],
        appointments: [],
        followUps: [],
        conversations: [],
        latestMessages: [],
        artistLinks: [],
        privacyAcknowledgements: [],
      };
    }

    // Each read is asked for only when the role could plausibly be allowed it.
    // The database still decides: a permitted request can legitimately return
    // nothing, and that is not an error.
    const [
      enquiries, projects, notes, appointments, followUps, conversations,
      artistLinks, privacyAcknowledgements,
    ] = await Promise.all([
      api.listEnquiries({ clientId, includeArchived: true }),
      api.listProjects(clientId, undefined, true),
      can(role, 'viewNotes') ? api.listNotes({ clientId }) : Promise.resolve([]),
      can(role, 'viewSessions') ? api.listAppointments({ clientId }) : Promise.resolve([]),
      can(role, 'viewFollowUps') ? api.listFollowUps({ clientId }) : Promise.resolve([]),
      can(role, 'viewEnquiries') ? api.listConversationsForClient(clientId) : Promise.resolve([]),
      api.listClientArtistLinks(clientId),
      api.listClientPrivacyAcknowledgements(clientId),
    ]);

    // Only the most recent thread is expanded. "What did we last say?" is
    // answered by a handful of messages, not by pulling every conversation.
    const newest = [...conversations]
      .sort((left, right) => timeOf(right.last_message_at) - timeOf(left.last_message_at))[0] ?? null;
    const latestMessages = newest ? await api.listMessages(newest.id) : [];

    return {
      client, enquiries, projects, notes, appointments, followUps, conversations, latestMessages,
      artistLinks, privacyAcknowledgements,
    };
  }, [api, clientId, role]);

  useAppointmentResponseRefresh(reload);

  if (isBlockingDetailLoad(loading, data?.client?.id, clientId)) return <LoadingState label={t('client.loading')} />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data?.client) return <EmptyState title={t('client.notFound')} />;

  const {
    client, enquiries, projects, notes, appointments, followUps, conversations, latestMessages,
    artistLinks, privacyAcknowledgements,
  } = data;
  const snapshot = summariseClientWorkspace({
    clientId,
    enquiries,
    projects,
    appointments,
    followUps,
    conversations,
    now: new Date(),
  });

  // A card created from a conversation has no enquiry or project yet; its
  // direct link and conversations still say which artist it belongs to.
  const artistIds = Array.from(new Set([
    ...enquiries.map((enquiry) => enquiry.artist_id),
    ...projects.map((project) => project.artist_id),
    ...artistLinks.map((link) => link.artist_id),
    ...conversations.map((conversation) => conversation.artist_id),
  ]));
  // One artist in this client's work means no choice to make. More than one,
  // or none, and the scope selector decides - the same control every other
  // artist-scoped screen uses.
  const bookingArtistId = artistIds.length === 1 ? artistIds[0] : selectedArtistId;
  const emailArtists = artists.filter((artist) => artistIds.includes(artist.id)
    && (!selectedArtistId || artist.id === selectedArtistId));
  const openMessages = () => {
    setMobileTab('messages');
    window.requestAnimationFrame(() => {
      document.getElementById('client-email-history')?.scrollIntoView?.({ block: 'start' });
    });
  };

  return (
    <>
      <DetailBackLink to="/clients" sectionLabel={t('nav.clients')} />

      <ClientStatusHeader
        client={client}
        snapshot={snapshot}
        artistIds={artistIds}
        emailArtists={emailArtists}
        onOpenMessages={openMessages}
      />

      <ClientMobileTabs active={mobileTab} onChange={setMobileTab} />

      <ClientMobileTabPanel tab="work" active={mobileTab}>
        <NextActionCard snapshot={snapshot} />

        {!client.archived_at && can(role, 'manageProjects') ? (
          <ClientProjectCreatePanel
            key={`${clientId}:${bookingArtistId ?? ''}`}
            clientId={clientId}
            artistId={bookingArtistId}
            language={language}
            api={api}
          />
        ) : null}

        <WorkSection enquiries={enquiries} projects={projects} snapshot={snapshot} />

        {can(role, 'viewSessions') ? (
          <BookingsSection appointments={appointments} />
        ) : null}

        {import.meta.env.VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED==='true' && !loading && mobileTab==='work'
          && can(role,'viewSessions') && profile?.id && checkinHost ? (
          <ClientCheckinSection key={JSON.stringify([profile.id,clientId,selectedArtistId])}
            actorId={profile.id} clientId={clientId} selectedArtistId={selectedArtistId}
            appointments={appointments} factory={checkinHost}/>
        ):null}

        {/* Booking starts where the operator realises they need it. The artist
            comes from the client's own work when it is unambiguous, and from the
            scope selector otherwise - never from a free-text field, because the
            artist decides the whole schedule. */}
        {!client.archived_at && can(role, 'manageSessions') ? (
          <BookingDisclosure>
            <BookingPanel
              artistId={bookingArtistId}
              clientId={clientId}
              clientName={client.full_name}
              /* Tattoo work belongs to a project, and the database refuses one
                 without. This screen already holds the client's projects and
                 enquiries, so it offers them rather than sending an operator to
                 another page to find out which. */
              projectOptions={projects.filter((project) => !project.archived_at).map((project) => ({
                id: project.id,
                label: project.title,
                enquiryId: project.enquiry_id,
              }))}
              enquiryOptions={enquiries.filter((enquiry) => !enquiry.archived_at).map((enquiry) => ({
                id: enquiry.id,
                label: enquiry.reference_number,
              }))}
              onBooked={() => reload()}
            />
          </BookingDisclosure>
        ) : null}

        {can(role, 'viewFollowUps') ? (
          <FollowUpsSection followUps={snapshot.openFollowUps} clientId={clientId} />
        ) : null}
      </ClientMobileTabPanel>

      <ClientMobileTabPanel tab="messages" active={mobileTab}>
        {can(role, 'viewEnquiries') ? (
          <>
            <MessagesSection conversations={conversations} messages={latestMessages} />
            <GmailMessagesSection api={api} clientId={clientId} />
          </>
        ) : null}
      </ClientMobileTabPanel>

      <ClientMobileTabPanel tab="history" active={mobileTab}>
        {can(role, 'viewSessions') ? (
          <PastBookingsMobileSection appointments={appointments} />
        ) : null}

        {can(role, 'viewNotes') ? (
          <Section title={t('client.notes')}>
            {can(role, 'createNotes') ? (
              <InternalNoteComposer
                key={clientId}
                id="client-note-body"
                failureKey="client.actionFailed"
                onSave={async (body) => {
                  await api.createNote(body, { clientId });
                  reload();
                }}
              />
            ) : null}
            <InternalNotesList notes={notes} emptyTitle={t('client.noNotes')} />
          </Section>
        ) : null}
      </ClientMobileTabPanel>

      <ClientMobileTabPanel tab="details" active={mobileTab}>
        {/* On desktop this remains the same collapsed reference block. On a
            phone, choosing Details opens it immediately instead of asking for
            another tap after choosing the tab. */}
        <section className="card">
          <details
            className="submitted-snapshot"
            open={mobileTab === 'details' ? true : undefined}
            style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}
          >
            <summary>{t('clientWorkspace.details')}</summary>
            <dl className="definition">
              <dt>{t('enquiry.email')}</dt><dd>{client.email ?? '—'}</dd>
              <dt>{t('enquiry.phone')}</dt><dd>{formatPhoneForDisplay(client.phone) ?? '—'}</dd>
              <dt>{t('enquiry.instagram')}</dt><dd>{client.instagram ?? '—'}</dd>
              <dt>{t('enquiry.prefers')}</dt><dd>{localiseKnownValue(client.preferred_contact, language)}</dd>
              <dt>{t('enquiry.travellingFrom')}</dt><dd>{client.travelling_from ?? '—'}</dd>
              <dt>{t('artistScope.label')}</dt>
              <dd><ArtistRelationship artistIds={artistIds} showEmpty /></dd>
              <dt>{t('client.firstSeen')}</dt><dd>{formatDate(client.created_at, language)}</dd>
              <dt>{t('client.privacy')}</dt>
              <dd>
                <ClientPrivacyStatus
                  api={api}
                  artistId={bookingArtistId && artistIds.includes(bookingArtistId) ? bookingArtistId : null}
                  acknowledgements={privacyAcknowledgements}
                  mayRecord={can(role, 'editClient')}
                  onRecord={async () => {
                    if (!bookingArtistId) return;
                    await api.recordClientPrivacyAcknowledgement(clientId, bookingArtistId);
                    reload();
                  }}
                />
              </dd>
            </dl>
            <ClientEditPanel client={client} role={role} api={api} language={language} onSaved={reload} />
            <p className="notice" style={{ marginTop: 12 }}>{t('client.mergeNotice')}</p>
          </details>
        </section>
      </ClientMobileTabPanel>
    </>
  );
}

/**
 * Staff-confirmed privacy acknowledgement on the card itself. Recording it is
 * an explicit operator action, stamped with the current time; an earlier
 * acknowledgement is shown as it was and never replaced. Only the artist's
 * current notice counts as recorded, so a new notice version can be added.
 */
function ClientPrivacyStatus({
  api, artistId, acknowledgements, mayRecord, onRecord,
}: {
  api: Api;
  artistId: string | null;
  acknowledgements: ClientPrivacyAcknowledgement[];
  mayRecord: boolean;
  onRecord: () => Promise<void>;
}) {
  const { t, language } = useLanguage();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Undefined while loading, null when the lookup failed.
  const [currentVersion, setCurrentVersion] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let active = true;
    setCurrentVersion(undefined);
    if (artistId) {
      api.getPrivacyNoticeVersion(artistId)
        .then((version) => { if (active) setCurrentVersion(version); })
        .catch(() => { if (active) setCurrentVersion(null); });
    }
    return () => { active = false; };
  }, [api, artistId]);

  const forArtist = artistId
    ? acknowledgements.filter((row) => row.artist_id === artistId)
    : acknowledgements;
  const current = forArtist.find((row) => row.privacy_notice_version === currentVersion) ?? null;
  const latest = forArtist[forArtist.length - 1] ?? null;

  // Without one of the client's own artists there is no notice to check.
  if (!artistId) {
    return <>{latest ? t('client.privacyRecorded', { date: formatDateTime(latest.acknowledged_at, language) }) : t('client.privacyMissing')}</>;
  }
  if (currentVersion === undefined) return <>…</>;
  if (currentVersion === null) {
    return <p className="notice warn" role="alert">{t('client.privacyCheckFailed')}</p>;
  }
  if (current) {
    return <>{t('client.privacyRecorded', { date: formatDateTime(current.acknowledged_at, language) })}</>;
  }
  return (
    <>
      {latest
        ? t('client.privacyOutdated', { date: formatDateTime(latest.acknowledged_at, language) })
        : t('client.privacyMissing')}
      {mayRecord ? (
        <div className="actions">
          <button
            type="button" disabled={busy}
            onClick={async () => {
              setBusy(true);
              setFailure(null);
              try {
                await onRecord();
              } catch (cause) {
                setFailure(cause instanceof Error ? cause.message : t('client.actionFailed'));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('client.recordPrivacy')}
          </button>
        </div>
      ) : null}
      {failure ? <p className="notice warn" role="alert">{failure}</p> : null}
    </>
  );
}

/**
 * Identity and state in one block: who they are, then the four facts that decide
 * what happens next. Every value is a link to the record it came from.
 */
function ClientStatusHeader({
  client,
  snapshot,
  artistIds,
  emailArtists,
  onOpenMessages,
}: {
  client: Client;
  snapshot: ClientWorkspaceSnapshot;
  artistIds: string[];
  emailArtists: { id: string; display_name: string }[];
  onOpenMessages: () => void;
}) {
  const { t, label, language } = useLanguage();
  const phone = formatPhoneForDisplay(client.phone);
  const instagramHandle = (client.instagram ?? '').replace(/^@/, '').trim();
  const contactLinks = [
    phone && client.phone ? { href: `tel:${client.phone.replace(/[^\d+]/g, '')}`, label: phone, external: false } : null,
    client.email ? { href: `mailto:${client.email}`, label: client.email, external: false } : null,
    instagramHandle
      ? { href: `https://instagram.com/${encodeURIComponent(instagramHandle)}`, label: `@${instagramHandle}`, external: true }
      : null,
  ].filter((link): link is { href: string; label: string; external: boolean } => link !== null);
  const next = snapshot.nextAppointment;
  const deposit = snapshot.depositProject;
  const conversation = snapshot.latestConversation;
  const replyConversation = snapshot.replyConversation;
  const overdue = snapshot.overdueFollowUps.length;
  const open = snapshot.openFollowUps.length;

  return (
    <section className="card client-workspace-header" aria-label={t('clientWorkspace.rightNow')}>
      <h2 className="client-workspace-name">{client.full_name}</h2>
      {/* One tap to call, write or open the profile. */}
      <p className="client-workspace-contact">
        {contactLinks.length === 0 ? '—' : contactLinks.map((link, index) => (
          <span key={link.href}>
            {index > 0 ? ' · ' : null}
            <a href={link.href} {...(link.external ? { target: '_blank', rel: 'noreferrer' } : {})}>{link.label}</a>
          </span>
        ))}
      </p>
      <div className="client-workspace-artists">
        <ArtistRelationship artistIds={artistIds} showEmpty />
      </div>

      <dl className="client-workspace-state">
        <div>
          <dt>{t('clientWorkspace.nextBooking')}</dt>
          <dd>
            {next ? (
              <Link to={`/appointments/${next.id}`} className="client-workspace-fact">
                {formatDateTime(next.start_at, language)} · {typeLabel(next.appointment_type, language)}
                {' '}
                <span className="badge">
                  {appointmentDisplayStatus(next, language, label('sessionStatus', next.status))}
                </span>
              </Link>
            ) : (
              <span className="client-workspace-fact muted">{t('clientWorkspace.noBooking')}</span>
            )}
          </dd>
        </div>

        <div>
          <dt>{t('clientWorkspace.deposit')}</dt>
          <dd>
            {deposit ? (
              <Link to={`/projects/${deposit.id}`} className="client-workspace-fact">
                <span className={depositTone(deposit.deposit_status)}>
                  {label('depositStatus', deposit.deposit_status)}
                </span>
                {' '}{deposit.title}
              </Link>
            ) : (
              <span className="client-workspace-fact muted">{t('clientWorkspace.noDeposit')}</span>
            )}
          </dd>
        </div>

        {next ? <SessionDepositFact appointment={next} /> : null}

        <div>
          <dt>{language === 'ru' ? 'Последнее сообщение (WhatsApp / Instagram)' : 'Last WhatsApp / Instagram message'}</dt>
          <dd>
            {conversation ? (
              <Link to={`/inbox/${conversation.id}`} className="client-workspace-fact">
                {formatDateTime(conversation.last_message_at, language)}
                {' '}
                <span className="badge">{CHANNEL_LABELS[language][conversation.channel]}</span>
                {conversationAwaitsReply(conversation) ? (
                  <> <span className="badge warn">{t('clientWorkspace.awaitingReply')}</span></>
                ) : null}
              </Link>
            ) : (
              <span className="client-workspace-fact muted">{language === 'ru' ? 'Нет сообщений WhatsApp / Instagram' : 'No WhatsApp / Instagram messages'}</span>
            )}
          </dd>
        </div>

        {replyConversation && replyConversation.id !== conversation?.id ? (
          <div>
            <dt>{t('clientWorkspace.awaitingReply')}</dt>
            <dd>
              <Link to={`/inbox/${replyConversation.id}`} className="client-workspace-fact">
                {formatDateTime(replyConversation.last_message_at, language)}{' '}
                <span className="badge warn">{CHANNEL_LABELS[language][replyConversation.channel]}</span>
              </Link>
            </dd>
          </div>
        ) : null}

        {emailArtists.map((artist) => (
          <ClientEmailFact key={artist.id} artistId={artist.id} clientId={client.id}
            artistName={artist.display_name} onOpenMessages={onOpenMessages} />
        ))}

        <div>
          <dt>{t('clientWorkspace.followUps')}</dt>
          <dd>
            <span className="client-workspace-fact">
              {open === 0 ? (
                <span className="muted">{t('clientWorkspace.followUpsNone')}</span>
              ) : (
                <>
                  {overdue > 0 ? (
                    <span className="badge danger">
                      {t('clientWorkspace.followUpsOverdue', { count: overdue })}
                    </span>
                  ) : null}
                  {overdue > 0 ? ' ' : null}
                  <span className="badge">{t('clientWorkspace.followUpsOpen', { count: open })}</span>
                </>
              )}
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}

/**
 * One recommended action. Not a row of equal-weight buttons: the point is that
 * the CRM has already read the state and has an opinion about what comes next.
 */
function NextActionCard({ snapshot }: { snapshot: ClientWorkspaceSnapshot }) {
  const { t } = useLanguage();
  const { kind, href } = snapshot.nextAction;

  return (
    <section className="card client-next-action">
      <h2>{t('clientWorkspace.nextAction')}</h2>
      <p className="client-next-action-why">{t(`clientWorkspace.action.${kind}Why`)}</p>
      {href ? (
        <div className="actions">
          <Link to={href} className="action-link primary">
            {t(`clientWorkspace.action.${kind}`)}
          </Link>
        </div>
      ) : (
        <p className="client-next-action-idle">{t('clientWorkspace.action.none')}</p>
      )}
    </section>
  );
}

/**
 * Enquiries and projects merged into one list of "things this client wants".
 * The operator does not distinguish them; the database does.
 */
function WorkSection({
  enquiries,
  projects,
  snapshot,
}: {
  enquiries: Enquiry[];
  projects: Project[];
  snapshot: ClientWorkspaceSnapshot;
}) {
  const { t, label, language } = useLanguage();

  type WorkRow = {
    key: string;
    href: string;
    title: string;
    kind: string;
    artistId: string;
    status: string;
    tone: string;
    when: string;
    extra: string | null;
  };

  const projectRows: WorkRow[] = projects.map((project) => ({
    key: `project-${project.id}`,
    href: `/projects/${project.id}`,
    title: project.title,
    kind: t('clientWorkspace.project'),
    artistId: project.artist_id,
    status: project.archived_at
      ? `${label('projectStatus', project.status)} · ${language === 'ru' ? 'В архиве' : 'Archived'}`
      : label('projectStatus', project.status),
    tone: project.status === 'active' && !project.archived_at ? 'badge ok' : 'badge',
    when: project.updated_at,
    extra: `${t('common.deposit')}: ${label('depositStatus', project.deposit_status)}`,
  }));

  // An enquiry that already became a project is history, not work: the project
  // row carries it. Showing both would double-count the same job.
  const convertedEnquiryIds = new Set(
    projects.map((project) => project.enquiry_id).filter((value): value is string => Boolean(value))
  );
  const enquiryRows: WorkRow[] = enquiries
    .filter((enquiry) => !convertedEnquiryIds.has(enquiry.id))
    .map((enquiry) => ({
      key: `enquiry-${enquiry.id}`,
      href: `/enquiries/${enquiry.id}`,
      title: enquiryHeadline(enquiry) || enquiry.reference_number,
      kind: t('clientWorkspace.enquiry'),
      artistId: enquiry.artist_id,
      status: enquiry.archived_at
        ? `${label('enquiryStatus', enquiry.status)} · ${language === 'ru' ? 'В архиве' : 'Archived'}`
        : label('enquiryStatus', enquiry.status),
      tone: 'badge',
      when: enquiry.created_at,
      extra: enquiryHeadline(enquiry) ? enquiry.reference_number : null,
    }));

  const rows = [...projectRows, ...enquiryRows].sort(
    (left, right) => timeOf(right.when) - timeOf(left.when)
  );

  return (
    <Section title={t('clientWorkspace.work')}>
      {rows.length === 0 ? (
        <EmptyState compact title={t('clientWorkspace.noWork')} hint={t('clientWorkspace.noWorkHint')} />
      ) : (
        <div className="list">
          {rows.map((row) => (
            <Link key={row.key} to={row.href} className="row">
              <div className="title">{row.title}</div>
              <div className="meta">
                <ArtistRelationship artistIds={[row.artistId]} />{' '}
                <span className="badge">{row.kind}</span>{' '}
                <span className={row.tone}>{row.status}</span>{' '}
                {row.extra ? <><span className="badge">{row.extra}</span>{' '}</> : null}
                {formatDate(row.when, language)}
              </div>
            </Link>
          ))}
        </div>
      )}
      {snapshot.unconfirmedAppointments.length > 0 ? (
        <p className="notice warn" role="status" style={{ marginTop: 12 }}>
          {t('clientWorkspace.action.confirm_appointmentWhy')}
        </p>
      ) : null}
    </Section>
  );
}

// One explicit selection, never a discovery request for every historical
// appointment. Scope is taken from the authorized appointment row, not from
// a free-form field or the global artist selector.
function ClientCheckinSection({actorId,clientId,selectedArtistId,appointments,factory}:{
 actorId:string;clientId:string;selectedArtistId:string|null;appointments:Appointment[];factory:CheckinHostFactory;
}){
 const {language}=useLanguage(),ru=language==='ru';
 const [selected,setSelected]=useState('');
 const [opened,setOpened]=useState<string|null>(null);
 const candidates=appointments.filter(row=>row.client_id===clientId&&(!selectedArtistId||row.artist_id===selectedArtistId)
   &&row.appointment_type==='tattoo_session'&&row.cancelled_at===null&&['confirmed','completed'].includes(row.status))
   .sort((a,b)=>timeOf(b.end_at)-timeOf(a.end_at));
 const current=candidates.find(row=>row.id===selected);
 const exact=current?JSON.stringify([actorId,clientId,current.artist_id,current.id,current.status,current.start_at,current.end_at,current.calendar_version]):null;
 useLayoutEffect(()=>setOpened(null),[exact]);
 if(!candidates.length)return null;
 return <Section title={ru?'Проверки самочувствия':'Wellbeing checks'}>
   <label>{ru?'Выбери сеанс':'Select session'}
    <select value={current?selected:''} onChange={event=>{setOpened(null);setSelected(event.target.value);}}>
     <option value="">{ru?'Выбрать запись':'Choose appointment'}</option>
     {candidates.map(row=><option key={row.id} value={row.id}>{formatDateTime(row.start_at,language)}</option>)}
    </select>
   </label>
   <button type="button" disabled={!exact} onClick={()=>setOpened(opened===exact?null:exact)}>
    {opened===exact&&exact?(ru?'Закрыть':'Close'):(ru?'Проверить сообщение':'Check message')}
   </button>
   {current&&exact&&opened===exact?<ManagedScheduledCheckin key={exact} factory={factory}
     scope={{actorId,artistId:current.artist_id,sessionId:current.id}} language={language}/>:null}
 </Section>;
}

function upcomingClientAppointments(appointments: Appointment[]): Appointment[] {
  const now = Date.now();
  return appointments
    .filter((appointment) => appointment.cancelled_at === null && timeOf(appointment.start_at) >= now)
    .sort((left, right) => timeOf(left.start_at) - timeOf(right.start_at));
}

function pastClientAppointments(appointments: Appointment[]): Appointment[] {
  const now = Date.now();
  return appointments
    .filter((appointment) => appointment.cancelled_at !== null || timeOf(appointment.start_at) < now)
    .sort((left, right) => timeOf(right.start_at) - timeOf(left.start_at))
    .slice(0, 5);
}

/** Confirmed visit outcomes of this client, for a small badge per past appointment. */
function useClientVisitOutcomes(appointments: Appointment[]): {
  outcomes: Map<string, ClientVisitOutcome>; unread: boolean;
} {
  const api = useApi();
  const clientId = appointments[0]?.client_id ?? null;
  const state = useAsync<ClientVisitOutcome[] | null>(
    async () => (clientId ? api.listClientVisitOutcomes(clientId).catch(() => null) : []),
    [api, clientId],
  );
  useAppointmentResponseRefresh(state.reload, clientId !== null);
  return {
    outcomes: new Map((state.data ?? []).filter((row) => row.state === 'confirmed').map((row) => [row.session_id, row])),
    unread: state.data === null && !state.loading && clientId !== null,
  };
}

function ClientAppointmentRow({ appointment, outcome }: { appointment: Appointment; outcome?: ClientVisitOutcome }) {
  const { t, label, language } = useLanguage();
  const cancelled = appointment.cancelled_at !== null;
  const actual = outcome?.outcome === 'attended' ? outcome.worked_minutes : null;
  const duration = actual == null ? appointment.duration_hours : Math.round(actual * 100 / 60) / 100;
  return (
    <Link to={`/appointments/${appointment.id}`} className="row">
      <div className="title">{formatDateTime(appointment.start_at, language)}</div>
      <div className="meta">
        <span className="badge">{typeLabel(appointment.appointment_type, language)}</span>{' '}
        <span className={cancelled ? 'badge danger' : appointment.status === 'confirmed' && appointment.client_response === 'attendance_confirmed' && appointment.client_response_calendar_version === appointment.calendar_version ? 'badge ok' : 'badge'}>
          {appointmentDisplayStatus(appointment, language, label('sessionStatus', appointment.status))}
        </span>{' '}
        {duration !== null ? (
          <span className="badge">{duration} {t('common.hoursShort')}</span>
        ) : null}
        {outcome?.outcome ? <>{' '}<span className="badge ok">{visitOutcomeLabel(outcome.outcome, language)}</span></> : null}
      </div>
    </Link>
  );
}

function BookingsSection({ appointments }: { appointments: Appointment[] }) {
  const { t } = useLanguage();
  const upcoming = upcomingClientAppointments(appointments);
  const past = pastClientAppointments(appointments);
  const { outcomes, unread } = useClientVisitOutcomes(appointments);

  return (
    <Section
      title={t('clientWorkspace.bookings')}
      action={<Link to="/appointments" className="badge client-workspace-link">{t('clientWorkspace.viewAllBookings')}</Link>}
    >
      {appointments.length === 0 ? (
        <EmptyState
          compact
          title={t('clientWorkspace.noBookings')}
          hint={t('clientWorkspace.noBookingsHint')}
        />
      ) : (
        <>
          {/* Nothing upcoming is one line, not a sub-heading over an empty
              state: on a phone the past list lives under History, so the
              heading would announce an empty box. */}
          <div className="client-bookings-upcoming">
            {upcoming.length === 0 ? (
              <p className="meta" style={{ margin: 0 }}>{t('clientWorkspace.noUpcoming')}</p>
            ) : (
              <>
                <h3>{t('clientWorkspace.upcoming')}</h3>
                <div className="list">
                  {upcoming.map((appointment) => (
                    <ClientAppointmentRow key={appointment.id} appointment={appointment} />
                  ))}
                </div>
              </>
            )}
          </div>

          {past.length > 0 ? (
            <div className="client-bookings-past">
              <h3 style={{ marginTop: 14 }}>{t('clientWorkspace.past')}</h3>
              {unread ? <p className="notice warn">{t('visitOutcomes.unread')}</p> : null}
              <div className="list">
                {past.map((appointment) => (
                  <ClientAppointmentRow key={appointment.id} appointment={appointment} outcome={outcomes.get(appointment.id)} />
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

function PastBookingsMobileSection({ appointments }: { appointments: Appointment[] }) {
  const { t } = useLanguage();
  const past = pastClientAppointments(appointments);
  const { outcomes, unread } = useClientVisitOutcomes(appointments);
  return (
    <div className="client-mobile-history-only">
      <Section title={t('clientWorkspace.previousBookings')}>
        {unread && past.length > 0 ? <p className="notice warn">{t('visitOutcomes.unread')}</p> : null}
        {past.length === 0 ? (
          <EmptyState compact title={t('clientWorkspace.noPastBookings')} />
        ) : (
          <div className="list">
            {past.map((appointment) => (
              <ClientAppointmentRow key={appointment.id} appointment={appointment} outcome={outcomes.get(appointment.id)} />
            ))}
          </div>
        )}
      </Section>
    </div>
  );
}

/**
 * The most recent thread, inline. "When did we last speak and what was said?"
 * is a question about content, not about a link to another screen.
 */
function MessagesSection({
  conversations,
  messages,
}: {
  conversations: ClientConversation[];
  messages: ConversationMessage[];
}) {
  const { t, language } = useLanguage();
  const newest = [...conversations]
    .sort((left, right) => timeOf(right.last_message_at) - timeOf(left.last_message_at))[0] ?? null;

  if (!newest) {
    return (
      <Section title={t('clientWorkspace.messages')}>
        <EmptyState
          compact
          title={t('clientWorkspace.noMessages')}
          hint={t('clientWorkspace.noMessagesHint')}
        />
      </Section>
    );
  }

  const recent = messages.slice(-4);

  return (
    <Section
      title={t('clientWorkspace.messages')}
      action={
        <Link to={`/inbox/${newest.id}`} className="badge client-workspace-link">
          {t('clientWorkspace.openConversation')}
        </Link>
      }
    >
      <p className="meta">
        <span className="badge">{CHANNEL_LABELS[language][newest.channel]}</span>{' '}
        {conversationAwaitsReply(newest) ? (
          <span className="badge warn">{t('clientWorkspace.awaitingReply')}</span>
        ) : null}
      </p>
      {recent.length === 0 ? (
        <EmptyState compact title={t('clientWorkspace.noMessages')} />
      ) : (
        <ul className="timeline">
          {recent.map((message) => (
            <li key={message.id}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{message.body ?? '—'}</div>
              <div className="when">
                {message.direction === 'inbound' ? t('clientWorkspace.them') : t('clientWorkspace.you')}
                {' · '}
                {formatDateTime(message.created_at, language)}
              </div>
            </li>
          ))}
        </ul>
      )}
      {conversations.length > 1 ? (
        <p className="meta" style={{ marginTop: 10 }}>
          {t('clientWorkspace.moreConversations', { count: conversations.length - 1 })}
        </p>
      ) : null}
    </Section>
  );
}

const gmailHistoryCaches = new WeakMap<object, ReturnType<typeof createGmailClientHistoryCache>>();

function GmailMessagesSection({ api, clientId }: { api: ReturnType<typeof useApi>; clientId: string }) {
  const { t, language } = useLanguage();
  const [history, setHistory] = useState<LiveGmailClientHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  let cache = gmailHistoryCaches.get(api);
  if (!cache) {
    cache = createGmailClientHistoryCache((id, options) => api.listLiveGmailForClient(id, options));
    gmailHistoryCaches.set(api, cache);
  }

  const load = (force = false) => {
    setLoading(true);
    setError(false);
    void cache!.load(clientId, { force, threadLimit: 4, messageLimit: 20 })
      .then((value) => setHistory(value))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    void cache!.load(clientId, { threadLimit: 4, messageLimit: 20 })
      .then((value) => { if (active) setHistory(value); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, clientId]);

  const messages = history?.threads
    .flatMap((thread) => thread.messages)
    .sort((left, right) => timeOf(left.timestamp) - timeOf(right.timestamp))
    .slice(-8) ?? [];

  return (
    <Section
      id="client-email-history"
      title={t('clientWorkspace.gmail')}
      action={<button type="button" className="badge" onClick={() => load(true)} disabled={loading}>{t('clientWorkspace.gmailRefresh')}</button>}
    >
      {loading && !history ? <LoadingState label={t('clientWorkspace.gmailLoading')} /> : null}
      {error ? <p className="notice warn" role="status">{t('clientWorkspace.gmailUnavailable')}</p> : null}
      {!loading && !error && messages.length === 0 ? <EmptyState compact title={t('clientWorkspace.gmailNone')} /> : null}
      {messages.length > 0 ? (
        <ul className="timeline">
          {messages.map((message, index) => (
            <li key={`${message.timestamp}:${index}`}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{message.body || '—'}</div>
              <div className="when">
                {message.direction === 'inbound' ? t('clientWorkspace.them') : t('clientWorkspace.you')} · {formatDateTime(message.timestamp, language)}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

function FollowUpsSection({ followUps, clientId }: { followUps: FollowUp[]; clientId: string }) {
  const { t, language } = useLanguage();
  const now = new Date();

  return (
    <Section title={t('clientWorkspace.followUps')}>
      {followUps.length === 0 ? (
        <EmptyState compact title={t('clientWorkspace.followUpsNone')} />
      ) : (
        <div className="list">
          {followUps.map((followUp) => {
            const due = relativeDue(followUp.due_at, now, language);
            const href = followUp.enquiry_id
              ? `/enquiries/${followUp.enquiry_id}`
              : followUp.project_id
                ? `/projects/${followUp.project_id}`
                : `/clients/${clientId}`;
            return (
              <Link key={followUp.id} to={href} className="row">
                <div className="title">{followUp.subject}</div>
                <div className="meta">
                  <span className={due.overdue ? 'badge danger' : 'badge'}>{due.label}</span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </Section>
  );
}

function depositTone(status: Project['deposit_status']): string {
  if (status === 'paid') return 'badge ok';
  if (status === 'requested') return 'badge warn';
  if (status === 'refunded' || status === 'forfeited') return 'badge danger';
  return 'badge';
}

function timeOf(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}
