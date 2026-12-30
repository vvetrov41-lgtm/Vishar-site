// Coming back to Today: from another section, from another browser tab, after a
// write, after a failure and as somebody else.
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { VisitOutcomeCard } from '../components/VisitOutcomeCard';
import type { CrmClient } from '../lib/api';
import { RouterProvider } from '../lib/router';
import { ArtistScopeProvider, useArtistScope } from '../lib/artist-scope';
import { SessionProvider, useSession } from '../lib/session';
import { ACCESS_RECHECK_MS, isSessionEcho, isTransientFailure } from '../lib/session-recheck';
import { SurfaceProvider } from '../lib/surface';
import { clearTodayCache, setTodayCacheOwner, trackTodayWrites, useTodayResource, useTodayView } from '../lib/today-resource';
import { CLIENT_ID, KRISTINA_ARTIST_ID, MEMBERSHIPS, PROFILES, VLADIMIR_ARTIST_ID, createFakeClient, type FakeClientOptions } from './fixtures';

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const DENIED = { code: '42501', message: 'permission denied' };
const pulse = (subject: string) => ({
  enabled: true, generated_at: '2026-09-01T08:00:00Z', artists: [], items: [{
    key: subject, kind: 'conflict', artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, subject,
    href: `/clients/${CLIENT_ID}`, urgent: false, detail: 'deposit_paid_without_booking', acknowledgement: null,
  }],
});
type Calls = { name: string; args: Record<string, unknown> | undefined }[];
type Role = 'owner' | 'booking_manager';

/** One browser whose signed-in account, token and answers the test controls. */
function browser(accounts: Partial<Record<Role, FakeClientOptions>>, ui: ReactNode = <App />) {
  const clients = Object.fromEntries(Object.entries(accounts).map(([role, options]) => [role, createFakeClient(options)])) as Record<Role, CrmClient>;
  const reads: string[] = [];
  let listener: (event: string, session: unknown) => void = () => {};
  const world = {
    role: Object.keys(accounts)[0] as Role | null, token: 't1', failProfile: null as unknown, profile: undefined as unknown, failures: {} as Record<string, unknown>, holdProfile: null as Promise<void> | null, holdSession: null as Promise<void> | null, holdSignOut: null as Promise<void> | null, reads,
    session() {
      return world.role && { access_token: world.token, user: { id: PROFILES[world.role].id, email: PROFILES[world.role].email, email_confirmed_at: '2026-01-01T00:00:00Z' } };
    },
    emit: (event: string) => act(async () => { listener(event, world.session()); }),
  };
  const active = () => clients[world.role ?? (Object.keys(clients)[0] as Role)];
  const client = {
    from(table: string) {
      reads.push(table);
      if (table === 'profiles') {
        const query = active().from(table) as any;
        const single = query.maybeSingle;
        const fail = world.failProfile; const hold = world.holdProfile;
        query.maybeSingle = async () => { await hold; return fail ? { data: null, error: fail } : world.profile !== undefined ? { data: world.profile, error: null } : single(); };
        return query;
      }
      const failure = world.failures[table];
      if (failure) {
        const refused: any = new Proxy({}, { get: (_target, name) => (name === 'then'
          ? (done: (value: unknown) => unknown) => Promise.resolve({ data: null, error: failure }).then(done) : () => refused) });
        return refused;
      }
      return active().from(table);
    },
    rpc: (name: string, args?: Record<string, unknown>) => active().rpc(name, args),
    storage: { from: (bucket: string) => (active() as any).storage.from(bucket) },
    auth: {
      getSession: async () => { await world.holdSession; return { data: { session: world.session() }, error: null }; },
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => { await world.holdSignOut; world.role = null; return { error: null }; },
      onAuthStateChange: (next: typeof listener) => { listener = next; return { data: { subscription: { unsubscribe: () => {} } } }; },
    },
  } as unknown as CrmClient;
  render(
    <SurfaceProvider surface="internal"><SessionProvider client={client}><RouterProvider initialPath="/">{ui}</RouterProvider></SessionProvider></SurfaceProvider>,
  );
  return world;
}
const pulses = (calls: Calls) => calls.filter((call) => call.name === 'get_today_pulse').length;
const comeBack = () => act(async () => {
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
});
const open = (name: string) => fireEvent.click(screen.getAllByRole('link', { name })[0]);
/** Lets started reads finish without waiting for any one of them. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01T08:00:00Z') });
});
afterEach(() => { clearTodayCache(); vi.useRealTimers(); });

describe('returning to the browser tab', () => {
  it('treats the repeated SIGNED_IN of supabase-js as nothing new', async () => {
    const rpcCalls: Calls = [];
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcCalls } });
    await screen.findByText('Alpha row');
    await settle();
    const before = world.reads.length + rpcCalls.length;
    await world.emit('SIGNED_IN');
    await comeBack();
    await settle();
    expect(screen.getByText('Alpha row')).toBeVisible();
    expect(world.reads.length + rpcCalls.length).toBe(before);
  });

  it('reads the pulse once, behind the list, when it is out of date', async () => {
    const rpcCalls: Calls = [];
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcCalls } });
    await screen.findByText('Alpha row');
    await settle();
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    const profiles = world.reads.filter((table) => table === 'profiles').length;
    await world.emit('SIGNED_IN');
    await comeBack();
    expect(screen.getByText('Alpha row')).toBeVisible();
    await settle();
    expect(pulses(rpcCalls)).toBe(2);
    expect(world.reads.filter((table) => table === 'profiles')).toHaveLength(profiles);
  });

  it('checks access again on a new token, keeping the screen through a timeout but not a refusal', async () => {
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row') } });
    await screen.findByText('Alpha row');
    world.token = 't2'; world.failProfile = TIMEOUT;
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(screen.getByText('Alpha row')).toBeVisible();
    world.failProfile = { code: '42501', message: 'permission denied' };
    await world.emit('TOKEN_REFRESHED');
    await waitFor(() => expect(screen.queryByText('Alpha row')).not.toBeInTheDocument());
  });
});

describe('returning from another section', () => {
  it('reads again after a write, and not otherwise', async () => {
    const rpcCalls: Calls = [];
    browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcCalls } });
    await screen.findByText('Alpha row');
    await settle();
    open('Clients');
    await waitFor(() => expect(screen.queryByText('Alpha row')).not.toBeInTheDocument());
    open('Today');
    expect(screen.getByText('Alpha row')).toBeVisible();
    await settle();
    expect(pulses(rpcCalls)).toBe(1);
  });

  it('marks Today out of date for any method that is not a read, even a failed one', async () => {
    const api = trackTodayWrites({
      listThings: async () => 'rows', saveThing: async () => 'saved', removeThing: async () => { throw new Error('unknown outcome'); },
    });
    const loader = vi.fn(async () => 'data');
    const visit = async () => {
      const hook = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader));
      await waitFor(() => expect(hook.result.current.loading).toBe(false));
      hook.unmount();
    };
    await visit(); await api.listThings(); await visit();
    expect(loader).toHaveBeenCalledTimes(1);
    await api.saveThing(); await visit();
    expect(loader).toHaveBeenCalledTimes(2);
    await api.removeThing().catch(() => {}); await visit();
    expect(loader).toHaveBeenCalledTimes(3);
  });
});

describe('what Today reads and what a failure costs', () => {
  it('leaves the fallback sources alone while the server pulse is enabled', async () => {
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row') } });
    await screen.findByText('Alpha row');
    await settle();
    for (const table of ['integration_outbox', 'follow_ups', 'projects', 'gmail_client_metadata_snapshots']) expect(world.reads).not.toContain(table);
  });

  it('keeps the previous list, and says so, when a refresh fails', async () => {
    let fail = false;
    browser({ owner: { role: 'owner', rpcHandlers: { get_today_pulse: () => (fail ? { data: null, error: TIMEOUT } : { data: pulse('Alpha row'), error: null }) } } });
    await screen.findByText('Alpha row');
    fail = true;
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    expect(await screen.findByText(/Could not refresh Today/)).toBeVisible();
    expect(screen.getByText('Alpha row')).toBeVisible();
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
  });

  it('shows the browser list and names the gap when the pulse and one source fail', async () => {
    browser({ owner: { role: 'owner', failTable: 'enquiries', rpcHandlers: { get_today_pulse: () => ({ data: null, error: TIMEOUT }) } } });
    expect(await screen.findByText(/Part of Today could not be read/)).toBeVisible();
    expect(screen.queryByText('All clear')).not.toBeInTheDocument();
  });
});

describe('one person at a time', () => {
  it('shows nothing of the previous account after a switch', async () => {
    const world = browser({
      owner: { role: 'owner', todayPulse: pulse('Alpha row') },
      booking_manager: { role: 'booking_manager', todayPulse: pulse('Bravo row') },
    });
    await screen.findByText('Alpha row');
    let release!: () => void;
    world.holdProfile = new Promise((done) => { release = done; });
    world.role = 'booking_manager'; world.token = 'b1';
    await world.emit('SIGNED_IN');
    expect(screen.queryByText('Alpha row')).not.toBeInTheDocument();
    await act(async () => { release(); });
    expect(await screen.findByText('Bravo row')).toBeVisible();
    expect(screen.queryByText('Alpha row')).not.toBeInTheDocument();
  });

  it('ignores an access check that answers after sign-out', async () => {
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row') } });
    await screen.findByText('Alpha row');
    let release!: () => void;
    world.holdProfile = new Promise((done) => { release = done; });
    world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    world.role = null;
    await world.emit('SIGNED_OUT');
    await act(async () => { release(); });
    await settle();
    expect(screen.queryByText('Alpha row')).not.toBeInTheDocument();
    expect(document.querySelector('#password')).not.toBeNull();
  });

  it.each([['SIGNED_OUT', null], ['SIGNED_IN', 'booking_manager'], ['TOKEN_REFRESHED', 'booking_manager']] as const)(
    'takes the last person off the screen on %s before getSession answers', async (event, next) => {
      const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row') }, booking_manager: { role: 'booking_manager', todayPulse: pulse('Beta row') } });
      await screen.findByText('Alpha row');
      await settle();
      let answer!: () => void;
      world.holdSession = new Promise((done) => { answer = done; });
      world.role = next;
      await world.emit(event);
      expect(document.body.textContent).not.toContain('Alpha row');
      expect(document.body.textContent).not.toContain(PROFILES.owner.display_name);
      expect(document.querySelector('#password') !== null).toBe(next === null);
      await act(async () => { answer(); });
      if (next) expect(await screen.findByText('Beta row')).toBeVisible();
      else { await settle(); expect(document.querySelector('#password')).not.toBeNull(); }
      expect(document.body.textContent).not.toContain('Alpha row');
    });

  it('takes the screen away on Sign out before the Auth server answers, and reads nothing more', async () => {
    const rpcCalls: Calls = []; let leave!: () => Promise<void>;
    const Leave = () => { leave = useSession().signOut; return <App />; };
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcCalls } }, <Leave />);
    await screen.findByText('Alpha row');
    await settle();
    let answer!: () => void;
    world.holdSignOut = new Promise((done) => { answer = done; });
    const before = rpcCalls.length;
    let left!: Promise<void>;
    await act(async () => { left = leave(); });
    await settle();
    expect(document.querySelector('#password')).toBeNull();
    expect(document.body.textContent).not.toContain('Alpha row');
    expect(document.body.textContent).not.toContain(PROFILES.owner.display_name);
    expect(rpcCalls).toHaveLength(before);
    await act(async () => { answer(); await left; });
    expect(document.querySelector('#password')).not.toBeNull();
  });

  it('never hands a snapshot or a view to another user or a late answer to the next one', async () => {
    const api = {};
    let answer!: (value: string) => void;
    setTodayCacheOwner('user-a');
    const first = renderHook(() => ({
      data: useTodayResource(api, 'all', 'pulse', () => new Promise<string>((done) => { answer = done; })), view: useTodayView(api, 'all', 'group', 'none'),
    }));
    await settle();
    act(() => first.result.current.view[1]('messages'));
    first.unmount();
    setTodayCacheOwner('user-b');
    const second = renderHook(() => ({ data: useTodayResource(api, 'all', 'pulse', () => new Promise<string>(() => {})), view: useTodayView(api, 'all', 'group', 'none') }));
    await act(async () => answer('rows of user a'));
    expect(second.result.current.data.data).toBeNull();
    expect(second.result.current.view[0]).toBe('none');
    second.unmount();
    setTodayCacheOwner(null);
  });
});

describe('what counts as news about the session', () => {
  const session = { access_token: 't1', user: { id: 'u1' } };
  const checked = { userId: 'u1', token: 't1', at: 0 };
  it.each([
    ['same user and token', checked, session, 1000, true],
    ['nobody checked yet', null, session, 1000, false],
    ['another user', checked, { ...session, user: { id: 'u2' } }, 1000, false],
    ['a new token', checked, { ...session, access_token: 't2' }, 1000, false],
    ['an old check', checked, session, ACCESS_RECHECK_MS, false],
  ])('%s', (_name, known, next, now, echo) => expect(isSessionEcho(known, next, now)).toBe(echo));

  it.each([
    [TIMEOUT, true], [{ code: 'PGRST003', message: '' }, true], [new TypeError('Failed to fetch'), true],
    [{ code: '42501', message: 'timeout' }, false], [{ code: 'PGRST301', message: 'JWT expired' }, false], [new Error('odd'), false], [null, false],
  ])('failure %j is transient: %s', (cause, transient) => expect(isTransientFailure(cause)).toBe(transient));
});

describe('the same person with changed access', () => {
  const VISIT = '55555555-5555-4555-8555-555555555501';
  const visitPulse = { ...pulse('Alpha row'), items: [...pulse('Alpha row').items, {
    key: `visit-outcome-${VISIT}`, kind: 'visit_outcome', section: 'visit_outcomes', reason: 'visit_outcome_auto_completed',
    artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, subject: 'Visit Client', href: `/appointments/${VISIT}`,
    at: '2026-08-31T16:00:00Z', detail: 'tattoo_session', acknowledgement: null, urgent: false,
  }] };
  const visit = (finance: boolean) => ({ data: {
    session: { id: VISIT, artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, client_name: 'Visit Client', appointment_type: 'tattoo_session',
      status: 'completed', start_at: '2026-08-31T09:00:00Z', end_at: '2026-08-31T16:00:00Z', scheduled_minutes: 420,
      project_id: null, enquiry_id: null, enquiry_status: null, currency: 'GBP', payment_status: 'deposit_paid' },
    outcome: null, version: 0, bookings: null, aftercare_sent: true, needs_review: true, server_time: '2026-09-01T08:00:00Z',
    finance: finance ? { currency: 'GBP', price: null, stored_price: null, deposit_paid: 250, invoiced_paid: 0, due: null, warnings: [],
      session_invoice_count: 0, payable_invoice_id: null, hourly_rate: 140, project_currency: 'GBP' } : null,
    can: { record: true, finance, follow_up: true, view_finance: finance },
  }, error: null });
  const grant = (finance: boolean) => MEMBERSHIPS.filter((row) => row.profile_id === PROFILES.booking_manager.id)
    .map((row) => ({ ...row, can_view_finance: finance, can_manage_finance: finance }));
  function gate() { let open!: () => void; const wait = new Promise<void>((done) => { open = done; }); return { wait, open }; }
  const main = () => document.querySelector('#main')?.textContent ?? '';

  it('removes finance from a visit at once, and a late answer cannot bring it back', async () => {
    const late = gate(); const next = gate();
    let mode: 'first' | 'late' | 'next' = 'first';
    const options: FakeClientOptions = { role: 'booking_manager', membershipOverrides: grant(true), rpcHandlers: {
      get_today_pulse: () => ({ data: visitPulse, error: null }),
      get_visit_outcome_context: async () => {
        if (mode === 'first') return visit(true);
        if (mode === 'late') { await late.wait; return visit(true); }
        await next.wait; return visit(false);
      },
    } };
    const world = browser({ booking_manager: options });
    await waitFor(() => expect(main()).toContain('£250'));
    await settle();
    // A read under the old rights is on its way when they are withdrawn.
    mode = 'late';
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    mode = 'next';
    options.membershipOverrides = grant(false);
    world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(main()).not.toContain('£250');
    await act(async () => { late.open(); });
    await settle();
    expect(main()).not.toContain('£250');
    await act(async () => { next.open(); });
    await waitFor(() => expect(main()).toContain('Visit Client'));
    // Leaving and returning does not find the old answer either.
    open('Clients'); await settle(); open('Today'); await settle();
    expect(main()).toContain('Visit Client');
    expect(main()).not.toContain('£250');
  });

  it('empties a mounted card and its half-filled form, wherever the card is', async () => {
    const next = gate(); let hold = false;
    const options: FakeClientOptions = { role: 'booking_manager', membershipOverrides: grant(true), rpcHandlers: {
      get_visit_outcome_context: async () => { if (hold) { await next.wait; return visit(false); } return visit(true); },
    } };
    const Active = () => (useSession().state === 'active' ? <VisitOutcomeCard sessionId={VISIT} mode="panel" /> : null);
    const world = browser({ booking_manager: options }, <Active />);
    await screen.findByText(/£250/);
    fireEvent.click(screen.getByRole('button', { name: /happened|attended|came/i }));
    expect(document.querySelectorAll('input').length).toBeGreaterThan(0);
    hold = true; options.membershipOverrides = grant(false); world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(document.body.textContent).not.toContain('£250');
    expect(document.querySelectorAll('input')).toHaveLength(0);
    await act(async () => { next.open(); });
    await settle();
    expect(document.body.textContent).not.toContain('£250');
  });

  it('never renders a lost artist under the new access', async () => {
    const reachable = [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID];
    const renders: { key: string; selected: string | null; artists: number }[] = [];
    let choose!: (id: string) => void;
    const Probe = () => {
      const scope = useArtistScope(); const { accessKey } = useSession();
      choose = scope.setSelectedArtistId;
      renders.push({ key: accessKey, selected: scope.selectedArtistId, artists: scope.artists.length });
      return null;
    };
    const Active = () => (useSession().state === 'active' ? <ArtistScopeProvider><Probe /></ArtistScopeProvider> : null);
    const options: FakeClientOptions = { role: 'booking_manager', membershipOverrides: grant(true), accessibleArtistIds: reachable };
    const world = browser({ booking_manager: options }, <Active />);
    await waitFor(() => expect(renders.at(-1)?.artists).toBe(2));
    act(() => choose(KRISTINA_ARTIST_ID));
    const { key } = renders.at(-1)!;
    expect(renders.at(-1)!.selected).toBe(KRISTINA_ARTIST_ID);
    reachable.splice(1, 1); options.membershipOverrides = grant(false); world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await waitFor(() => expect(renders.at(-1)?.artists).toBe(1));
    const after = renders.filter((row) => row.key !== key);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((row) => row.selected !== null || row.artists === 2)).toEqual([]);
  });

  // The old list may land at any point between the confirmed change and React's render of it.
  it.each(Array.from({ length: 13 }, (_, ticks) => ticks))('ignores an artist list asked for under the previous access (%i ticks later)', async (ticks) => {
    const slow = gate(); const rights = gate(); let mode: 'ok' | 'slow' | 'timeout' = 'ok';
    const both = [{ id: VLADIMIR_ARTIST_ID, is_active: true, display_name: 'V' }, { id: KRISTINA_ARTIST_ID, is_active: true, display_name: 'K' }];
    const seen: { key: string; selected: string | null; artists: number }[] = [];
    let choose!: (id: string) => void;
    const Probe = () => {
      const scope = useArtistScope(); choose = scope.setSelectedArtistId;
      seen.push({ key: useSession().accessKey, selected: scope.selectedArtistId, artists: scope.artists.length });
      return null;
    };
    const Active = () => (useSession().state === 'active' ? <ArtistScopeProvider><Probe /></ArtistScopeProvider> : null);
    const options: FakeClientOptions = { role: 'booking_manager', membershipOverrides: grant(true), rpcHandlers: { list_accessible_artists: async () => {
      if (mode === 'timeout') return { data: null, error: TIMEOUT };
      if (mode === 'slow') await slow.wait;
      return { data: both, error: null };
    } } };
    const world = browser({ booking_manager: options }, <Active />);
    await waitFor(() => expect(seen.at(-1)?.artists).toBe(2));
    act(() => choose(KRISTINA_ARTIST_ID));
    const { key } = seen.at(-1)!;
    // The same access checked again: its list is still on the way when rights change.
    mode = 'slow'; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    mode = 'timeout'; options.membershipOverrides = grant(false); world.token = 't3';
    options.tableBarrier = { artist_memberships: rights.wait };
    await world.emit('TOKEN_REFRESHED');
    await settle();
    await act(async () => {
      rights.open();
      for (let tick = 0; tick < ticks; tick += 1) await null;
      slow.open();
      for (let tick = 0; tick < 40; tick += 1) await null;
    });
    await settle();
    const after = seen.filter((row) => row.key !== key);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((row) => row.selected !== null || row.artists > 0)).toEqual([]);
  });

  it('asks for capabilities again when they timed out after a role change', async () => {
    const options: FakeClientOptions = { role: 'owner', todayPulse: pulse('Alpha row') };
    const world = browser({ owner: options });
    await screen.findByText('Alpha row');
    options.failTable = 'artist_memberships';
    world.profile = { ...PROFILES.owner, role: 'booking_manager' }; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    options.failTable = undefined;
    const before = world.reads.filter((table) => table === 'artist_memberships').length;
    await world.emit('SIGNED_IN');
    await settle();
    expect(world.reads.filter((table) => table === 'artist_memberships')).toHaveLength(before + 1);
    await world.emit('SIGNED_IN');
    await settle();
    expect(world.reads.filter((table) => table === 'artist_memberships')).toHaveLength(before + 1);
  });

  it('starts healing suggestions again and hides them once the role may not see them', async () => {
    const suggestion = { anchor_session_id: 's1', client_id: CLIENT_ID, client_name: 'Healed Client', project_title: null, last_session_at: '2026-08-01T10:00:00Z', days_since: 31, draft_message: 'How is it?' };
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcHandlers: {
      list_review_suggestions: (args) => ({ data: { artist_id: args?.p_artist_id, review_url_configured: true, suggestions: args?.p_artist_id === VLADIMIR_ARTIST_ID ? [suggestion] : [] }, error: null }),
    } } });
    await screen.findByText('Healed Client');
    world.profile = { ...PROFILES.owner, role: 'read_only' }; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(screen.queryByText('Healed Client')).not.toBeInTheDocument();
  });

  it('does not show the previous list while the new role is being read', async () => {
    const held = gate(); let hold = false;
    const world = browser({ owner: { role: 'owner', rpcHandlers: { get_today_pulse: async () => {
      if (hold) { await held.wait; return { data: pulse('Reader row'), error: null }; }
      return { data: pulse('Alpha row'), error: null };
    } } } });
    await screen.findByText('Alpha row');
    hold = true;
    world.profile = { ...PROFILES.owner, role: 'read_only' }; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(main()).not.toContain('Alpha row');
    await act(async () => { held.open(); });
    expect(await screen.findByText('Reader row')).toBeVisible();
  });

  it('lets go of an artist who is no longer reachable', async () => {
    const rpcCalls: Calls = []; const reachable = [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID];
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row'), rpcCalls, accessibleArtistIds: reachable } });
    await screen.findByText('Alpha row');
    fireEvent.change(screen.getByRole('combobox', { name: /artist/i }), { target: { value: KRISTINA_ARTIST_ID } });
    await waitFor(() => expect(rpcCalls.filter((call) => call.name === 'get_today_pulse').at(-1)?.args?.p_artist_id).toBe(KRISTINA_ARTIST_ID));
    await settle();
    reachable.splice(1, 1); rpcCalls.length = 0; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    await waitFor(() => expect(pulses(rpcCalls)).toBe(1));
    expect(rpcCalls.filter((call) => call.args?.p_artist_id === KRISTINA_ARTIST_ID)).toEqual([]);
    expect(window.localStorage.getItem('vishar-crm-artist-scope')).toBeNull();
  });

  it.each([['no profile', null], ['a deactivated one', { ...PROFILES.owner, is_active: false }]])('forgets everything on %s, even if access returns', async (_name, profile) => {
    const held = gate(); let hold = false;
    const world = browser({ owner: { role: 'owner', rpcHandlers: { get_today_pulse: async () => { if (hold) await held.wait; return { data: pulse(hold ? 'New row' : 'Alpha row'), error: null }; } } } });
    await screen.findByText('Alpha row');
    world.profile = profile; world.token = 't2';
    await world.emit('TOKEN_REFRESHED');
    await settle();
    expect(document.body.textContent).not.toContain('Alpha row');
    hold = true; world.profile = undefined; world.token = 't3';
    await world.emit('TOKEN_REFRESHED');
    await screen.findByRole('heading', { level: 2, name: 'Needs you now' });
    expect(document.body.textContent).not.toContain('Alpha row');
    await act(async () => { held.open(); });
    expect(await screen.findByText('New row')).toBeVisible();
  });

  it('drops the list on a refusal and checks access once', async () => {
    let refuse = false;
    const world = browser({ owner: { role: 'owner', rpcHandlers: { get_today_pulse: () => (refuse ? { data: null, error: { code: '42501', message: 'permission denied' } } : { data: pulse('Alpha row'), error: null }) } } });
    await screen.findByText('Alpha row');
    await settle();
    const checks = () => world.reads.filter((table) => table === 'profiles').length;
    const before = checks();
    refuse = true;
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    await settle();
    expect(main()).not.toContain('Alpha row');
    expect(checks()).toBe(before + 1);
  });
});

describe('what a return to the tab reads again', () => {
  const seen = (world: { reads: string[] }, table: string) => world.reads.filter((name) => name === table).length;
  const lanes = ['sessions', 'enquiries', 'projects', 'gmail_client_metadata_snapshots', 'integration_outbox'];

  it('reads every lane in use once when out of date', async () => {
    const rpcCalls: Calls = [];
    const world = browser({ owner: { role: 'owner', rpcCalls } });
    await waitFor(() => expect(seen(world, 'gmail_client_metadata_snapshots')).toBe(1));
    await settle();
    const statuses = () => rpcCalls.filter((call) => call.name === 'list_integration_status').length;
    const before = [...lanes.map((table) => seen(world, table)), statuses(), pulses(rpcCalls)];
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack(); await comeBack();
    await settle();
    expect([...lanes.map((table) => seen(world, table)), statuses(), pulses(rpcCalls)]).toEqual(before.map((count) => count + 1));
  });

  it('repeats only the incomplete lane while the others are fresh', async () => {
    const options: FakeClientOptions = { role: 'owner', failTable: 'enquiries' };
    const world = browser({ owner: options });
    expect(await screen.findByText(/Part of Today could not be read/)).toBeVisible();
    await settle();
    const before = lanes.map((table) => seen(world, table));
    options.failTable = undefined;
    vi.setSystemTime(new Date('2026-09-01T08:00:10Z'));
    await comeBack();
    await waitFor(() => expect(screen.queryByText(/Part of Today could not be read/)).not.toBeInTheDocument());
    expect(lanes.map((table) => seen(world, table))).toEqual(before.map((count, index) => count + (index === 1 ? 1 : 0)));
  });

  it('drops the old rows of a lane when a refusal comes beside a timeout', async () => {
    const options: FakeClientOptions = { role: 'owner', tableRows: {} };
    const world = browser({ owner: options });
    await screen.findByText('Chase references');
    await settle();
    // Projects time out first; every other source of the lane is refused.
    world.failures = { projects: TIMEOUT, follow_ups: DENIED, integration_outbox: DENIED };
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    await settle();
    expect(screen.queryByText('Chase references')).not.toBeInTheDocument();
  });

  it.each([['refused', DENIED, false], ['timed out too', TIMEOUT, true]])('decides about finance rows by their own failure beside timeouts: %s', async (_name, failure, kept) => {
    let fail = false;
    const candidate = { id: 'e1', amount: 321, currency: 'GBP', occurred_at: '2026-09-01T07:00:00Z', status: 'candidate', confirmed: false, matched_payment_request: null, match_options: [],
      suggested_payment_request: { payment_request_id: 'r1', client_name: 'Money Client', purpose: 'deposit', request_status: 'open', amount: 321, outstanding_amount: 321, currency: 'GBP', session_start_at: null, session_end_at: null } };
    const world = browser({ owner: { role: 'owner', rpcHandlers: { list_monzo_reconciliation_candidates: (args) => (fail ? { data: null, error: failure }
      : { data: args?.p_artist_id === VLADIMIR_ARTIST_ID ? [candidate] : [], error: null }) } } });
    await waitFor(() => expect(document.body.textContent).toContain('Money Client'));
    await settle();
    fail = true;
    world.failures = { projects: TIMEOUT, follow_ups: TIMEOUT, integration_outbox: TIMEOUT };
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    await settle();
    expect(document.body.textContent?.includes('Money Client')).toBe(kept);
  });

  it('asks for an access check when only the client names are refused', async () => {
    const world = browser({ owner: { role: 'owner', todayPulse: pulse('Alpha row') } });
    await screen.findByText('Alpha row');
    await settle();
    const before = seen(world, 'profiles');
    world.failures = { clients: DENIED };
    vi.setSystemTime(new Date('2026-09-01T08:01:00Z'));
    await comeBack();
    await settle();
    expect(seen(world, 'profiles')).toBe(before + 1);
  });

  it('says when the schedule came without names, and recovers', async () => {
    const options: FakeClientOptions = { role: 'owner', todayPulse: pulse('Alpha row'), failTable: 'clients' };
    browser({ owner: options });
    expect(await screen.findByText(/Some client names in the schedule/)).toBeVisible();
    await settle();
    options.failTable = undefined;
    vi.setSystemTime(new Date('2026-09-01T08:00:10Z'));
    await comeBack();
    await waitFor(() => expect(screen.queryByText(/Some client names in the schedule/)).not.toBeInTheDocument());
  });
});
