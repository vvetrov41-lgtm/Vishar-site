import { useModalBehaviour } from '../lib/modal-behaviour';
import { SessionPricingPanel } from '../components/SessionPricingPanel';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';
import { LoadingState } from '../components/StateViews';
import { daysAgoIso } from '../lib/appointment-api';
import type { Appointment } from '../lib/appointment-api';
import { useArtistScope } from '../lib/artist-scope';
import {
  canManageMonzoConnection,
  monzoConnectorAlias,
  monzoSetupUrl,
  readMonzoConnectorOrigin,
} from '../lib/monzo-connector';
import { formatDateTime } from '../lib/format';
import { paymentCopy, type PaymentCopy } from '../lib/payment-copy';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import type {
  DepositRequestResult,
  DepositTier,
  MonzoDepositSettings,
  MonzoPaymentDestination,
  MonzoReconciliationCandidate,
  MonzoReconciliationRequestSummary,
  ProjectDepositMode,
  ProjectDepositPolicy,
} from '../lib/payment-api';
import { useApi, useSession } from '../lib/session';
import { useLanguage, type Language } from '../lib/i18n';
import '../payments-mobile.css';

const browserEnv = import.meta.env as unknown as Record<string, string | undefined>;
const MONZO_CONNECTOR_ORIGIN = readMonzoConnectorOrigin(browserEnv, import.meta.env.DEV);

const DEFAULT_DEPOSIT_TIERS: DepositTier[] = [
  { max_minutes: 60, amount: 50, currency: 'GBP' },
  { max_minutes: 180, amount: 100, currency: 'GBP' },
  { max_minutes: 300, amount: 150, currency: 'GBP' },
  { max_minutes: null, amount: 250, currency: 'GBP' },
];

const EMPTY_SETTINGS: MonzoDepositSettings = {
  configured: false,
  enabled: false,
  payment_url: null,
  deposit_amount: 250,
  deposit_policy: 'duration_tiered_v1',
  deposit_tiers: DEFAULT_DEPOSIT_TIERS,
  currency: 'GBP',
  default_delivery_channel: 'email',
  email_status: 'provider_not_connected',
  sms_status: 'not_configured',
  monzo_api_status: 'not_connected',
};

function depositAmountForAppointment(appointment: Appointment, tiers: DepositTier[]): number | null {
  const start = new Date(appointment.start_at).getTime();
  const end = new Date(appointment.end_at).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const durationMinutes = Math.ceil((end - start) / 60_000);
  const tier = tiers.find((candidate) => candidate.max_minutes == null || durationMinutes <= candidate.max_minutes);
  return tier?.amount ?? null;
}

function money(amount: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(amount);
}

function requestSummaryLabel(
  request: MonzoReconciliationRequestSummary,
  locale: string,
  copy: PaymentCopy,
): string {
  const session = request.session_start_at
    ? new Date(request.session_start_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
    : copy.noSessionDate;
  return `${request.client_name} · ${session} · ${money(request.outstanding_amount, request.currency, locale)} ${copy.outstanding}`;
}

function candidateStatusLabel(
  candidate: MonzoReconciliationCandidate,
  language: Language,
  copy: PaymentCopy,
): string {
  if (candidate.confirmed) return copy.statusConfirmed;
  if (candidate.status === 'candidate') return copy.statusSuggested;
  if (candidate.status === 'matched') return copy.statusMatched;
  if (candidate.status === 'ignored') return copy.statusIgnored;
  if (candidate.status === 'ambiguous') return language === 'ru' ? 'Неоднозначное совпадение' : 'Ambiguous match';
  return language === 'ru' ? 'Не сопоставлен' : 'Unmatched';
}

function policySummary(policy: ProjectDepositPolicy, locale: string, copy: PaymentCopy): string {
  if (policy.mode === 'fixed') {
    return `${copy.policyModeFixed} · ${money(policy.fixed_amount ?? 0, policy.currency, locale)}`;
  }
  const parts = [`${copy.policyModePercentage} · ${policy.percentage ?? 0}%`];
  if (policy.minimum_amount != null) {
    parts.push(`${copy.policyMinimum}: ${money(policy.minimum_amount, policy.currency, locale)}`);
  }
  return parts.join(' · ');
}

function paymentRequestStatusLabel(status: string | undefined, language: Language): string | null {
  if (!status) return null;
  const ru: Record<string, string> = {
    pending: 'ожидает оплаты',
    partially_paid: 'частично оплачен',
    paid: 'оплачен',
    cancelled: 'отменён',
    expired: 'истёк',
  };
  const en: Record<string, string> = {
    pending: 'pending',
    partially_paid: 'partially paid',
    paid: 'paid',
    cancelled: 'cancelled',
    expired: 'expired',
  };
  return (language === 'ru' ? ru : en)[status] ?? status.replace(/_/g, ' ');
}

/** Which artist's payments are on screen; null until that is unambiguous. */
function usePaymentsArtist() {
  const { profile, memberships } = useSession();
  const { artists, selectedArtistId: scopedArtistId } = useArtistScope();
  const inferredArtistId = scopedArtistId
    ? null
    : inferPaymentsArtist(artists, memberships, profile?.id ?? null, readRememberedPaymentsArtist());
  return { inferredArtistId, selectedArtistId: scopedArtistId ?? inferredArtistId };
}

/**
 * One workspace per artist. A write that answers after the operator has moved on
 * (A to B, or A to B and back) lands on an unmounted instance, so it cannot
 * clear a draft or report a result on another artist's screen.
 */
export function PaymentsPage() {
  const { selectedArtistId } = usePaymentsArtist();
  return <PaymentsWorkspace key={selectedArtistId ?? 'none'} />;
}

function PaymentsWorkspace() {
  const api = useApi();
  const { profile, memberships } = useSession();
  const { language, locale, label, t } = useLanguage();
  const copy = useMemo(() => paymentCopy(language), [language]);
  const {
    artists,
    loading: artistScopeLoading,
    setSelectedArtistId,
  } = useArtistScope();
  // Every panel on this screen belongs to exactly one artist, so the page
  // cannot render against the scope selector's "all assigned" default. When the
  // operator can reach exactly one artist that default is unambiguous, so it is
  // resolved here instead of asking them to pick from a list of one. The scope
  // context is deliberately not mutated: this inference is local to Payments,
  // and the database still decides what the chosen artist can see.
  //
  // With several artists and "All artists" selected, the page opens on an
  // artist only when a signal names exactly one (see inferPaymentsArtist) -
  // including the artist chosen here last time in this browser. Otherwise it
  // asks once. A switcher at the top says whose payments these are.
  const { inferredArtistId, selectedArtistId } = usePaymentsArtist();
  const chooseArtist = (artistId: string) => {
    rememberPaymentsArtist(artistId);
    setSelectedArtistId(artistId);
  };
  const [settings, setSettings] = useState<MonzoDepositSettings>(EMPTY_SETTINGS);
  const [paymentUrl, setPaymentUrl] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  // client_id -> full name, so a payment row can name a person instead of a
  // date. Sending money to the wrong client is not a recoverable mistake.
  const [clientNames, setClientNames] = useState<Map<string, string>>(new Map());
  const [reconciliationCandidates, setReconciliationCandidates] = useState<MonzoReconciliationCandidate[]>([]);
  const [matchSelection, setMatchSelection] = useState<Record<string, string>>({});
  const [recordedReceiptSelection, setRecordedReceiptSelection] = useState<Record<string, string>>({});
  const [legacyDepositSelection, setLegacyDepositSelection] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [readFailed, setReadFailed] = useState(false);
  // Whether this artist's policy was read: null until the first answer. The form
  // saves over the stored policy, so it appears only after a successful read.
  const [policyRead, setPolicyRead] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [busySession, setBusySession] = useState<string | null>(null);
  const [busyGroup, setBusyGroup] = useState(false);
  const [selectedGroupSessionIds, setSelectedGroupSessionIds] = useState<string[]>([]);
  const [busyCandidate, setBusyCandidate] = useState<string | null>(null);
  const [bankSession, setBankSession] = useState<{ candidateId: string; sessionId: string; purpose: '' | 'deposit' | 'session_balance' } | null>(null);
  const [bankClientFilter, setBankClientFilter] = useState('');

  const [manualMatch, setManualMatch] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DepositRequestResult | null>(null);
  const [oneOffPaymentUrl, setOneOffPaymentUrl] = useState('');
  const [savingOneOff, setSavingOneOff] = useState(false);
  const [oneOffNotice, setOneOffNotice] = useState<string | null>(null);
  const [reconciliationNotice, setReconciliationNotice] = useState<string | null>(null);
  // null is a catalogue that could not be read, never an empty one.
  const [destinations, setDestinations] = useState<MonzoPaymentDestination[] | null>([]);
  const [destinationAmount, setDestinationAmount] = useState('');
  const [destinationUrl, setDestinationUrl] = useState('');
  const [savingDestination, setSavingDestination] = useState(false);
  const [busyDestination, setBusyDestination] = useState<string | null>(null);
  const [destinationNotice, setDestinationNotice] = useState<string | null>(null);
  const [policy, setPolicy] = useState<ProjectDepositPolicy | null>(null);
  const [policyMode, setPolicyMode] = useState<ProjectDepositMode>('percentage_of_estimate');
  const [policyFixed, setPolicyFixed] = useState('');
  const [policyPercentage, setPolicyPercentage] = useState('');
  const [policyMinimum, setPolicyMinimum] = useState('');
  const [policyRounding, setPolicyRounding] = useState('1');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);
  const [showAllPayments, setShowAllPayments] = useState(false);
  const [showAllAppointments, setShowAllAppointments] = useState(false);
  const [depositSheetSessionId, setDepositSheetSessionId] = useState<string | null>(null);

  const selectedArtist = useMemo(
    () => artists.find((artist) => artist.id === selectedArtistId) ?? null,
    [artists, selectedArtistId]
  );
  const bankSessionOptions = useMemo(() => {
    if (!bankSession) return [];
    const candidate = reconciliationCandidates.find((entry) => entry.id === bankSession.candidateId);
    if (!candidate) return [];
    const search = bankClientFilter.trim().toLocaleLowerCase();
    return appointments.filter((entry) => {
      const name = clientNames.get(entry.client_id);
      return name && name.toLocaleLowerCase().includes(search)
        && entry.artist_id === selectedArtistId && entry.project_id
        && entry.currency === candidate.currency && ['proposed', 'confirmed', 'completed'].includes(entry.status)
        && !['paid', 'refunded'].includes(entry.payment_status);
    }).sort((left, right) =>
      Math.abs(Date.parse(left.start_at) - Date.parse(candidate.occurred_at))
        - Math.abs(Date.parse(right.start_at) - Date.parse(candidate.occurred_at)));
  }, [appointments, bankClientFilter, bankSession, clientNames, reconciliationCandidates, selectedArtistId]);
  const selectedMembership = useMemo(
    () => memberships.find((membership) => membership.artist_id === selectedArtistId && membership.is_active) ?? null,
    [memberships, selectedArtistId]
  );
  const canViewReconciliation = profile?.role === 'owner' || Boolean(selectedMembership?.can_view_finance);
  const canManageReconciliation = profile?.role === 'owner' || Boolean(selectedMembership?.can_manage_finance);
  const selectedMonzoAlias = monzoConnectorAlias(selectedArtist?.slug);
  const canManageConnection = canManageMonzoConnection(profile?.role);
  const monzoNotice = useMemo(() => {
    if (!selectedMonzoAlias || !selectedArtist) return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('artist') !== selectedMonzoAlias) return null;
    const result = params.get('monzo');
    if (result === 'authorized') return copy.connectionAuthorized(selectedArtist.display_name);
    if (result === 'connected') return copy.connectionConnected(selectedArtist.display_name);
    if (result === 'disconnected') return copy.connectionDisconnected(selectedArtist.display_name);
    return null;
  }, [selectedMonzoAlias, selectedArtist, copy]);

  const eligibleAppointments = useMemo(() => {
    const now = Date.now();
    return appointments.filter((appointment) =>
      appointment.appointment_type === 'tattoo_session'
      && Boolean(appointment.project_id)
      && !['completed', 'cancelled', 'no_show'].includes(appointment.status)
      && new Date(appointment.end_at).getTime() >= now
    );
  }, [appointments]);

  const actionableCandidates = useMemo(
    () => reconciliationCandidates.filter((candidate) => !candidate.confirmed && candidate.status !== 'ignored'),
    [reconciliationCandidates]
  );
  const completedCandidates = useMemo(
    () => reconciliationCandidates.filter((candidate) => candidate.confirmed || candidate.status === 'ignored'),
    [reconciliationCandidates]
  );
  const visibleReconciliationCandidates = useMemo(
    () => [
      ...actionableCandidates,
      ...(showAllPayments ? completedCandidates : completedCandidates.slice(0, 3)),
    ],
    [actionableCandidates, completedCandidates, showAllPayments]
  );
  const visibleAppointments = useMemo(
    () => showAllAppointments ? eligibleAppointments : eligibleAppointments.slice(0, 4),
    [eligibleAppointments, showAllAppointments]
  );
  const depositSheetAppointment = useMemo(
    () => eligibleAppointments.find((appointment) => appointment.id === depositSheetSessionId) ?? null,
    [depositSheetSessionId, eligibleAppointments]
  );
  const depositSheetRef = useRef<HTMLDivElement | null>(null);
  // A dialog can stay open while a re-read starts or fails, so consent is checked
  // against the page as it is when given.
  const writesPausedRef = useRef(false);
  const confirmWrite = async (options: Parameters<typeof confirmDialog>[0]) =>
    (await confirmDialog(options)) && !writesPausedRef.current;
  const closeDepositSheet = useCallback(() => setDepositSheetSessionId(null), []);
  useModalBehaviour(
    Boolean(depositSheetAppointment),
    depositSheetRef,
    closeDepositSheet,
    busySession === null || busySession !== depositSheetSessionId
  );

  const selectedGroupAppointments = useMemo(
    () => selectedGroupSessionIds
      .map((id) => eligibleAppointments.find((appointment) => appointment.id === id))
      .filter((appointment): appointment is Appointment => Boolean(appointment)),
    [eligibleAppointments, selectedGroupSessionIds]
  );
  const groupAnchor = selectedGroupAppointments[0] ?? null;
  const groupPreviewTotal = useMemo(() => {
    if (selectedGroupAppointments.length === 0) return null;
    const amounts = selectedGroupAppointments.map((appointment) =>
      depositAmountForAppointment(appointment, settings.deposit_tiers)
    );
    if (amounts.some((amount) => amount == null)) return null;
    return (amounts as number[]).reduce((sum, amount) => sum + amount, 0);
  }, [selectedGroupAppointments, settings.deposit_tiers]);

  function setCandidateDefaults(candidates: MonzoReconciliationCandidate[]) {
    const next: Record<string, string> = {};
    for (const candidate of candidates) {
      const preferred = candidate.matched_payment_request?.payment_request_id
        ?? candidate.suggested_payment_request?.payment_request_id
        ?? '';
      next[candidate.id] = preferred;
    }
    setMatchSelection(next);
  }

  async function reload(artistId: string) {
    setLoading(true);
    setError(null);
    setReadFailed(false);
    try {
      const [nextSettings, nextAppointments, nextCandidates, nextCatalogue, nextPolicy] = await Promise.all([
        api.getMonzoDepositSettings(artistId),
        // Audit M-5: recent and upcoming sessions, not the earliest 300 ever booked.
        api.listAppointments({ artistId, appointmentType: 'tattoo_session', from: daysAgoIso(180) }),
        canViewReconciliation ? api.listMonzoReconciliationCandidates(artistId) : Promise.resolve([]),
        canManageReconciliation
          ? api.listMonzoPaymentDestinations(artistId).then((value) => value.destinations).catch(() => null)
          : Promise.resolve([]),
        canViewReconciliation
          ? api.getProjectDepositPolicy(artistId).catch(() => 'unread' as const)
          : Promise.resolve(null),
      ]);
      setSettings(nextSettings);
      setPaymentUrl(nextSettings.payment_url ?? '');
      setEnabled(nextSettings.enabled);
      setAppointments(nextAppointments);
      // Depends on the appointments, so it cannot join the batch above. RLS
      // still decides which names come back; an absent one degrades to a label.
      const nextClients = await api.listClientsByIds(
        nextAppointments.map((appointment) => appointment.client_id)
      );
      setClientNames(new Map(nextClients.map((entry) => [entry.id, entry.full_name])));
      setDestinations(nextCatalogue);
      setPolicyRead(nextPolicy !== 'unread');
      setPolicy(nextPolicy === 'unread' ? null : nextPolicy);
      if (nextPolicy !== 'unread' && nextPolicy?.configured) {
        setPolicyMode(nextPolicy.mode ?? 'percentage_of_estimate');
        setPolicyFixed(nextPolicy.fixed_amount != null ? String(nextPolicy.fixed_amount) : '');
        setPolicyPercentage(nextPolicy.percentage != null ? String(nextPolicy.percentage) : '');
        setPolicyMinimum(nextPolicy.minimum_amount != null ? String(nextPolicy.minimum_amount) : '');
        setPolicyRounding(nextPolicy.rounding_step != null ? String(nextPolicy.rounding_step) : '1');
      }
      setReconciliationCandidates(nextCandidates);
      setCandidateDefaults(nextCandidates);
    } catch (cause) {
      setReadFailed(true);
      setPolicyRead((read) => read === true);
      // Writes are paused now, the sheet's own close button with them.
      setDepositSheetSessionId(null);
      setError(cause instanceof Error ? cause.message : copy.loadError);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setResult(null);
    setOneOffPaymentUrl('');
    setOneOffNotice(null);
    setReconciliationNotice(null);
    setSelectedGroupSessionIds([]);
    setBankSession(null);
    setBankClientFilter('');
    setDestinationNotice(null);
    setDestinationAmount('');
    setDestinationUrl('');
    setPolicyNotice(null);
    setShowAllPayments(false);
    setShowAllAppointments(false);
    setDepositSheetSessionId(null);
    if (!selectedArtistId) return;
    void reload(selectedArtistId);
  }, [selectedArtistId, canViewReconciliation, language]); // eslint-disable-line react-hooks/exhaustive-deps

  useAppointmentResponseRefresh(() => {
    const artistId = selectedArtistId;
    if (!artistId) return;
    void Promise.all([
      api.listAppointments({ artistId, appointmentType: 'tattoo_session', from: daysAgoIso(180) }),
      canViewReconciliation ? api.listMonzoReconciliationCandidates(artistId) : Promise.resolve([]),
    ]).then(async ([nextAppointments, nextCandidates]) => {
      const nextClients = await api.listClientsByIds(nextAppointments.map((entry) => entry.client_id));
      setAppointments(nextAppointments);
      setClientNames(new Map(nextClients.map((entry) => [entry.id, entry.full_name])));
      setReconciliationCandidates(nextCandidates);
    }).catch(() => {
      // Keep the current page and any settings draft when a background read fails.
    });
  }, Boolean(selectedArtistId) && !loading);

  async function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!selectedArtistId) return;
    setSaving(true);
    setError(null);
    try {
      await api.configureMonzoDeposit({ artistId: selectedArtistId, paymentUrl, enabled });
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.saveError);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Catalogue administration. The amount here configures a reusable entry; it
   * is never the amount of a client payment request, which the server derives
   * from the deposit policy.
   */
  async function saveDestination(event: FormEvent) {
    event.preventDefault();
    if (!selectedArtistId || !canManageReconciliation) return;
    const amount = Number(destinationAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      setError(copy.destinationInvalidAmount);
      return;
    }
    setSavingDestination(true);
    setError(null);
    setDestinationNotice(null);
    try {
      const next = await api.upsertMonzoPaymentDestination({
        artistId: selectedArtistId,
        amount,
        paymentUrl: destinationUrl,
      });
      setDestinationNotice(
        next.replaced
          ? copy.destinationReplaced(money(next.amount, next.currency, locale))
          : copy.destinationSaved(money(next.amount, next.currency, locale))
      );
      setDestinationAmount('');
      setDestinationUrl('');
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.destinationError);
    } finally {
      setSavingDestination(false);
    }
  }

  async function archiveDestination(destination: MonzoPaymentDestination) {
    if (!selectedArtistId || !canManageReconciliation) return;
    const amountLabel = money(destination.amount, destination.currency, locale);
    const approvedRemoval = await confirmWrite({
      title: copy.removeDestinationTitle,
      message: copy.removeDestinationPrompt(amountLabel),
      confirmLabel: copy.removeDestination,
      cancelLabel: cancelLabelFor(language),
    });
    if (!approvedRemoval) return;
    setBusyDestination(destination.destination_id);
    setError(null);
    setDestinationNotice(null);
    try {
      await api.archiveMonzoPaymentDestination(destination.destination_id);
      setDestinationNotice(copy.destinationArchived(amountLabel));
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.archiveError);
    } finally {
      setBusyDestination(null);
    }
  }

  async function savePolicy(event: FormEvent) {
    event.preventDefault();
    if (!selectedArtistId || !canManageReconciliation) return;
    const fixed = policyMode === 'fixed' ? Number(policyFixed) : null;
    const percentage = policyMode === 'percentage_of_estimate' ? Number(policyPercentage) : null;
    if (policyMode === 'fixed' && (!Number.isFinite(fixed as number) || (fixed as number) <= 0)) {
      setError(copy.policyInvalid);
      return;
    }
    if (policyMode === 'percentage_of_estimate'
        && (!Number.isFinite(percentage as number) || (percentage as number) <= 0 || (percentage as number) > 100)) {
      setError(copy.policyInvalid);
      return;
    }
    const minimum = policyMinimum.trim() === '' ? null : Number(policyMinimum);
    const rounding = policyRounding.trim() === '' ? 1 : Number(policyRounding);
    setSavingPolicy(true);
    setError(null);
    setPolicyNotice(null);
    try {
      await api.configureProjectDepositPolicy({
        artistId: selectedArtistId,
        mode: policyMode,
        fixedAmount: fixed,
        percentage,
        minimumAmount: minimum,
        roundingStep: rounding,
      });
      setPolicyNotice(copy.policySaved);
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.policyError);
    } finally {
      setSavingPolicy(false);
    }
  }

  async function requestDeposit(sessionId: string, deliveryChannel: 'email' | 'copy_link'): Promise<boolean> {
    setBusySession(sessionId);
    setError(null);
    setResult(null);
    setOneOffPaymentUrl('');
    setOneOffNotice(null);
    try {
      const next = await api.requestSessionDeposit({ sessionId, deliveryChannel });
      setResult(next);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.requestError);
      return false;
    } finally {
      setBusySession(null);
    }
  }

  function toggleGroupAppointment(appointment: Appointment) {
    setSelectedGroupSessionIds((current) => {
      if (current.includes(appointment.id)) return current.filter((id) => id !== appointment.id);
      const anchor = eligibleAppointments.find((candidate) => candidate.id === current[0]);
      if (anchor && (anchor.project_id !== appointment.project_id || anchor.client_id !== appointment.client_id)) {
        return current;
      }
      if (current.length >= 12) return current;
      return [...current, appointment.id];
    });
  }

  async function requestGroupedDeposit(deliveryChannel: 'email' | 'copy_link') {
    if (selectedGroupSessionIds.length < 2 || selectedGroupSessionIds.length > 12) return;
    setBusyGroup(true);
    setError(null);
    setResult(null);
    setOneOffPaymentUrl('');
    setOneOffNotice(null);
    try {
      const next = await api.requestGroupedSessionDeposit({
        sessionIds: selectedGroupSessionIds,
        deliveryChannel,
      });
      setResult(next);
      setSelectedGroupSessionIds([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.requestError);
    } finally {
      setBusyGroup(false);
    }
  }

  async function saveOneOffDestination(event: FormEvent) {
    event.preventDefault();
    if (!result || !canManageReconciliation) return;
    setSavingOneOff(true);
    setError(null);
    setOneOffNotice(null);
    try {
      const next = await api.attachMonzoOneOffPaymentDestination({
        paymentRequestId: result.payment_request_id,
        paymentUrl: oneOffPaymentUrl,
      });
      setResult((current) => current ? { ...current, public_path: next.public_path } : current);
      setOneOffPaymentUrl('');
      setOneOffNotice(copy.oneOffSaved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.oneOffError);
    } finally {
      setSavingOneOff(false);
    }
  }

  /**
   * Agreeing with a match the server already made.
   *
   * The server pre-selects the right payment request and the interface then
   * charged four interactions to say yes: open a dropdown that is already
   * filled, Match, Confirm, and a dialog. Recording money against a client is
   * worth one confirmation, not three steps before it.
   */
  async function confirmSuggestedCandidate(candidate: MonzoReconciliationCandidate) {
    const suggested = candidate.suggested_payment_request;
    if (!selectedArtistId || !canManageReconciliation || candidate.confirmed || !suggested) return;

    const confirmed = await confirmWrite({
      title: copy.confirmPaymentTitle,
      message: copy.confirmPrompt(money(candidate.amount, candidate.currency, locale), suggested.client_name),
      confirmLabel: copy.confirmPayment,
      cancelLabel: cancelLabelFor(language),
      tone: 'primary',
    });
    if (!confirmed) return;

    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      // Two RPCs, unchanged: the match still has to exist before the ledger
      // entry can reference it. What collapses is the interaction, not the
      // database contract.
      await api.matchMonzoReconciliationCandidate({
        candidateId: candidate.id,
        paymentRequestId: suggested.payment_request_id,
      });
      const next = await api.confirmMonzoReconciliationCandidate(candidate.id);
      setReconciliationNotice(copy.confirmSuccess(paymentRequestStatusLabel(next.payment_request_status, language)));
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.confirmError);
    } finally {
      setBusyCandidate(null);
    }
  }

  async function matchCandidate(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation) return;
    const paymentRequestId = matchSelection[candidate.id];
    if (!paymentRequestId) {
      setError(copy.chooseRequestError);
      return;
    }
    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      await api.matchMonzoReconciliationCandidate({ candidateId: candidate.id, paymentRequestId });
      setReconciliationNotice(copy.matchSuccess);
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.matchError);
    } finally {
      setBusyCandidate(null);
    }
  }


  /** Link verified Monzo evidence to a human-recorded invoice payment. No extra credit. */
  async function linkRecordedReceipt(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation || candidate.confirmed) return;
    const transactionId = recordedReceiptSelection[candidate.id];
    const selected = candidate.recorded_receipt_options?.find(
      (option) => option.payment_transaction_id === transactionId
    );
    if (!selected) return;

    const approved = await confirmWrite({
      title: language === 'ru' ? 'Связать с уже записанной оплатой?' : 'Link bank transfer to recorded payment?',
      message: language === 'ru'
        ? 'Monzo ' + money(candidate.amount, candidate.currency, locale) + ' будет связан с уже записанной оплатой клиента ' + selected.client_name + '. Новые деньги в CRM не добавятся.'
        : 'Link Monzo ' + money(candidate.amount, candidate.currency, locale) + ' to ' + selected.client_name + '. No second payment is created.',
      confirmLabel: language === 'ru' ? 'Сопоставить без повторной оплаты' : 'Link without adding another payment',
      cancelLabel: cancelLabelFor(language),
      tone: 'primary',
    });
    if (!approved) return;

    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      await api.linkMonzoRecordedReceipt({
        candidateId: candidate.id,
        paymentTransactionId: transactionId,
      });
      setReconciliationNotice(language === 'ru'
        ? 'Перевод Monzo связан с уже учтённой оплатой. Повторного начисления нет.'
        : 'Monzo transfer linked to an already-booked receipt. No duplicate credit.');
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (
        language === 'ru' ? 'Не получилось связать уже записанную оплату.' : 'Could not link the recorded receipt.'
      ));
    } finally {
      setBusyCandidate(null);
    }
  }

  /** Recover verified Monzo money missing from the ledger of a project already marked paid. */
  async function reconcileLegacyDeposit(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation || candidate.confirmed) return;
    const sessionId = legacyDepositSelection[candidate.id];
    const selected = candidate.legacy_paid_deposit_options?.find((option) => option.session_id === sessionId);
    if (!selected) return;
    const approved = await confirmWrite({
      title: language === 'ru' ? 'Записать уже полученный депозит?' : 'Record the received deposit?',
      message: language === 'ru'
        ? `Monzo ${money(candidate.amount, candidate.currency, locale)} будет сопоставлен с ${selected.client_name} (${new Date(selected.session_start_at).toLocaleString(locale)}). Проект уже отмечен оплаченным, но в денежном журнале нет этого перевода. CRM внесёт ровно одну операцию, без нового списания или сообщения клиенту.`
        : `Link Monzo ${money(candidate.amount, candidate.currency, locale)} to ${selected.client_name} (${new Date(selected.session_start_at).toLocaleString(locale)}). The project already shows a paid deposit but the receipt is missing from the ledger. This records the verified transfer once, without charging or messaging the client.`,
      confirmLabel: language === 'ru' ? 'Записать перевод один раз' : 'Record transfer once',
      cancelLabel: cancelLabelFor(language),
      tone: 'primary',
    });
    if (!approved) return;
    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      await api.reconcileMonzoLegacyPaidDeposit({ candidateId: candidate.id, sessionId });
      setReconciliationNotice(language === 'ru'
        ? 'Существующий депозит сопоставлен с клиентом и записан в денежный журнал без дубликата.'
        : 'The existing deposit is matched and recorded in the ledger without duplication.');
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : (
        language === 'ru' ? 'Не удалось безопасно сопоставить старый депозит.' : 'Could not safely match the existing deposit.'
      ));
    } finally {
      setBusyCandidate(null);
    }
  }

  async function confirmBankSession(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation || bankSession?.candidateId !== candidate.id || !bankSession.purpose) return;
    const purpose = bankSession.purpose;
    const appointment = bankSessionOptions.find((entry) => entry.id === bankSession.sessionId);
    if (purpose === 'session_balance' && appointment && (appointment.status === 'proposed' || Date.parse(appointment.start_at) > Date.now())) return;
    if (!appointment) return;
    const client = clientNames.get(appointment.client_id) ?? copy.clientUnknown;
    if (!await confirmWrite({
      title: copy.confirmPaymentTitle,
      message: copy.confirmPrompt(money(candidate.amount, candidate.currency, locale),
        `${client} · ${new Date(appointment.start_at).toLocaleString(locale)}`)
        + (purpose === 'deposit' ? (language === 'ru' ? ' Назначение: депозит.' : ' Purpose: deposit.')
          : (language === 'ru' ? ' Назначение: оплата сеанса.' : ' Purpose: session payment.')),
      confirmLabel: copy.confirmPayment,
      cancelLabel: cancelLabelFor(language),
      tone: 'primary',
    })) return;
    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      const receipt = await api.confirmMonzoSessionReceipt({ candidateId: candidate.id, sessionId: appointment.id, purpose });
      if (!receipt.confirmed) throw new Error(copy.confirmError);
      setBankSession(null);
      setReconciliationNotice(language === 'ru' ? 'Перевод записан в оплату сеанса.' : 'Transfer recorded against the session.');
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.confirmError);
    } finally {
      setBusyCandidate(null);
    }
  }

  async function ignoreCandidate(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation || candidate.confirmed) return;
    const approvedIgnore = await confirmWrite({
      title: copy.ignoreTitle,
      message: copy.ignorePrompt(money(candidate.amount, candidate.currency, locale)),
      confirmLabel: copy.ignore,
      cancelLabel: cancelLabelFor(language),
    });
    if (!approvedIgnore) return;
    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      await api.ignoreMonzoReconciliationCandidate(candidate.id);
      setReconciliationNotice(copy.ignoreSuccess);
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.ignoreError);
    } finally {
      setBusyCandidate(null);
    }
  }

  async function confirmCandidate(candidate: MonzoReconciliationCandidate) {
    if (!selectedArtistId || !canManageReconciliation || candidate.confirmed || !candidate.matched_payment_request) return;
    const matched = candidate.matched_payment_request;
    const confirmed = await confirmWrite({
      title: copy.confirmPaymentTitle,
      message: copy.confirmPrompt(money(candidate.amount, candidate.currency, locale), matched.client_name),
      confirmLabel: copy.confirmPayment,
      cancelLabel: cancelLabelFor(language),
      // Recording money against the right client is the desired outcome here,
      // not a destructive one.
      tone: 'primary',
    });
    if (!confirmed) return;
    setBusyCandidate(candidate.id);
    setError(null);
    setReconciliationNotice(null);
    try {
      const next = await api.confirmMonzoReconciliationCandidate(candidate.id);
      setReconciliationNotice(copy.confirmSuccess(paymentRequestStatusLabel(next.payment_request_status, language)));
      await reload(selectedArtistId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.confirmError);
    } finally {
      setBusyCandidate(null);
    }
  }

  if (artistScopeLoading) return <LoadingState label={copy.loadingPayments} />;
  // Asking for a choice is only fair if the choice is on the screen. The scope
  // selector in the header is the primary control; this repeats it inline so a
  // cold start never reaches an instruction it cannot act on.
  if (!selectedArtistId || !selectedArtist) {
    return (
      <section className="panel">
        <div className="notice">{copy.chooseArtist}</div>
        {artists.length > 0 ? (
          <div className="button-row" role="group" aria-label={copy.chooseArtist}>
            {artists.map((artist) => (
              <button
                key={artist.id}
                type="button"
                className="secondary-button"
                onClick={() => chooseArtist(artist.id)}
              >
                {artist.display_name}
              </button>
            ))}
          </div>
        ) : (
          <div className="notice">{copy.noAssignedArtists}</div>
        )}
      </section>
    );
  }

  // Before a successful read, the reset values are placeholders, not facts.
  const overviewUnread = loading || readFailed;
  const writesPaused = loading || readFailed;
  writesPausedRef.current = writesPaused;

  return (
    <div className="page-stack payments-page">
      {inferredArtistId && artists.length > 1 ? (
        <div className="payments-artist-switch">
          <span className="meta">{copy.paymentsFor}</span>
          <div className="button-row" role="group" aria-label={copy.paymentsFor}>
            {artists.map((artist) => (
              <button
                key={artist.id}
                type="button"
                className="secondary-button"
                aria-pressed={artist.id === selectedArtistId}
                onClick={() => chooseArtist(artist.id)}
              >
                {artist.display_name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <section className="payments-overview" aria-label={language === 'ru' ? 'Сводка по депозитам' : 'Deposit summary'}>
        <div className={`payments-stat${actionableCandidates.length ? ' is-action' : ''}`}>
          <span className="payments-stat-label">{language === 'ru' ? 'Требуют действия' : 'Need action'}</span>
          <strong>{overviewUnread ? '—' : actionableCandidates.length}</strong>
        </div>
        <div className="payments-stat">
          <span className="payments-stat-label">{language === 'ru' ? 'Будущие сеансы' : 'Upcoming sessions'}</span>
          <strong>{overviewUnread ? '—' : eligibleAppointments.length}</strong>
        </div>
        <div className="payments-stat">
          <span className="payments-stat-label">{language === 'ru' ? 'Депозиты' : 'Deposits'}</span>
          <strong>{overviewUnread ? '—' : settings.enabled ? (language === 'ru' ? 'Вкл.' : 'On') : (language === 'ru' ? 'Выкл.' : 'Off')}</strong>
        </div>
      </section>

      {readFailed && !loading ? (
        <div className="notice warn">
          {copy.writesPaused}{' '}
          <button type="button" className="secondary-button" onClick={() => void reload(selectedArtist.id)}>{t('common.tryAgain')}</button>
        </div>
      ) : null}
      <fieldset className="payments-writes" disabled={writesPaused}>
      {/* Money that has already arrived comes first: it is the only item on
          this screen with someone waiting on the other end of it. */}
      {canViewReconciliation ? (
        <section className="panel payments-work-panel">
          <div className="panel-heading">
            <div>
              <h2>{copy.reconciliationTitle}</h2>
              <p>{language === 'ru'
                ? 'Крупно показываются только платежи, которые требуют решения.'
                : 'Only payments that need a decision stay prominent.'}</p>
            </div>
          </div>
          <details className="payments-help">
            <summary>{language === 'ru' ? 'Как работает сопоставление' : 'How matching works'}</summary>
            <div className="notice">{copy.reconciliationSecurity}</div>
          </details>
          {reconciliationNotice ? <div className="notice ok" role="status">{reconciliationNotice}</div> : null}
          {loading ? <LoadingState label={copy.loadingReconciliation} /> : reconciliationCandidates.length === 0 ? (
            <div className={readFailed ? 'notice warn' : 'notice'}>{readFailed ? copy.unread : copy.noCandidates}</div>
          ) : (
            <>
              {actionableCandidates.length === 0 ? (
                <div className="notice ok">{language === 'ru' ? 'Все входящие платежи обработаны.' : 'All incoming payments are processed.'}</div>
              ) : null}
              <div className="list-stack payments-list">
                {visibleReconciliationCandidates.map((candidate) => {
                  const matched = candidate.matched_payment_request;
                  const selectedRequestId = matchSelection[candidate.id] ?? '';
                  const recordedOptions = candidate.recorded_receipt_options ?? [];
                  const legacyOptions = candidate.legacy_paid_deposit_options ?? [];
                  const selectedRecordedReceiptId = recordedReceiptSelection[candidate.id] ?? '';
                  const selectedLegacySessionId = legacyDepositSelection[candidate.id] ?? '';
                  const canMutate = canManageReconciliation && !candidate.confirmed && candidate.status !== 'ignored';
                  const isHistory = candidate.confirmed || candidate.status === 'ignored';
                  return (
                    <div className={`list-row payment-row${isHistory ? ' payment-row-compact' : ''}`} key={candidate.id}>
                      <div>
                        <strong>
                          <span className="payment-amount">{money(candidate.amount, candidate.currency, locale)}</span>
                          <span className={`payment-state ${candidate.confirmed ? 'tone-ok' : isHistory ? '' : 'tone-warn'}`}>
                            {candidateStatusLabel(candidate, language, copy)}
                          </span>
                        </strong>
                        <div className="muted">{copy.received} {formatDateTime(candidate.occurred_at, language)}</div>
                        {matched ? (
                          <div className="muted">{copy.matched}: {requestSummaryLabel(matched, locale, copy)}</div>
                        ) : candidate.suggested_payment_request ? (
                          <div className="muted">{copy.suggested}: {requestSummaryLabel(candidate.suggested_payment_request, locale, copy)}</div>
                        ) : null}
                        {candidate.confirmed ? (
                          <span className="payment-status-pill ok">{candidate.linked_existing_receipt
                            ? (language === 'ru' ? 'Сверено с уже учтённой оплатой' : 'Linked to recorded payment')
                            : copy.confirmedLedger}</span>
                        ) : candidate.status === 'ignored' ? (
                          <span className="payment-status-pill">{copy.ignoredNoChange}</span>
                        ) : null}
                      </div>

                      {/* The server already worked out which request this is.
                          Offer agreement first, and keep the manual matcher
                          behind it for the cases it could not decide. */}
                      {canMutate && !matched && candidate.suggested_payment_request && !manualMatch[candidate.id] ? (
                        <div>
                          <p className="muted">
                            {copy.suggestedSentence(
                              money(candidate.amount, candidate.currency, locale),
                              new Date(candidate.occurred_at).toLocaleDateString(locale),
                              candidate.suggested_payment_request.client_name,
                              candidate.suggested_payment_request.session_start_at
                                ? new Date(candidate.suggested_payment_request.session_start_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
                                : copy.noSessionDate,
                            )}
                          </p>
                          <div className="button-row">
                            <button
                              type="button"
                              className="primary-button"
                              disabled={busyCandidate === candidate.id}
                              onClick={() => void confirmSuggestedCandidate(candidate)}
                            >
                              {busyCandidate === candidate.id
                                ? copy.working
                                : copy.confirmSuggested(
                                  money(candidate.amount, candidate.currency, locale),
                                  candidate.suggested_payment_request.client_name,
                                )}
                            </button>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busyCandidate === candidate.id}
                              onClick={() => setManualMatch((current) => ({ ...current, [candidate.id]: true }))}
                            >
                              {copy.chooseDifferent}
                            </button>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busyCandidate === candidate.id}
                              onClick={() => void ignoreCandidate(candidate)}
                            >
                              {copy.ignore}
                            </button>
                          </div>
                        </div>
                      ) : canMutate ? (
                        <div className="form-grid">
                          {candidate.match_options.length > 0 ? (
                            <label className="field field-wide">
                              <span>{copy.depositRequest}</span>
                              <select
                                value={selectedRequestId}
                                onChange={(event) => setMatchSelection((current) => ({
                                  ...current,
                                  [candidate.id]: event.target.value,
                                }))}
                              >
                                <option value="">{copy.chooseEligibleRequest}</option>
                                {candidate.match_options.map((option) => (
                                  <option key={option.payment_request_id} value={option.payment_request_id}>
                                    {requestSummaryLabel(option, locale, copy)}{option.is_suggested ? ` · ${copy.suggestedSuffix}` : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                          {!matched && recordedOptions.length > 0 ? (
                            <div className="field-wide">
                              <p className="muted">
                                {language === 'ru'
                                  ? 'Уже записал эту оплату в CRM? Выбери запись об оплате. Второго платежа не будет.'
                                  : 'Already recorded this transfer? Select that receipt. No duplicate payment is created.'}
                              </p>
                              <label className="field">
                                <span>{language === 'ru' ? 'Уже записанная оплата' : 'Existing recorded payment'}</span>
                                <select
                                  value={selectedRecordedReceiptId}
                                  onChange={(event) => setRecordedReceiptSelection((current) => ({
                                    ...current,
                                    [candidate.id]: event.target.value,
                                  }))}
                                >
                                  <option value="">{language === 'ru' ? 'Выбери запись об оплате' : 'Choose a recorded payment'}</option>
                                  {recordedOptions.map((option) => (
                                    <option key={option.payment_transaction_id} value={option.payment_transaction_id}>
                                      {option.client_name}
                                      {option.invoice_number ? ` · ${option.invoice_number}` : option.session_start_at ? ` · ${new Date(option.session_start_at).toLocaleDateString(locale)}` : ''}
                                      {option.purpose === 'deposit' ? ` · ${copy.depositSuffix}` : ''} · {money(option.amount, option.currency, locale)} · {new Date(option.occurred_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="button-row">
                                <button
                                  type="button"
                                  className="primary-button"
                                  disabled={busyCandidate === candidate.id || !selectedRecordedReceiptId}
                                  onClick={() => void linkRecordedReceipt(candidate)}
                                >
                                  {busyCandidate === candidate.id
                                    ? copy.working
                                    : (language === 'ru' ? 'Сопоставить с уже учтённой оплатой' : 'Link to existing receipt')}
                                </button>
                              </div>
                            </div>
                          ) : null}
                          {!matched && legacyOptions.length > 0 ? (
                            <div className="field-wide">
                              <p className="muted">{language === 'ru'
                                ? 'Депозит уже отмечен оплаченным в проекте, но не попал в денежный журнал? Выбери клиента и сеанс. CRM запишет подтверждённый Monzo перевод один раз.'
                                : 'Deposit marked paid on a project but missing from the ledger? Choose the client and session to record this verified Monzo transfer once.'}</p>
                              <label className="field">
                                <span>{language === 'ru' ? 'Ранее полученный депозит' : 'Previously paid deposit'}</span>
                                <select
                                  value={selectedLegacySessionId}
                                  onChange={(event) => setLegacyDepositSelection((current) => ({
                                    ...current, [candidate.id]: event.target.value,
                                  }))}
                                >
                                  <option value="">{language === 'ru' ? 'Выбери клиента и сеанс' : 'Choose client and session'}</option>
                                  {legacyOptions.map((option) => (
                                    <option key={option.session_id} value={option.session_id}>
                                      {option.client_name} · {new Date(option.session_start_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })} · {money(option.amount, option.currency, locale)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="button-row">
                                <button
                                  type="button"
                                  className="primary-button"
                                  disabled={busyCandidate === candidate.id || !selectedLegacySessionId}
                                  onClick={() => void reconcileLegacyDeposit(candidate)}
                                >
                                  {busyCandidate === candidate.id ? copy.working : (language === 'ru'
                                    ? 'Сопоставить депозит и записать перевод' : 'Match deposit and record transfer')}
                                </button>
                              </div>
                            </div>
                          ) : null}
                          {candidate.match_options.length === 0 && recordedOptions.length === 0 && legacyOptions.length === 0 ? (
                            <div className="field-wide">
                              <p className="muted">{copy.noExactOutstandingAmount}</p>
                              {bankSession?.candidateId !== candidate.id ? (
                                <button type="button" className="secondary-button" onClick={() => {
                                  setBankClientFilter('');
                                  setBankSession({ candidateId: candidate.id, sessionId: '', purpose: '' });
                                }}>
                                  {language === 'ru' ? 'Выбрать сеанс вручную' : 'Choose a session manually'}
                                </button>
                              ) : (
                                <>
                                  <label className="field">
                                    <span>{language === 'ru' ? 'Имя клиента' : 'Client name'}</span>
                                    <input value={bankClientFilter} onChange={(event) => {
                                      setBankClientFilter(event.target.value);
                                      setBankSession({ ...bankSession, sessionId: '' });
                                    }} />
                                  </label>
                                  <label className="field">
                                    <span>{language === 'ru' ? 'Сеанс' : 'Session'}</span>
                                    <select value={bankSession.sessionId} onChange={(event) => setBankSession({
                                      ...bankSession, sessionId: event.target.value,
                                    })}>
                                      <option value="">{language === 'ru' ? 'Выбери сеанс' : 'Choose a session'}</option>
                                      {bankSessionOptions.map((entry) => (
                                          <option key={entry.id} value={entry.id}>
                                            {clientNames.get(entry.client_id) ?? copy.clientUnknown} · {new Date(entry.start_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}
                                          </option>
                                        ))}
                                    </select>
                                  </label>
                                  {bankSessionOptions.length === 0 ? (
                                    <p className="muted">{language === 'ru' ? 'Подходящих сеансов не найдено.' : 'No eligible sessions found.'}</p>
                                  ) : null}
                                  <label className="field">
                                    <span>{language === 'ru' ? 'Назначение платежа' : 'Payment purpose'}</span>
                                    <select value={bankSession.purpose} onChange={(event) => setBankSession({
                                      ...bankSession, purpose: event.target.value as typeof bankSession.purpose,
                                    })}>
                                      <option value="">—</option>
                                      <option value="deposit">{language === 'ru' ? 'Депозит' : 'Deposit'}</option>
                                      <option value="session_balance">{language === 'ru' ? 'Оплата сеанса' : 'Session payment'}</option>
                                    </select>
                                  </label>
                                  <button type="button" className="primary-button"
                                    disabled={!bankSession.sessionId || !bankSession.purpose || busyCandidate === candidate.id}
                                    onClick={() => void confirmBankSession(candidate)}>
                                    {copy.confirmPayment}
                                  </button>
                                </>
                              )}
                            </div>
                          ) : null}
                          <div className="button-row field-wide">
                            {candidate.match_options.length > 0 ? (
                              <button
                                type="button"
                                className="secondary-button"
                                disabled={busyCandidate === candidate.id || !selectedRequestId}
                                onClick={() => void matchCandidate(candidate)}
                              >
                                {busyCandidate === candidate.id ? copy.working : matched ? copy.changeMatch : copy.match}
                              </button>
                            ) : null}
                            {matched ? (
                              <button
                                type="button"
                                className="primary-button"
                                disabled={busyCandidate === candidate.id}
                                onClick={() => void confirmCandidate(candidate)}
                              >
                                {copy.confirmPayment}
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={busyCandidate === candidate.id}
                              onClick={() => void ignoreCandidate(candidate)}
                            >
                              {copy.ignore}
                            </button>
                          </div>
                        </div>
                      ) : !canManageReconciliation && !candidate.confirmed && candidate.status !== 'ignored' ? (
                        <div className="notice">{copy.viewOnly}</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {completedCandidates.length > 3 ? (
                <button
                  type="button"
                  className="secondary-button payments-more"
                  onClick={() => setShowAllPayments((current) => !current)}
                >
                  {showAllPayments
                    ? (language === 'ru' ? 'Показать только последние' : 'Show recent only')
                    : (language === 'ru' ? `Все обработанные платежи (${completedCandidates.length})` : `All processed payments (${completedCandidates.length})`)}
                </button>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      <section className="panel payments-work-panel">
        <div className="panel-heading">
          <div>
            <h2>{copy.requestTitle}</h2>
            <p>{language === 'ru'
              ? 'По умолчанию показаны ближайшие четыре. Сумма по-прежнему рассчитывается существующими правилами CRM.'
              : 'The nearest four are shown by default. The amount still comes from the existing CRM rules.'}</p>
          </div>
        </div>
        {!overviewUnread && !settings.enabled ? (
          <div className="notice warn">{language === 'ru' ? 'Создание депозитов отключено в настройках ниже.' : 'Deposit requests are disabled in the settings below.'}</div>
        ) : null}
        {eligibleAppointments.length === 0 ? (
          loading ? <LoadingState label={copy.loadingReconciliation} />
            : <div className={readFailed ? 'notice warn' : 'notice'}>{readFailed ? copy.unread : copy.noEligibleAppointments}</div>
        ) : (
          <>
            <div className="payments-session-list">
              {visibleAppointments.map((appointment) => {
                const depositAmount = depositAmountForAppointment(appointment, settings.deposit_tiers);
                return (
                  <div className="payments-session-row" key={appointment.id}>
                    <div className="payments-session-copy">
                      <strong>{clientNames.get(appointment.client_id) ?? copy.clientUnknown}</strong>
                      <div className="payments-session-meta">
                        {formatDateTime(appointment.start_at, language)}
                        {' · '}
                        {label('sessionStatus', appointment.status)} · {label('paymentStatus', appointment.payment_status)}
                        {depositAmount == null ? '' : ` · ${money(depositAmount, settings.currency || 'GBP', locale)}`}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="secondary-button payments-session-action"
                      disabled={busySession === appointment.id || !settings.enabled || depositAmount == null}
                      onClick={() => setDepositSheetSessionId(appointment.id)}
                    >
                      {busySession === appointment.id
                        ? copy.working
                        : depositAmount == null
                          ? (language === 'ru' ? 'Недоступно' : 'Unavailable')
                          : (language === 'ru' ? `+ Создать ${money(depositAmount, settings.currency || 'GBP', locale)}` : `+ Create ${money(depositAmount, settings.currency || 'GBP', locale)}`)}
                    </button>
                  </div>
                );
              })}
            </div>
            {eligibleAppointments.length > 4 ? (
              <button
                type="button"
                className="secondary-button payments-more"
                onClick={() => setShowAllAppointments((current) => !current)}
              >
                {showAllAppointments
                  ? (language === 'ru' ? 'Показать ближайшие 4' : 'Show nearest 4')
                  : (language === 'ru' ? `Показать все (${eligibleAppointments.length})` : `Show all (${eligibleAppointments.length})`)}
              </button>
            ) : null}
          </>
        )}
      </section>

      {depositSheetAppointment ? (() => {
        const depositAmount = depositAmountForAppointment(depositSheetAppointment, settings.deposit_tiers);
        const clientName = clientNames.get(depositSheetAppointment.client_id) ?? copy.clientUnknown;
        return (
          <div
            className="deposit-sheet-backdrop"
            onMouseDown={(event) => {
              if (event.currentTarget === event.target && busySession !== depositSheetAppointment.id) {
                setDepositSheetSessionId(null);
              }
            }}
          >
            <div
              ref={depositSheetRef}
              className="deposit-sheet"
              role="dialog"
              aria-modal="true"
              aria-labelledby="deposit-sheet-title"
              onMouseDown={(event) => event.stopPropagation()}
            >
              <div className="deposit-sheet-head">
                <div>
                  <h2 id="deposit-sheet-title">{language === 'ru' ? 'Новый депозит' : 'New deposit'}</h2>
                  <div className="deposit-sheet-client">{clientName}</div>
                </div>
                <button
                  type="button"
                  className="deposit-sheet-close"
                  aria-label={language === 'ru' ? 'Закрыть' : 'Close'}
                  disabled={busySession === depositSheetAppointment.id}
                  onClick={() => setDepositSheetSessionId(null)}
                >
                  ×
                </button>
              </div>
              <p className="deposit-sheet-meta">
                {new Date(depositSheetAppointment.start_at).toLocaleString(locale)}
                {depositAmount == null ? '' : ` · ${money(depositAmount, settings.currency || 'GBP', locale)}`}
              </p>
              <div className="deposit-sheet-actions">
                <button
                  type="button"
                  className="primary-button"
                  disabled={busySession === depositSheetAppointment.id || depositAmount == null}
                  onClick={() => {
                    void requestDeposit(depositSheetAppointment.id, 'email').then((created) => {
                      if (created) setDepositSheetSessionId(null);
                    });
                  }}
                >
                  {busySession === depositSheetAppointment.id
                    ? copy.working
                    : depositAmount == null
                      ? copy.queueDepositEmail
                      : copy.queueAmountEmail(depositAmount)}
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busySession === depositSheetAppointment.id || depositAmount == null}
                  onClick={() => {
                    void requestDeposit(depositSheetAppointment.id, 'copy_link').then((created) => {
                      if (created) setDepositSheetSessionId(null);
                    });
                  }}
                >
                  {depositAmount == null ? copy.createPersonalLink : copy.createAmountLink(depositAmount)}
                </button>
              </div>
            </div>
          </div>
        );
      })() : null}

      {result ? (
        <section className="panel">
          <h2>{copy.requestCreated}</h2>
          <p><strong>£{result.amount}</strong> {result.currency} · <code>{result.public_path}</code></p>
          <div className="notice">
            {result.delivery_channel === 'email' ? copy.emailQueued : copy.personalPathReady}
          </div>
          {canManageReconciliation ? (
            <form onSubmit={saveOneOffDestination} className="form-grid">
              <div className="field-wide">
                <h3>{copy.oneOffTitle}</h3>
                <p className="muted">{copy.oneOffDescription}</p>
              </div>
              <label className="field field-wide">
                <span>{copy.oneOffPaymentLink}</span>
                <input
                  type="url"
                  value={oneOffPaymentUrl}
                  onChange={(event) => setOneOffPaymentUrl(event.target.value)}
                  placeholder="https://monzo.com/pay/r/…"
                  autoComplete="off"
                  required
                />
              </label>
              <div className="field-wide">
                <button
                  type="submit"
                  className="secondary-button"
                  disabled={savingOneOff || !oneOffPaymentUrl.trim()}
                >
                  {savingOneOff ? copy.saving : copy.saveOneOffLink}
                </button>
              </div>
              {oneOffNotice ? <div className="notice ok field-wide" role="status">{oneOffNotice}</div> : null}
            </form>
          ) : null}
        </section>
      ) : null}

      {canManageReconciliation && eligibleAppointments.length >= 2 ? (
        <section className="panel payments-special-panel">
          <details className="payments-special-action">
            <summary>
              <span className="payments-summary-copy">
                <strong>{copy.groupedDepositTitle}</strong>
                <small>{language === 'ru' ? 'Редкая операция: распределить один депозит на 2-12 сеансов' : 'Occasional action: combine 2-12 sessions into one deposit'}</small>
              </span>
            </summary>
            <div className="payments-disclosure-body">
              <p className="muted">
                {language === 'ru'
                  ? 'Выберите 2-12 сеансов одного клиента и проекта. Итоговый депозит CRM рассчитывает на сервере как сумму депозитов выбранных сеансов.'
                  : 'Select 2-12 sessions from the same client and project. CRM calculates the final deposit on the server as the sum of the selected session deposits.'}
              </p>
              <div className="notice">
                {language === 'ru'
                  ? 'Предварительная сумма ниже только для удобства. Браузер не отправляет сумму или artist ID в финансовый RPC.'
                  : 'The preview below is informational only. The browser does not send an amount or artist ID to the financial RPC.'}
              </div>
              <div className="list-stack">
                {eligibleAppointments.map((appointment) => {
                  const selected = selectedGroupSessionIds.includes(appointment.id);
                  const compatible = !groupAnchor
                    || (groupAnchor.project_id === appointment.project_id && groupAnchor.client_id === appointment.client_id);
                  const depositAmount = depositAmountForAppointment(appointment, settings.deposit_tiers);
                  return (
                    <label className="list-row" key={`group-${appointment.id}`}>
                      <div>
                        <strong>{clientNames.get(appointment.client_id) ?? copy.clientUnknown}</strong>
                        <div className="muted">
                          {new Date(appointment.start_at).toLocaleString(locale)}
                          {depositAmount == null ? '' : ` · ${money(depositAmount, settings.currency || 'GBP', locale)}`}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={!settings.enabled || depositAmount == null || (!selected && (!compatible || selectedGroupSessionIds.length >= 12))}
                        onChange={() => toggleGroupAppointment(appointment)}
                        aria-label={`${language === 'ru' ? 'Выбрать сеанс' : 'Select session'} ${clientNames.get(appointment.client_id) ?? copy.clientUnknown} ${new Date(appointment.start_at).toLocaleString(locale)}`}
                      />
                    </label>
                  );
                })}
              </div>
              <div className="notice">
                {language === 'ru' ? 'Выбрано' : 'Selected'}: {selectedGroupSessionIds.length}
                {groupPreviewTotal == null ? '' : ` · ${language === 'ru' ? 'предварительно' : 'preview'} ${money(groupPreviewTotal, settings.currency || 'GBP', locale)}`}
              </div>
              <div className="button-row">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busyGroup || !settings.enabled || selectedGroupSessionIds.length < 2 || selectedGroupSessionIds.length > 12}
                  onClick={() => void requestGroupedDeposit('copy_link')}
                >
                  {busyGroup
                    ? copy.working
                    : language === 'ru' ? 'Создать общую ссылку' : 'Create combined link'}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  disabled={busyGroup || !settings.enabled || selectedGroupSessionIds.length < 2 || selectedGroupSessionIds.length > 12}
                  onClick={() => void requestGroupedDeposit('email')}
                >
                  {busyGroup
                    ? copy.working
                    : language === 'ru' ? 'Отправить общий депозит' : 'Send combined deposit'}
                </button>
                {selectedGroupSessionIds.length ? (
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busyGroup}
                    onClick={() => setSelectedGroupSessionIds([])}
                  >
                    {language === 'ru' ? 'Очистить выбор' : 'Clear selection'}
                  </button>
                ) : null}
              </div>
            </div>
          </details>
        </section>
      ) : null}

      <section className="panel payments-settings-panel">
        <details className="payments-setup-inline">
          <summary>
            <span className="payments-summary-copy">
              <strong>{copy.depositsTitle}</strong>
              <small>{settings.enabled
                ? (language === 'ru' ? 'Ссылка настроена, создание депозитов включено' : 'Link configured, deposit requests enabled')
                : (language === 'ru' ? 'Создание депозитов выключено' : 'Deposit requests disabled')}</small>
            </span>
          </summary>
          <div className="payments-disclosure-body">
            <p className="muted">{copy.depositsDescription(selectedArtist.display_name)}</p>
            {loading ? <LoadingState label={copy.loadingSettings} /> : (
              <form onSubmit={saveSettings} className="form-grid">
                <label className="field field-wide">
                  <span>{copy.reusablePaymentLink}</span>
                  <input
                    type="url"
                    value={paymentUrl}
                    onChange={(event) => setPaymentUrl(event.target.value)}
                    placeholder="https://monzo.com/pay/r/…"
                    autoComplete="off"
                    required
                  />
                </label>
                <label className="field checkbox-field">
                  <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
                  <span>{copy.enableArtist}</span>
                </label>
                <div className="notice field-wide">{copy.depositPolicyNotice}</div>
                <div className="field-wide">
                  <button type="submit" className="primary-button" disabled={saving || loading || readFailed}>
                    {saving ? copy.saving : copy.saveSettings}
                  </button>
                </div>
              </form>
            )}
          </div>
        </details>
      </section>

      {/* Configuration, not daily work. The connection, the payment link
          catalogue and the deposit policy are set once and then left alone. */}
      {canManageConnection || canManageReconciliation ? (
        <section className="panel">
          <details className="payments-setup">
            <summary>
              <span>{copy.setupTitle}</span>
            </summary>
            <p className="muted">{copy.setupDescription}</p>
          {canManageConnection ? (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>{copy.connectionTitle}</h2>
                  <p>{copy.connectionDescription(selectedArtist.display_name)}</p>
                </div>
              </div>

              {monzoNotice ? <div className="notice ok" role="status">{monzoNotice}</div> : null}
              {!MONZO_CONNECTOR_ORIGIN ? (
                <div className="notice">{copy.connectionDisabled}</div>
              ) : selectedMonzoAlias ? (
                <div className="button-row">
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => window.location.assign(
                      monzoSetupUrl(MONZO_CONNECTOR_ORIGIN, selectedMonzoAlias)
                    )}
                  >
                    {copy.manageConnection}
                  </button>
                </div>
              ) : (
                <div className="notice">{copy.noConnectorRoute}</div>
              )}
              <div className="notice">{copy.connectionSecurity}</div>
            </section>
          ) : null}
          {canManageReconciliation ? (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>{copy.catalogueTitle}</h2>
                  <p>{copy.catalogueDescription(selectedArtist.display_name)}</p>
                </div>
              </div>
              <div className="notice">{copy.catalogueSecurity}</div>
              {destinationNotice ? <div className="notice ok" role="status">{destinationNotice}</div> : null}

              {loading ? <LoadingState label={copy.loadingCatalogue} /> : destinations === null || (readFailed && destinations.length === 0) ? (
                <div className="notice warn">
                  {copy.unread}{' '}
                  {readFailed ? null : (
                    <button type="button" className="secondary-button" onClick={() => void reload(selectedArtist.id)}>{t('common.tryAgain')}</button>
                  )}
                </div>
              ) : destinations.length === 0 ? (
                <div className="notice">{copy.noDestinations}</div>
              ) : (
                <div className="list-stack">
                  {destinations.map((destination) => (
                    <div className="list-row" key={destination.destination_id}>
                      <div>
                        <strong>{money(destination.amount, destination.currency, locale)}</strong>
                        <div className="muted">
                          {copy.destinationConfigured} · {copy.destinationFingerprint} {destination.fingerprint}
                          {destination.issued_request_count > 0
                            ? ` · ${copy.destinationIssuedRequests(destination.issued_request_count)}`
                            : ''}
                        </div>
                      </div>
                      <div className="button-row">
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busyDestination !== null || savingDestination}
                          onClick={() => {
                            setDestinationAmount(String(destination.amount));
                            setDestinationUrl('');
                          }}
                        >
                          {copy.replaceDestination}
                        </button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={busyDestination !== null || savingDestination}
                          onClick={() => void archiveDestination(destination)}
                        >
                          {busyDestination === destination.destination_id ? copy.working : copy.removeDestination}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={saveDestination} className="form-grid">
                <label className="field">
                  <span>{copy.destinationAmount}</span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    value={destinationAmount}
                    onChange={(event) => setDestinationAmount(event.target.value)}
                    required
                  />
                </label>
                <label className="field field-wide">
                  <span>{copy.destinationUrl}</span>
                  <input
                    type="url"
                    value={destinationUrl}
                    onChange={(event) => setDestinationUrl(event.target.value)}
                    placeholder="https://monzo.com/pay/r/…"
                    autoComplete="off"
                    required
                  />
                </label>
                <div className="field-wide">
                  <button type="submit" className="primary-button" disabled={savingDestination}>
                    {savingDestination ? copy.saving : copy.addDestination}
                  </button>
                </div>
              </form>
            </section>
          ) : null}
          {canViewReconciliation ? (
            <section className="panel">
              <div className="panel-heading">
                <div>
                  <h2>{copy.policyTitle}</h2>
                  <p>{copy.policyDescription(selectedArtist.display_name)}</p>
                </div>
              </div>
              {policyRead === null ? <LoadingState label={copy.loadingCatalogue} /> : !policyRead ? (
                <div className="notice warn">
                  {copy.unread}{' '}
                  {readFailed ? null : (
                    <button type="button" className="secondary-button" onClick={() => void reload(selectedArtist.id)}>{t('common.tryAgain')}</button>
                  )}
                </div>
              ) : policy?.configured ? (
                <div className="notice">{copy.policyCurrent(policySummary(policy, locale, copy))}</div>
              ) : (
                <div className="notice warn">{copy.policyNotConfigured}</div>
              )}
              {policyNotice ? <div className="notice ok" role="status">{policyNotice}</div> : null}

              {!policyRead ? null : canManageReconciliation ? (
                <form onSubmit={savePolicy} className="form-grid">
                  <label className="field field-wide">
                    <span>{copy.policyMode}</span>
                    <select
                      value={policyMode}
                      onChange={(event) => setPolicyMode(event.target.value as ProjectDepositMode)}
                    >
                      <option value="percentage_of_estimate">{copy.policyModePercentage}</option>
                      <option value="fixed">{copy.policyModeFixed}</option>
                    </select>
                  </label>
                  {policyMode === 'fixed' ? (
                    <label className="field">
                      <span>{copy.policyFixedAmount}</span>
                      <input
                        type="number" min="0.01" step="0.01" inputMode="decimal"
                        value={policyFixed}
                        onChange={(event) => setPolicyFixed(event.target.value)}
                        required
                      />
                    </label>
                  ) : (
                    <label className="field">
                      <span>{copy.policyPercentage}</span>
                      <input
                        type="number" min="0.01" max="100" step="0.01" inputMode="decimal"
                        value={policyPercentage}
                        onChange={(event) => setPolicyPercentage(event.target.value)}
                        required
                      />
                    </label>
                  )}
                  <label className="field">
                    <span>{copy.policyMinimum}</span>
                    <input
                      type="number" min="0.01" step="0.01" inputMode="decimal"
                      value={policyMinimum}
                      onChange={(event) => setPolicyMinimum(event.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>{copy.policyRounding}</span>
                    <input
                      type="number" min="0.01" step="0.01" inputMode="decimal"
                      value={policyRounding}
                      onChange={(event) => setPolicyRounding(event.target.value)}
                    />
                  </label>
                  <div className="field-wide">
                    <button type="submit" className="primary-button" disabled={savingPolicy}>
                      {savingPolicy ? copy.saving : copy.savePolicy}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="notice">{copy.viewOnly}</div>
              )}
            </section>
          ) : null}
          {canViewReconciliation ? (
            <SessionPricingPanel
              artistId={selectedArtist.id}
              artistName={selectedArtist.display_name}
              canManage={canManageReconciliation}
            />
          ) : null}
          </details>
        </section>
      ) : null}

      </fieldset>

      {error ? <div className="error-banner" role="alert">{error}</div> : null}
    </div>
  );
}

/**
 * Whose payments to open on "All artists", or null to ask.
 *
 * Only signals that name one artist count: the only reachable artist, the
 * artist this operator last chose on Payments in this browser, or a single
 * 'artist' or 'owner' membership. A global owner holds an 'owner' membership
 * for every artist and the artist list is ordered by name, so "the first one"
 * would be an arbitrary artist for money operations - that case asks instead.
 * Pure, so it is tested without rendering the page.
 */
export function inferPaymentsArtist(
  artists: { id: string }[],
  memberships: { profile_id: string; artist_id: string; access_level: string; is_active: boolean }[],
  profileId: string | null,
  rememberedArtistId: string | null = null,
): string | null {
  if (artists.length === 0) return null;
  if (artists.length === 1) return artists[0].id;
  const reachable = new Set(artists.map((artist) => artist.id));
  if (rememberedArtistId && reachable.has(rememberedArtistId)) return rememberedArtistId;
  const mine = memberships.filter(
    (membership) => membership.is_active
      && membership.profile_id === profileId
      && reachable.has(membership.artist_id)
  );
  for (const level of ['artist', 'owner']) {
    const matches = mine.filter((membership) => membership.access_level === level);
    if (matches.length === 1) return matches[0].artist_id;
  }
  return null;
}

/** Per-browser memory of the last artist chosen on Payments. Convenience only. */
export const PAYMENTS_ARTIST_STORAGE_KEY = 'vishar-crm-payments-artist';

function readRememberedPaymentsArtist(): string | null {
  try { return window.localStorage.getItem(PAYMENTS_ARTIST_STORAGE_KEY); } catch { return null; }
}

function rememberPaymentsArtist(artistId: string) {
  try { window.localStorage.setItem(PAYMENTS_ARTIST_STORAGE_KEY, artistId); } catch { /* storage unavailable */ }
}
