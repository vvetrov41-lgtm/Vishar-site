// Authentication and the active CRM profile.
//
// Being signed in is not the same as having access. A Supabase Auth session
// only establishes identity; the CRM profile establishes whether that identity
// is a member of staff and what role they hold. An account with no profile, or
// with `is_active = false`, is signed in and has nothing - which is exactly
// what the database enforces too.

import { clearInboxCache } from './inbox-session';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { clearTodayCache, setTodayCacheOwner, trackTodayWrites } from './today-resource';
import { accessFingerprint, isSessionEcho, isTransientFailure, onAccessDenied, type CheckedAccess } from './session-recheck';
import { todayTiming } from './today-performance';
import { apiMessage, createApi, type Api, type CrmClient } from './api';
import { createAccountApi, type AccountApi, type AccountOverview } from './account-api';
import { createAppointmentApi, type AppointmentApi } from './appointment-api';
import { createSessionPricingApi, type SessionPricingApi } from './session-pricing';
import { createAvailabilityApi, type AvailabilityApi } from './availability-api';
import {
  createCalendarConnectionsApi,
  type CalendarConnectionsApi,
} from './calendar-connections-api';
import { createManualIntakeApi, type ManualIntakeApi } from './manual-intake-api';
import {
  createOAuthConsentApi,
  type OAuthConsentApi,
} from './oauth-consent-api';
import { createPaymentApi, type PaymentApi } from './payment-api';
import { createProjectOperationsApi, type ProjectOperationsApi } from './project-operations-api';
import { createRecordEditApi, type RecordEditApi } from './record-edit-api';
import { createWhatsAppConnectionsApi, type WhatsAppConnectionsApi } from './whatsapp-connections-api';
import { createCommunicationsApi, type CommunicationsApi } from './communications-api';
import { createEmailApi, type EmailApi } from './email-api';
import { createOutgoingReviewApi, type OutgoingReviewApi } from './outgoing-review-api';
import { createReplyDraftApi, type ReplyDraftApi } from './reply-draft-api';
import { createMessageTranslateApi, type MessageTranslateApi } from './message-translate-api';
import { createGmailMetadataApi, type GmailMetadataApi } from './gmail-metadata-api';
import { createAiIntakeApi, type AiIntakeApi } from './ai-intake-api';
import { createAttentionApi, type AttentionApi } from './attention-api';
import { createNextActionQueueApi, type NextActionQueueApi } from './next-action-queue-api';
import { createTodayPulseApi, type TodayPulseApi } from './today-pulse';
import { createVisitOutcomeApi, type VisitOutcomeApi } from './visit-outcome-api';
import { createReviewRequestsApi, type ReviewRequestsApi } from './review-requests-api';
import { createCancelledSlotApi, type CancelledSlotApi } from './cancelled-slot-api';
import { createSchedulingApi, type SchedulingApi } from './scheduling-api';
import { createInstagramConnectionsApi, type InstagramConnectionsApi } from './instagram-connections-api';
import { createInvoiceApi, type InvoiceApi } from './invoice-api';
import { createControlPlaneApi, type ControlPlaneApi } from './control-plane-api';
import { createLifecycleApi, type LifecycleApi } from './lifecycle-api';
import {createScheduledCheckinHost,type CheckinHostFactory} from './scheduled-checkin-controller';
import {discoverDueScheduledCheckins,type CheckinDueReader} from './scheduled-checkin-cancellation';
import { createPlatformApi, type PlatformApi } from './platform-api';
import { createSignupApi, type BootstrapResult, type SignupApi } from './signup-api';
import { createFinanceGoalsApi, type FinanceGoalsApi } from './finance-goals-api';
import { createStatisticsApi, type StatisticsApi } from './statistics-api';
import { createLeadMagnetsApi, type LeadMagnetsApi } from './lead-magnets-api';
import { createTelegramConnectionsApi, type TelegramConnectionsApi } from './telegram-connections-api';
import { hasMfa, needsChallenge, verifiedFactors, verifyCode, type MfaAuth } from './mfa';
import { passwordProblem } from './password';
import { clearStaffInviteUrl, signupRedirectUrl } from './supabase';
import type { ArtistMembership, Profile } from './types';

export type AccessState =
  | 'loading'
  | 'signed_out'
  | 'no_profile'   // signed in, but no readable CRM profile
  // Signed in with a readable but inactive profile. Under the current
  // `profiles_select_self` policy - which is gated on `is_active` - a
  // deactivated account cannot read its own row either, so it presents as
  // `no_profile`. This state is kept because it is the honest model of "profile
  // exists, access withdrawn" and would become reachable if that policy ever
  // widened; both outcomes deny identically.
  | 'deactivated'
  | 'password_setup'
  // Signed in with a password, and the account has a verified second factor.
  // The database refuses this session everything until the code is entered,
  // so the CRM asks for it before trying to read anything.
  | 'mfa_challenge'
  // Signed in through public signup, email address not confirmed yet. Held
  // here rather than shown the CRM: the bootstrap refuses an unconfirmed
  // address anyway, so offering the setup form would be a dead end.
  | 'verify_email'
  // Signed in, confirmed, no CRM identity yet, and signup is open. The one
  // state that leads somewhere new: the first-run setup form.
  | 'setup'
  | 'active'
  | 'unconfigured'; // the build has no Supabase URL or anon key

export type CrmApi = Api & AccountApi & AppointmentApi & AvailabilityApi & CalendarConnectionsApi & OAuthConsentApi & ManualIntakeApi & PaymentApi & InvoiceApi & ProjectOperationsApi & RecordEditApi & WhatsAppConnectionsApi & CommunicationsApi & EmailApi & OutgoingReviewApi & ReplyDraftApi & MessageTranslateApi & GmailMetadataApi & SchedulingApi & InstagramConnectionsApi & PlatformApi & TelegramConnectionsApi & ControlPlaneApi & LifecycleApi & SignupApi & StatisticsApi & FinanceGoalsApi & LeadMagnetsApi & AiIntakeApi & AttentionApi & NextActionQueueApi & TodayPulseApi & SessionPricingApi & VisitOutcomeApi & ReviewRequestsApi & CancelledSlotApi;

type PasswordUpdateAuth = CrmClient['auth'] & {
  updateUser: (attributes: { password: string }) => Promise<{ data: unknown; error: unknown }>;
};

export interface SessionValue {
  state: AccessState;
  profile: Profile | null;
  /** Optional gated per-session cancellation host, never a raw CRM client. */
  checkinHost?: CheckinHostFactory;
  checkinDue?: CheckinDueReader;
  memberships: ArtistMembership[];
  /** Names the confirmed access: it changes with the person, their role or
   *  capabilities, or the artists they reach. Anything read under another key
   *  must not be shown. */
  accessKey: string;
  /** Counts confirmed checks, so lists that access decides can follow them. */
  accessCheck: number;
  /** Records which artists the database listed for `askedUnder`, and returns the key
   *  that holds from now on, or null when access has changed since the question. A list never read is null. */
  confirmArtists: (artistIds: string[] | null, askedUnder: string) => string | null;
  /** The server's answer about this account: the user-facing role, whether it
   *  founded its own tenant, and whether it may delete itself. Null while it
   *  is loading, and after a read that failed - callers fall back to the
   *  authorization role rather than guessing a nicer answer. */
  account: AccountOverview | null;
  api: CrmApi | null;
  error: string | null;
  /** The address the current session belongs to, so the "check your email"
   *  screen can name it. Null when signed out. */
  email: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  completePasswordSetup: (password: string) => Promise<void>;
  /** Creates the Auth account and sends the confirmation email. Returns true
   *  when a session already exists (a project with confirmation switched off),
   *  false when the person must go and confirm first. */
  signUp: (email: string, password: string) => Promise<boolean>;
  resendVerification: () => Promise<void>;
  completeArtistSetup: (input: {
    displayName: string;
    businessName?: string | null;
    timezone?: string | null;
  }) => Promise<BootstrapResult>;
  refresh: () => Promise<void>;
  /** Supabase MFA controls, or null when this client cannot offer them. */
  mfa: MfaAuth | null;
  /** Whether the signed-in account has a verified second factor. Null while
   *  unknown, so nothing nags an account before the answer arrives. */
  mfaEnrolled: boolean | null;
  verifyMfa: (code: string) => Promise<void>;
}

const DENIAL_RECHECK_MS = 60_000;

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({
  client,
  teamInviteUrl = '',
  staffInviteMode = false,
  children,
}: {
  client: CrmClient | null;
  teamInviteUrl?: string;
  staffInviteMode?: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState<AccessState>(client ? 'loading' : 'unconfigured');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [memberships, setMemberships] = useState<ArtistMembership[]>([]);
  const [account, setAccount] = useState<AccountOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [inviteMode, setInviteMode] = useState(staffInviteMode);
  const [mfaEnrolled, setMfaEnrolled] = useState<boolean | null>(null);
  const mfa = useMemo<MfaAuth | null>(() => (client && hasMfa(client.auth) ? client.auth.mfa : null), [client]);

  const checkinSignoutIntent=useRef(false);
  const checkinHosts=useMemo(()=>{
    let closing=false;
    const hosts=new Set<ReturnType<typeof createScheduledCheckinHost>>();
    const allowed=(actorId:string)=>!!client&&!closing&&!checkinSignoutIntent.current&&state==='active'&&profile?.is_active===true&&actorId===profile.id&&import.meta.env.VITE_SCHEDULED_CHECKIN_CANCELLATION_ENABLED==='true';
    const due:CheckinDueReader=(actorId,artistId)=>client&&allowed(actorId)?discoverDueScheduledCheckins(client,actorId,artistId,()=>allowed(actorId)):Promise.resolve({outcome:'unavailable'});
    const factory:CheckinHostFactory=(scope,onInvalidated)=>{
      if(!client||!allowed(scope.actorId))return null;
      const host=createScheduledCheckinHost(client,scope,()=>{hosts.delete(host);onInvalidated();});
      hosts.add(host);
      return {...host,dispose(){hosts.delete(host);host.dispose();}};
    };
    return {factory,due,invalidateAll(close=true){if(close)closing=true;for(const host of [...hosts])host.invalidate();hosts.clear();}};
  },[client,profile?.id,profile?.is_active,state]);
  useEffect(()=>()=>checkinHosts.invalidateAll(false),[checkinHosts]);
  const api = useMemo<CrmApi | null>(() => {
    if (!client) return null;
    return trackTodayWrites(Object.assign(
      createApi(client, { teamInviteUrl }),
      createAccountApi(client),
      createAppointmentApi(client),
      createAvailabilityApi(client),
      createCalendarConnectionsApi(client),
      createOAuthConsentApi(client),
      createManualIntakeApi(client),
      createPaymentApi(client),
      createInvoiceApi(client),
      createProjectOperationsApi(client),
      createRecordEditApi(client),
      createWhatsAppConnectionsApi(client),
      createCommunicationsApi(client),
      createEmailApi(client),
      createOutgoingReviewApi(client),
      createReplyDraftApi(client),
      createMessageTranslateApi(client),
      createGmailMetadataApi(client),
      createAiIntakeApi(client),
      createAttentionApi(client),
      createNextActionQueueApi(client),
      createTodayPulseApi(client),
      createVisitOutcomeApi(client),
      createReviewRequestsApi(client),
      createCancelledSlotApi(client),
      createSchedulingApi(client),
      createInstagramConnectionsApi(client),
      createPlatformApi(client),
      createControlPlaneApi(client),
      createTelegramConnectionsApi(client),
      createLifecycleApi(client),
      createSignupApi(client),
      createStatisticsApi(client),
      createFinanceGoalsApi(client),
      createLeadMagnetsApi(client),
      createSessionPricingApi(client),
    ));
  }, [client, teamInviteUrl]);

  // Only the newest check may write: an answer about the previous account must
  // not land after a sign-out or an account switch.
  const checks = useRef(0);
  const viewer = useRef<string | null>(null);
  const role = useRef<string | null>(null);
  const confirmed = useRef<ArtistMembership[]>([]);
  const checked = useRef<CheckedAccess | null>(null);
  const access = useRef<{ generation: number; key: string; fingerprint: string | null; artists: string | null }>(
    { generation: 0, key: '0', fingerprint: null, artists: null });
  const [accessKey, setAccessKey] = useState('0');
  const [accessCheck, setAccessCheck] = useState(0);
  /** Starts a new generation: nothing read before it, or still on its way, is used after. */
  const renewAccess = useCallback((fingerprint: string | null, artists: string | null = null) => {
    const generation = access.current.generation + 1;
    const key = String(generation);
    access.current = { generation, key, fingerprint, artists };
    setTodayCacheOwner(`${viewer.current}#${key}`);
    clearTodayCache();
    setAccessKey(key);
  }, []);
  /** Drops everything remembered for the previous person, or for withdrawn access. */
  const forgetViewer = useCallback((next: string | null) => {
    // A page reload starts with nobody known: the remembered inbox position is
    // this person's own and stays.
    if (viewer.current !== null) clearInboxCache();
    viewer.current = next;
    checked.current = null;
    renewAccess(null);
  }, [renewAccess]);
  /** Takes the last person off the screen at once, before anything is asked about the next. */
  const dropActor = useCallback((next: string | null) => {
    forgetViewer(next);
    setProfile(null);
    setMemberships([]);
    setAccount(null);
    setEmail(null);
    setMfaEnrolled(null);
    setState(next === null ? 'signed_out' : 'loading');
  }, [forgetViewer]);
  /** What the database has just confirmed this person may do. */
  const admit = useCallback((found: Profile, granted: ArtistMembership[]) => {
    const fingerprint = accessFingerprint(found, granted);
    if (fingerprint !== access.current.fingerprint) {
      if (access.current.fingerprint !== null) clearInboxCache();
      renewAccess(fingerprint);
    }
    setProfile(found);
    setMemberships(granted);
    confirmed.current = granted;
  }, [renewAccess]);
  const confirmArtists = useCallback((artistIds: string[] | null, askedUnder: string) => {
    if (askedUnder !== access.current.key) return null;
    if (artistIds === null) return askedUnder;
    const artists = [...artistIds].sort().join(',');
    if (access.current.artists !== null && access.current.artists !== artists) {
      clearInboxCache();
      renewAccess(access.current.fingerprint, artists);
    }
    access.current.artists = artists;
    return access.current.key;
  }, [renewAccess]);

  const load = useCallback(async () => {
    const check = ++checks.current;
    const superseded = () => check !== checks.current;
    if (!client || !api) {
      setMemberships([]);
      setAccount(null);
      setState('unconfigured');
      return;
    }

    const { data } = await client.auth.getSession();
    if (superseded()) return;
    const user = data?.session?.user;
    const userId = user?.id;
    if (!userId) {
      dropActor(null);
      return;
    }
    if (viewer.current === null) forgetViewer(userId);
    // Another account in this browser: nothing of the last one stays up.
    else if (viewer.current !== userId) dropActor(userId);
    setEmail(typeof user?.email === 'string' ? user.email : null);
    // The same person, already let in: a lost connection is not a withdrawal.
    const known = checked.current !== null;

    if (mfa) {
      try {
        const challenge = await needsChallenge(mfa);
        if (superseded()) return;
        if (challenge) {
          forgetViewer(userId);
          setProfile(null);
          setMemberships([]);
          setAccount(null);
          setMfaEnrolled(true);
          setState('mfa_challenge');
          return;
        }
      } catch {
        // The assurance level is read from the local session. If even that
        // fails, carry on: the database still refuses an unverified session.
      }
    }

    try {
      const found = await api.currentProfile(userId);
      if (superseded()) return;
      if (!found) {
        if (known) setState('loading');
        forgetViewer(userId);
        setProfile(null);
        setMemberships([]);
        setAccount(null);

        // No CRM identity. Three different situations look identical from
        // here, and telling them apart is the whole of the signup gate.
        //
        // An unconfirmed address is held first, because the bootstrap refuses
        // it server-side; offering the setup form would be a form that cannot
        // succeed. Then, and only when the database says signup is open, this
        // is somebody who has just arrived and needs to set themselves up.
        // Otherwise it is what it has always been: an account with no access.
        if (!user?.email_confirmed_at) {
          setState('verify_email');
          return;
        }

        const policy = await api.selfServiceSignupPolicy();
        if (superseded()) return;
        setState(policy.is_open ? 'setup' : 'no_profile');
        return;
      }
      if (!found.is_active) {
        forgetViewer(userId);
        setProfile(found);
        setMemberships([]);
        setAccount(null);
        setState('deactivated');
        return;
      }

      // A changed role counts at once, with no capability until those are read.
      if (known && role.current !== found.role) admit(found, []);
      role.current = found.role;

      // Three independent reads, so they do not wait for each other.
      const [nextMemberships, nextAccount, nextEnrolled] = await Promise.all([
        // Not api.listTeamMemberships(): that calls list_team_memberships(),
        // an owner-only RPC that raises for every other role. A booking
        // manager's own scoped capabilities are readable directly, without
        // any RPC, under the existing `artist_memberships` RLS policy
        // (`profile_id = auth.uid() AND is_active_user()`) - the `.eq`
        // filters here mirror that policy rather than substitute for it, so
        // this reads exactly the caller's own active memberships either way.
        (async () => {
          const { data: rows, error: refused } = await client
            .from('artist_memberships')
            .select('profile_id, artist_id, access_level, can_view_finance, can_manage_finance, can_manage_sessions, can_manage_integrations, is_active')
            .eq('profile_id', found.id)
            .eq('is_active', true);
          if (refused) throw refused;
          return (rows ?? []) as ArtistMembership[];
          // Membership flags only shape the visible navigation. If this read
          // is refused, hide scoped affordances rather than widening access.
        })().catch((cause: unknown) => (known && isTransientFailure(cause) ? undefined : [])),
        // Only a label and a Danger zone depend on this. A failure leaves the
        // interface saying what it said before the server was asked - the
        // authorization role - rather than guessing at a friendlier answer.
        api.accountOverview().catch((cause: unknown) => (known && isTransientFailure(cause) ? undefined : null)),
        mfa
          ? verifiedFactors(mfa).then((factors) => factors.length > 0).catch(() => (known ? undefined : null))
          : undefined,
      ]);
      if (superseded()) return;
      admit(found, nextMemberships ?? confirmed.current);
      if (nextAccount !== undefined) setAccount(nextAccount);
      if (nextEnrolled !== undefined) setMfaEnrolled(nextEnrolled);

      if (!known) todayTiming('auth_ready', performance.now());
      checked.current = { userId, token: data.session?.access_token ?? null,
        // Capabilities that could not be read after a role change are asked for on the next return.
        at: nextMemberships === undefined && confirmed.current.length === 0 ? -Infinity : Date.now() };
      setAccessCheck((count) => count + 1);
      setState(inviteMode ? 'password_setup' : 'active');
    } catch (cause) {
      if (superseded()) return;
      // Someone already let in keeps their screen through a timeout or a lost
      // connection: the database still decides every read behind it.
      if (checked.current !== null && isTransientFailure(cause)) return;
      // Otherwise a profile that cannot be read is treated as no access: the
      // safe reading of "the database would not tell me who you are" is that
      // you are not staff.
      forgetViewer(userId);
      setProfile(null);
      setMemberships([]);
      setAccount(null);
      setState('no_profile');
    }
  }, [client, api, inviteMode, mfa, forgetViewer, dropActor, admit]);

  useEffect(() => {
    void load();
    if (!client) return undefined;
    const { data } = client.auth.onAuthStateChange((event, session) => {
      // The first check above already answers for the session found at start.
      if (event === 'INITIAL_SESSION') return;
      if (event === 'SIGNED_IN' && isSessionEcho(checked.current, session)) return;
      // The event itself names who is signed in now. getSession may be slow, and
      // the last person must not stay on screen until it answers.
      const actor = session?.user?.id;
      if (event === 'SIGNED_OUT') dropActor(null);
      else if (actor && viewer.current !== null && actor !== viewer.current) dropActor(actor);
      else if (event === 'USER_UPDATED') clearTodayCache();
      void load();
    });
    return () => data.subscription.unsubscribe();
  }, [client, load, dropActor]);

  // A refused read may mean access was withdrawn since the last check. Some
  // refusals are ordinary, so they cause at most one check a minute.
  const askedAt = useRef(-Infinity);
  useEffect(() => onAccessDenied(() => {
    if (checked.current === null || performance.now() - askedAt.current < DENIAL_RECHECK_MS) return;
    askedAt.current = performance.now();
    void load();
  }), [load]);

  const signIn = useCallback(async (email: string, password: string) => {
    if (!client) throw new Error(apiMessage('The CRM is not configured.'));
    setError(null);
    const result = await client.auth.signInWithPassword({ email, password });
    if (result.error) {
      // Deliberately generic: distinguishing "no such account" from "wrong
      // password" tells an attacker which addresses are staff addresses.
      setError(apiMessage('That email address and password did not match.'));
      throw new Error('sign in failed');
    }
    checkinSignoutIntent.current=false;
    await load();
  }, [client, load]);

  const verifyMfa = useCallback(async (code: string) => {
    if (!mfa) throw new Error('two_factor_unavailable');
    await verifyCode(mfa, code);
    await load();
  }, [mfa, load]);

  const signOut = useCallback(async () => {
    checkinSignoutIntent.current=true;
    checkinHosts.invalidateAll();
    checks.current += 1;
    if (!client) return;
    // Off the screen now, not when the Auth server has answered.
    dropActor(null);
    // The sign-in form waits for it: finishing late, this would end a new session.
    setState('loading');
    try {
      await client.auth.signOut();
    } finally {
      setState('signed_out');
    }
    if (inviteMode) {
      clearStaffInviteUrl();
      setInviteMode(false);
    }
  }, [client, inviteMode, checkinHosts, dropActor]);

  const completePasswordSetup = useCallback(async (password: string) => {
    if (!client || !inviteMode || state !== 'password_setup' || !profile?.is_active) {
      throw new Error('Password setup is not available for this session.');
    }
    if (passwordProblem(password) === 'length') {
      throw new Error('Choose a password between 12 and 128 characters.');
    }

    // Password mutation is intentionally kept in the Auth-only session layer.
    // It is not added to the general CRM data client used by pages/workflows.
    const auth = client.auth as PasswordUpdateAuth;
    const updated = await auth.updateUser({ password });
    if (updated.error) {
      throw new Error(apiMessage('Could not set that password. Choose a stronger password and try again.'));
    }

    // End the invitation-derived session. The next access must prove the new
    // password through the ordinary signInWithPassword path.
    const signedOut = await client.auth.signOut();
    if (signedOut.error) {
      throw new Error('The password was saved, but the invitation session could not be closed. Try again before continuing.');
    }

    clearStaffInviteUrl();
    setInviteMode(false);
    setError(null);
    setProfile(null);
    setMemberships([]);
    setAccount(null);
    setState('signed_out');
  }, [client, inviteMode, profile, state]);

  // Public signup. Auth only: this creates an identity and nothing in the CRM.
  // The tenant is created later, by public.bootstrap_artist_account, and only
  // once the address has been confirmed.
  const signUp = useCallback(async (address: string, password: string) => {
    if (!client) throw new Error(apiMessage('The CRM is not configured.'));
    if (typeof client.auth.signUp !== 'function') {
      throw new Error(apiMessage('The CRM is not configured.'));
    }
    setError(null);

    const problem = passwordProblem(password);
    if (problem === 'length') {
      throw new Error('Choose a password between 12 and 128 characters.');
    }

    const emailRedirectTo = typeof window === 'undefined'
      ? undefined
      : signupRedirectUrl(window.location.origin);
    const result = await client.auth.signUp({
      email: address,
      password,
      options: { emailRedirectTo },
    });
    if (result.error) {
      // A pending signup may already own this Auth address because a previous
      // confirmation message was sent. Recover by asking Auth to issue a fresh
      // signup link. The browser still gets the same generic outcome, so this
      // does not become an account-existence oracle.
      if (typeof client.auth.resend !== 'function') {
        throw new Error('That did not work. Check the address and try again, or sign in if you already have an account.');
      }
      const resent = await client.auth.resend({
        type: 'signup',
        email: address,
        options: { emailRedirectTo },
      });
      if (resent.error) {
        throw new Error('That did not work. Check the address and try again, or sign in if you already have an account.');
      }
      setEmail(address);
      return false;
    }

    setEmail(address);
    // Supabase returns a session immediately only when the project does not
    // require confirmation. Both outcomes are correct; the caller decides
    // which screen follows.
    const confirmed = Boolean(result.data?.session);
    if (confirmed) await load();
    return confirmed;
  }, [client, load]);

  const resendVerification = useCallback(async () => {
    if (!client || !email) throw new Error('There is no address to send to.');
    if (typeof client.auth.resend !== 'function') {
      throw new Error('There is no address to send to.');
    }
    const result = await client.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: typeof window === 'undefined'
          ? undefined
          : signupRedirectUrl(window.location.origin),
      },
    });
    if (result.error) {
      throw new Error('Could not send another email just now. Wait a minute and try again.');
    }
  }, [client, email]);

  // First run. One call creates the whole tenant, and calling it twice returns
  // the first answer - so a double submit, a refreshed tab or a retried
  // request all land on the same CRM rather than a second one.
  const completeArtistSetup = useCallback(async (input: {
    displayName: string;
    businessName?: string | null;
    timezone?: string | null;
  }) => {
    if (!api) throw new Error(apiMessage('The CRM is not configured.'));
    const result = await api.bootstrapArtistAccount(input);
    await load();
    return result;
  }, [api, load]);

  const value = useMemo<SessionValue>(
    () => ({
      state,
      profile,
      checkinHost: state==='active'&&profile?.is_active?checkinHosts.factory:undefined,
      checkinDue: state==='active'&&profile?.is_active?checkinHosts.due:undefined,
      memberships,
      accessKey,
      accessCheck,
      confirmArtists,
      account,
      api,
      error,
      email,
      signIn,
      signOut,
      completePasswordSetup,
      signUp,
      resendVerification,
      completeArtistSetup,
      refresh: load,
      mfa,
      mfaEnrolled,
      verifyMfa,
    }),
    [
      state, profile, memberships, accessKey, accessCheck, confirmArtists, account, api, error, email, checkinHosts,
      signIn, signOut, completePasswordSetup,
      signUp, resendVerification, completeArtistSetup, load,
      mfa, mfaEnrolled, verifyMfa,
    ]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Optional session context for reusable read-only row components.
 * A row rendered outside SessionProvider must never attempt a finance fetch.
 */
export function useOptionalSession(): SessionValue | null {
  return useContext(SessionContext);
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

export function useApi(): CrmApi {
  const { api } = useSession();
  if (!api) throw new Error(apiMessage('The CRM is not configured.'));
  return api;
}
