// Coming back to Today: from another section, from another browser tab, after a
// write, after a failure and as somebody else.
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { CrmClient } from '../lib/api';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { ACCESS_RECHECK_MS, isSessionEcho, isTransientFailure } from '../lib/session-recheck';
import { SurfaceProvider } from '../lib/surface';
import { clearTodayCache, setTodayCacheOwner, trackTodayWrites, useTodayResource, useTodayView } from '../lib/today-resource';
import { CLIENT_ID, PROFILES, VLADIMIR_ARTIST_ID, createFakeClient, type FakeClientOptions } from './fixtures';

const TIMEOUT = { code: '57014', message: 'canceling statement due to statement timeout' };
const pulse = (subject: string) => ({
  enabled: true, generated_at: '2026-09-01T08:00:00Z', artists: [], items: [{
    key: subject, kind: 'conflict', artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID, subject,
    href: `/clients/${CLIENT_ID}`, urgent: false, detail: 'deposit_paid_without_booking', acknowledgement: null,
  }],
});
type Calls = { name: string; args: Record<string, unknown> | undefined }[];
type Role = 'owner' | 'booking_manager';

/** One browser whose signed-in account, token and answers the test controls. */
function browser(accounts: Partial<Record<Role, FakeClientOptions>>) {
  const clients = Object.fromEntries(Object.entries(accounts).map(([role, options]) => [role, createFakeClient(options)])) as Record<Role, CrmClient>;
  const reads: string[] = [];
  let listener: (event: string, session: unknown) => void = () => {};
  const world = {
    role: Object.keys(accounts)[0] as Role | null, token: 't1', failProfile: null as unknown, holdProfile: null as Promise<void> | null, reads,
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
        query.maybeSingle = async () => { await hold; return fail ? { data: null, error: fail } : single(); };
        return query;
      }
      return active().from(table);
    },
    rpc: (name: string, args?: Record<string, unknown>) => active().rpc(name, args),
    storage: { from: (bucket: string) => (active() as any).storage.from(bucket) },
    auth: {
      getSession: async () => ({ data: { session: world.session() }, error: null }),
      signInWithPassword: async () => ({ data: {}, error: null }),
      signOut: async () => { world.role = null; return { error: null }; },
      onAuthStateChange: (next: typeof listener) => { listener = next; return { data: { subscription: { unsubscribe: () => {} } } }; },
    },
  } as unknown as CrmClient;
  render(
    <SurfaceProvider surface="internal"><SessionProvider client={client}><RouterProvider initialPath="/"><App /></RouterProvider></SessionProvider></SurfaceProvider>,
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
