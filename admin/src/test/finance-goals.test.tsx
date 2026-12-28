import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { FinanceGoals } from '../components/FinanceGoals';
import { StatisticsFinanceGoals } from '../components/StatisticsFinanceGoals';
import type { CrmClient } from '../lib/api';
import { ArtistScopeProvider } from '../lib/artist-scope';
import {
  buildFinanceGoals, goalMonthAt, goalMonthWindow, goalPercent, goalProgress, parseFinanceGoalsConfig, parseSharedGoals, shiftGoalMonth,
} from '../lib/finance-goals';
import { LanguageProvider } from '../lib/i18n';
import type { Period } from '../lib/statistics';
import { readReserve, recordReserveEvent, type ReserveEvent, type ReservePlan } from '../lib/rent-reserve-plan';
import { SessionProvider, useSession } from '../lib/session';
import { createStatisticsApi, type StatisticsStudioShare } from '../lib/statistics-api';
import { A, B, forecasts, share, shareA, sharedAnswer, shareB, statistics, syntheticConfig, syntheticPlan, syntheticScope, syntheticVersions } from './finance-goals-fixtures';
import { createFakeClient, PROFILES, renderWithSession, statisticsResult } from './fixtures';

const OCT = goalMonthWindow({ year: 2026, month: 10 });
const build = (a: StatisticsStudioShare | null, b: StatisticsStudioShare | null, config = syntheticConfig) =>
  buildFinanceGoals(config, statistics(OCT, a, b), OCT)!;

describe('goal months', () => {
  it('uses London midnights across both clock changes', () => {
    expect(OCT).toEqual({ from: '2026-09-30T23:00:00.000Z', to: '2026-11-01T00:00:00.000Z' });
    expect(goalMonthWindow({ year: 2026, month: 3 })).toEqual({ from: '2026-03-01T00:00:00.000Z', to: '2026-03-31T23:00:00.000Z' });
  });
  it('takes the current month from London, not UTC, and crosses years', () => {
    expect(goalMonthAt(Date.parse('2026-09-30T23:30:00Z'))).toEqual({ year: 2026, month: 10 });
    expect(shiftGoalMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftGoalMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
  });
});

describe('goal configuration', () => {
  it('is off unless complete, with exactly two different artists', () => {
    const [a, b] = syntheticConfig.participants;
    expect(parseFinanceGoalsConfig(syntheticConfig)).toEqual(syntheticConfig);
    for (const bad of [
      null, undefined, {}, { ...syntheticConfig, currency: 'EUR' },
      { ...syntheticConfig, participants: [a] }, { ...syntheticConfig, participants: [a, b, b] },
      { ...syntheticConfig, participants: [a, a] }, { ...syntheticConfig, participants: [a, { ...b, netGoal: Number.NaN }] },
      { ...syntheticConfig, surplusFrom: 'someone-else' },
    ]) expect(parseFinanceGoalsConfig(bad)).toBeNull();
  });
});

describe('goal figures', () => {
  it('credits surplus up to it, keeps both nets and counts it once together', () => {
    const { artists: [a, b], combined } = build(shareA, shareB);
    expect(a).toMatchObject({ net: 468000, surplus: 68000, creditedOut: 68000, creditedIn: 0 });
    expect(b).toMatchObject({ net: 210000, shortfall: 90000, creditedIn: 68000, remaining: 22000 });
    expect(combined).toMatchObject({ goal: 700000, gross: 930000, rent: 252000, net: 678000, shortfall: 22000, unpaidSessions: 1 });
  });
  it('never credits more than the other artist lacks', () => {
    const { artists: [a, b] } = build(shareA, share(8, 4000, 1200));
    expect(a).toMatchObject({ surplus: 68000, creditedOut: 20000 });
    expect(b).toMatchObject({ creditedIn: 20000, remaining: 0 });
  });
  it('is not reciprocal, and is off without a configured giver', () => {
    const b = share(10, 7000, 1800);
    expect(build(share(1, 700, 180), b).artists).toMatchObject([{ creditedIn: 0, remaining: 348000 }, { surplus: 220000, creditedOut: 0 }]);
    expect(build(shareA, shareB, { ...syntheticConfig, surplusFrom: null }).artists[1]).toMatchObject({ creditedIn: 0, remaining: 90000 });
  });
  it('takes the server rent as it is, so a guest rate is not recalculated', () => {
    expect(build(share(1, 1000, 400), shareB).artists[0]).toMatchObject({ rent: 40000, net: 60000 });
  });
  it('gives no total and no credit when either side is incomplete, unauthorized or foreign', () => {
    for (const [a, status] of [
      [share(9, 6300, 1620, { incomplete_sessions: 1 }), 'incomplete'],
      [{ ...shareA, currency: 'EUR' } as unknown as StatisticsStudioShare, 'incomplete'],
      [null, 'unavailable'],
      [{ ...shareA, artist_net: 1 }, 'unavailable'],
      [{ ...shareA, incomplete_sessions: undefined } as unknown as StatisticsStudioShare, 'unavailable'],
    ] as const) {
      const view = build(a, shareB);
      expect(view.artists[0].status).toBe(status);
      expect(view.combined).toMatchObject({ status });
      expect(view.combined).not.toHaveProperty('net');
      expect(view.artists[1]).toMatchObject({ net: 210000, creditedIn: 0 });
    }
  });
  it('refuses an answer for another month', () => {
    expect(buildFinanceGoals(syntheticConfig, statistics(goalMonthWindow({ year: 2026, month: 9 }), shareA, shareB), OCT)).toBeNull();
  });
  it('keeps the forecast out of every actual figure', () => {
    const plain = build(shareA, shareB);
    const ahead = buildFinanceGoals(syntheticConfig, statistics(OCT, shareA, shareB), OCT, forecasts(OCT))!;
    expect(ahead.combined).toMatchObject({ net: 678000, forecast: { net: 87000, sessions: 2, unpricedSessions: 1 } });
    expect({ ...ahead.artists[1], forecast: null }).toEqual(plain.artists[1]);
  });
  it('rounds progress down', () => expect(goalPercent(299999, 300000)).toBe(99));
});

it('plans from a declared reserve within its cap, once per key, and carries the debt', () => {
  const october = { year: 2026, month: 10 };
  const view = build(shareA, shareB);
  const untouched = structuredClone(view);
  const b = (plan: ReservePlan, month = october) => readReserve(plan, view, month)![1];
  const event = (kind: ReserveEvent['kind'], amount: number, extra: Partial<ReserveEvent> = {}): ReserveEvent =>
    ({ key: `${kind}-${amount}`, artistId: B, month: october, kind, amount, ...extra });
  const after = (plan: ReservePlan, next: ReserveEvent) => {
    const result = recordReserveEvent(plan, view, next);
    if ('refused' in result) throw new Error(result.refused);
    return result.plan;
  };

  // Off without a plan; nothing is allocated by itself; September's debt is carried.
  expect(readReserve(null, view, october)).toBeNull();
  expect(readReserve({ ...syntheticPlan, enabled: false }, view, october)).toBeNull();
  expect(b(syntheticPlan)).toMatchObject({ status: 'ready', allocated: 0, available: 22000, debt: { carried: 15000, outstanding: 15000 } });

  // Cap: the shortfall after credit (220), then a lower declared reserve.
  expect(recordReserveEvent(syntheticPlan, view, event('allocate', 220.01))).toEqual({ refused: 'over_cap' });
  const low = { ...syntheticPlan, declarations: [{ ...syntheticPlan.declarations[1], availableReserve: 100 }] };
  expect(b(low)).toMatchObject({ available: 10000 });
  expect(recordReserveEvent(low, view, event('allocate', 101))).toEqual({ refused: 'over_cap' });
  // Unpaid rent caps the plan too.
  expect(b({ ...low, declarations: [{ ...low.declarations[0], availableReserve: 400, unpaidRent: 60 }] })).toMatchObject({ available: 6000 });
  // The other artist has no opened month and no shortfall.
  expect(recordReserveEvent(syntheticPlan, view, event('allocate', 1, { artistId: A }))).toEqual({ refused: 'ineligible' });

  // Replay counts once, in the write path and in a log that holds it twice.
  const planned = after(syntheticPlan, event('allocate', 200));
  expect(recordReserveEvent(planned, view, event('allocate', 200))).toEqual({ plan: planned });
  expect(b({ ...planned, events: [...planned.events, event('allocate', 200)] })).toEqual(b(planned));
  expect(b(planned)).toMatchObject({ allocated: 20000, available: 2000, remaining: 2000, debt: { carried: 15000, added: 20000, outstanding: 35000 } });
  expect(recordReserveEvent(planned, view, event('allocate', 5, { key: 'allocate-200' }))).toEqual({ refused: 'conflict' });

  // Debt outlives the month until it is repaid or adjusted, never below zero.
  const repaid = after(planned, event('repay', 120));
  const settled = after(repaid, event('adjust', -30, { note: 'synthetic' }));
  expect(b(settled)).toMatchObject({ allocated: 20000, debt: { repaid: 12000, adjusted: -3000, outstanding: 20000 } });
  expect(b(settled, { year: 2026, month: 11 })).toMatchObject({ allocated: 0, debt: { carried: 20000, added: 0, outstanding: 20000 } });
  expect(recordReserveEvent(settled, view, event('repay', 200.01))).toEqual({ refused: 'conflict' });
  // Cancelling removes the progress and its debt together.
  expect(b(after(planned, event('reverse', 200, { reverses: 'allocate-200', note: 'synthetic' }))))
    .toMatchObject({ allocated: 0, debt: { added: 0, outstanding: 15000 } });

  // Unknown, repeated or impossible input stops the plan.
  const [, declared] = syntheticPlan.declarations;
  for (const [declarations, reason] of [
    [[], 'undeclared'], [[declared, declared], 'conflict'], [[{ ...declared, availableReserve: Number.NaN }], 'invalid'],
  ] as const) expect(b({ ...syntheticPlan, declarations: [...declarations] })).toMatchObject({ status: 'review', reason });
  expect(readReserve(planned, build(null, shareB), october)![1]).toMatchObject({ status: 'review', reason: 'figures', debt: { outstanding: 35000 } });
  // A late payment that lowers the shortfall asks for review; the plan is not cut silently.
  expect(readReserve(planned, build(shareA, share(7, 3150, 945)), october)![1]).toMatchObject({ status: 'review', reason: 'over_cap' });

  // Earned net, credit and the combined total never change.
  expect(view).toEqual(untouched);
  expect(view.combined).toMatchObject({ net: 678000, shortfall: 22000 });
});

it('treats malformed server figures as unknown, never zero, and plans nothing from them', () => {
  const october = { year: 2026, month: 10 };
  const good = statistics(OCT, shareA, shareB);
  const expectUnknown = (result: typeof good, name: string) => {
    const view = buildFinanceGoals(syntheticConfig, result, OCT)!;
    expect(view.artists[1], name).toMatchObject({ status: 'unavailable' });
    expect(view.artists[1], name).not.toHaveProperty('net');
    expect(view.combined, name).not.toHaveProperty('net');
    expect(readReserve(syntheticPlan, view, october)![1], name).toMatchObject({ status: 'review', reason: 'figures' });
    expect(recordReserveEvent(syntheticPlan, view, { key: 'k', artistId: B, month: october, kind: 'allocate', amount: 1 }), name)
      .toEqual({ refused: 'figures' });
  };
  const zero = share(0, 0, 0);
  expect(build(shareA, zero).artists[1]).toMatchObject({ status: 'ready', net: 0 });
  for (const field of ['gross', 'studio_fee', 'artist_net', 'sessions', 'incomplete_sessions', 'unpaid_sessions'] as const) {
    // A zero month is the case where a coerced blank would have passed as ready.
    for (const value of [null, undefined, '', ' ', '0', false, [], Number.NaN, Infinity, 1e300, -1, 0.001]) {
      expectUnknown(statistics(OCT, shareA, { ...zero, [field]: value } as unknown as StatisticsStudioShare), `${field}: ${String(value)}`);
    }
  }
  expectUnknown(statistics(OCT, shareA, { ...shareB, artist_net: 2100.01 }), 'totals disagree');
  expectUnknown(statistics(OCT, shareA, { ...shareB, sessions: 0 }), 'money without sessions');
  const [a, b] = good.artists;
  for (const artists of [[a, b, b], [b, b], [a, b, { ...b, artist_id: 'someone-else' }], [b], null]) {
    expectUnknown({ ...good, artists } as unknown as typeof good, 'not exactly two');
  }
  expect(readReserve({ ...syntheticPlan, eligible: [...syntheticPlan.eligible, syntheticPlan.eligible[1]] }, build(shareA, shareB), october)![1])
    .toMatchObject({ status: 'review', reason: 'conflict' });

  // One bad, repeated or unknown entry hides the forecast and leaves net alone.
  const [first, second] = forecasts(OCT);
  for (const bad of [
    { ...second, net: null }, { ...second, net: '' }, { ...second, sessions: 1.5 }, { ...second, unpricedSessions: null },
    { ...second, source: undefined }, { ...second, currency: 'EUR' }, { ...second, to: '' },
    { ...second, artistId: 'someone-else' }, first, null,
  ]) {
    expect(buildFinanceGoals(syntheticConfig, good, OCT, [first, bad] as typeof first[])).toEqual(build(shareA, shareB));
  }
  for (const source of [null, {}, 'x', 7]) {
    expect(buildFinanceGoals(syntheticConfig, good, OCT, source as unknown as typeof first[])).toEqual(build(shareA, shareB));
  }
});

it('reads both artists in one get_statistics call', async () => {
  const rpc = vi.fn(async () => ({ data: { artists: [] }, error: null }));
  await createStatisticsApi({ rpc } as unknown as CrmClient).loadStatistics({ window: OCT, artistIds: [A, B] });
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_statistics', { p_artist_ids: [A, B], p_from: OCT.from, p_to: OCT.to });
});

describe('goal rings', () => {
  const now = Date.parse('2026-10-14T09:00:00Z');
  const load = vi.fn(async (window: Period) => ({ statistics: statistics(window, shareA, shareB) }));
  const show = (props: Partial<Parameters<typeof FinanceGoals>[0]> = {}) => render(
    <LanguageProvider><FinanceGoals versions={syntheticVersions} scope={syntheticScope} load={load} now={now} {...props} /></LanguageProvider>,
  );

  it('renders and reads nothing without configuration or without both artists in scope', () => {
    load.mockClear();
    expect(show({ versions: null }).container).toBeEmptyDOMElement();
    expect(show({ scope: syntheticScope.slice(0, 1) }).container).toBeEmptyDOMElement();
    expect(load).not.toHaveBeenCalled();
  });

  it('opens one ring at a time and closes on Escape with focus kept', async () => {
    show();
    const b = await screen.findByRole('button', { name: /Artist B/ });
    fireEvent.click(b);
    const detail = screen.getByRole('group', { name: /Artist B/ });
    expect(within(detail).getByText("Credited from Artist A's surplus").nextSibling).toHaveTextContent('+£680');
    expect(within(detail).getByText('Net').nextSibling).toHaveTextContent('£2,100');
    fireEvent.click(screen.getByRole('button', { name: /Together/ }));
    expect(b).toHaveAttribute('aria-expanded', 'false');
    fireEvent.keyDown(screen.getByRole('group'), { key: 'Escape' });
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByRole('button', { name: /Together/ })).toHaveFocus();
  });

  it('switches month and never goes past the current one', async () => {
    show();
    await screen.findByRole('button', { name: /Together/ });
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(screen.queryByRole('button', { name: /Together/ })).toBeNull();
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(goalMonthWindow({ year: 2026, month: 9 }), [A, B]));
    expect(await screen.findByText('September 2026')).toBeInTheDocument();
  });

  it('offers the forecast only when the server supplies one, off at first', async () => {
    const first = show();
    await screen.findByRole('button', { name: /Together/ });
    expect(screen.queryByRole('checkbox')).toBeNull();
    first.unmount();
    show({ load: async (window) => ({ statistics: statistics(window, shareA, shareB), forecasts: forecasts(window) }) });
    fireEvent.click(await screen.findByRole('button', { name: /Together/ }));
    expect(screen.queryByText('Confirmed ahead, net')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText('Confirmed ahead, net').nextSibling).toHaveTextContent('£870');
  });
});

it('mounts on Statistics only, and records one event per intended action', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-14T09:00:00Z'));
  try {
    let answer: unknown = null;
    const writes: Record<string, unknown>[] = [];
    const rpcHandlers = {
      list_accessible_artists: () => ({ error: null, data: syntheticScope.map(({ id, name }) => (
        { id, slug: id, display_name: name, timezone: 'Europe/London', default_currency: 'GBP', is_active: true })) }),
      get_finance_goals: () => ({ data: answer, error: null }),
      get_statistics: (args?: Record<string, unknown>) => ({ error: null, data: args?.p_artist_ids
        ? statistics({ from: String(args.p_from), to: String(args.p_to) }, shareA, shareB) : statisticsResult(true) }),
      record_rent_reserve_event: (args?: Record<string, unknown>) => {
        writes.push(args!);
        // The first answer is lost on the way back.
        return writes.length === 1 ? { data: null, error: { message: 'Failed to fetch' } } : { data: { status: 'replayed' }, error: null };
      },
    };
    const open = async (path: string) => {
      const app = renderWithSession(<App />, { role: 'owner', path, rpcHandlers });
      if (path === '/statistics') await screen.findByRole('heading', { level: 2, name: 'Headline' });
      else await waitFor(() => expect(app.rpcCalls.some((call) => call.name === 'list_accessible_artists')).toBe(true));
      return app;
    };

    // Not configured: the page is as before.
    const off = await open('/statistics');
    await waitFor(() => expect(off.rpcCalls.some((call) => call.name === 'get_finance_goals')).toBe(true));
    expect(screen.queryByRole('heading', { name: 'Net goals' })).toBeNull();
    expect(off.rpcCalls.filter((call) => call.name === 'get_statistics')).toHaveLength(1);
    off.unmount();

    answer = {
      workspaceId: 'synthetic-workspace', versions: syntheticVersions, mayRecord: true,
      plan: { enabled: true, currency: 'GBP', events: [],
        declarations: [{ artistId: B, month: '2026-10-01', availableReserve: 400, unpaidRent: 540 }] },
    };
    const today = await open('/');
    expect(today.rpcCalls.some((call) => call.name === 'get_finance_goals')).toBe(false);
    today.unmount();

    await open('/statistics');
    fireEvent.click(await screen.findByRole('button', { name: /^Artist B/ }));
    fireEvent.change(screen.getByLabelText('Amount, £'), { target: { value: '150' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not confirmed');
    fireEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual(writes[0]);
    expect(writes[0]).toMatchObject({
      p_workspace_id: 'synthetic-workspace', p_artist_id: B, p_month: '2026-10-01', p_kind: 'allocate', p_amount_pence: 15000,
      p_reserve_pence: 40000, p_unpaid_pence: 54000, p_seen_shortfall_pence: 22000, p_reverses: null, p_note: null,
    });
  } finally {
    vi.useRealTimers();
  }
});

it('hides private figures the moment the viewer changes or a read fails', async () => {
  let person = { id: PROFILES.owner.id, email: 'one@example.test' };
  type Answer = { data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>;
  let answer: () => Answer = () => ({ error: null, data: {
    workspaceId: 'synthetic-workspace', versions: syntheticVersions, mayRecord: false, plan: null } });
  let auth: (event: string) => void = () => {};
  const base = createFakeClient({ role: 'owner', rpcHandlers: {
    list_accessible_artists: () => ({ error: null, data: syntheticScope.map(({ id, name }) => (
      { id, slug: id, display_name: name, timezone: 'Europe/London', default_currency: 'GBP', is_active: true })) }),
    get_finance_goals: () => answer(),
    get_statistics: (args?: Record<string, unknown>) => ({ error: null,
      data: statistics({ from: String(args!.p_from), to: String(args!.p_to) }, shareA, shareB) }),
  } });
  const own = { select: () => own, eq: () => own, maybeSingle: async () => ({ data: { ...PROFILES.owner, ...person }, error: null }) };
  const client = {
    ...base,
    from: (table: string) => (table === 'profiles' ? own : base.from(table as never)),
    auth: {
      ...base.auth,
      getSession: async () => ({ data: { session: { user: { ...person, email_confirmed_at: '2026-01-01T00:00:00Z' } } }, error: null }),
      onAuthStateChange: (listener: (event: string) => void) => {
        auth = listener;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
  } as unknown as CrmClient;
  function Page() {
    const { state } = useSession();
    return state === 'active' ? <ArtistScopeProvider><StatisticsFinanceGoals /></ArtistScopeProvider> : null;
  }
  render(<LanguageProvider><SessionProvider client={client}><Page /></SessionProvider></LanguageProvider>);
  const ringB = () => screen.queryByRole('button', { name: /^Artist B/ });
  const check = async (event: string) => { await act(async () => { auth(event); }); };
  const month = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-14T09:00:00Z'));
  try {
    (await screen.findByRole('button', { name: /^Artist B/ })).focus();

    // The same viewer, checked again: the card and its focus stay.
    await check('TOKEN_REFRESHED');
    expect(ringB()).toHaveFocus();

    // A failed read hides every figure, and so does the wait for the next one.
    const allowed = answer;
    answer = () => ({ data: null, error: { message: 'Failed to fetch' } });
    await check('TOKEN_REFRESHED');
    await waitFor(() => expect(ringB()).toBeNull());
    let finish: ((value: Awaited<Answer>) => void) | undefined;
    answer = () => new Promise((resolve) => { finish = resolve; });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(document.body).not.toHaveTextContent('£');
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => { finish!(await allowed()); });
    expect(await screen.findByRole('button', { name: /^Artist B/ })).not.toHaveFocus();

    // Another viewer: gone before their own answer, and no trace once refused.
    person = { id: '88888888-8888-4888-8888-888888888888', email: 'two@example.test' };
    answer = () => new Promise((resolve) => { finish = resolve; });
    finish = undefined;
    await check('SIGNED_IN');
    expect(ringB()).toBeNull();
    await waitFor(() => expect(finish).toBeDefined());
    await act(async () => { finish!({ data: null, error: null }); });
    expect(document.querySelector('.finance-goals')).toBeNull();
  } finally {
    month.mockRestore();
  }
});

it('counts the credit in the receiver\'s percent, caps the giver, and adds both nets once, on both reads', () => {
  const october = { year: 2026, month: 10 };
  // Nothing earned yet, and a surplus that covers part or all of the goal.
  const none = share(0, 0, 0);
  const small = { ...syntheticConfig, participants: [syntheticConfig.participants[0], { artistId: B, netGoal: 1000 }] } as typeof syntheticConfig;
  const percents = (view: ReturnType<typeof build>) => [view.combined, ...view.artists]
    .map((goal) => (goal.status === 'ready' ? goalPercent(goalProgress(goal), goal.goal) : null));
  expect(percents(build(shareA, none, small))).toEqual([93, 100, 68]);
  expect(percents(build(shareA, shareB))).toEqual([96, 100, 92]);
  const shared = parseSharedGoals(sharedAnswer, october)!;
  expect(percents(shared.view)).toEqual([96, 100, 92]);
  expect(shared.view.artists).toMatchObject([
    { net: 468000, surplus: 68000, creditedOut: 68000 }, { net: 210000, creditedIn: 68000, remaining: 22000 }]);
});

it('refuses a shared answer that is for another month or does not add up', () => {
  const october = { year: 2026, month: 10 };
  const [a, b] = sharedAnswer.participants;
  expect(parseSharedGoals(sharedAnswer, { year: 2026, month: 9 })).toBeNull();
  for (const bad of [
    null, {}, { ...sharedAnswer, currency: 'EUR' }, { ...sharedAnswer, status: 'odd' }, { ...sharedAnswer, artistId: null },
    { ...sharedAnswer, admission: undefined }, { ...sharedAnswer, admission: 7 }, { ...sharedAnswer, admission: 'A'.repeat(64) },
    { ...sharedAnswer, participants: [a] }, { ...sharedAnswer, participants: [a, a] }, { ...sharedAnswer, participants: [b, b] },
    { ...sharedAnswer, participants: [a, { ...b, net: null }] }, { ...sharedAnswer, participants: [a, { ...b, net: '2100' }] },
    { ...sharedAnswer, participants: [a, { ...b, creditedIn: 681 }] }, { ...sharedAnswer, participants: [a, { ...b, goal: 0 }] },
    { ...sharedAnswer, participants: [a, { ...b, plan: { allocated: 0, debt: -1 } }] },
  ]) expect(parseSharedGoals(bad, october)).toBeNull();
  const unknown = parseSharedGoals({ ...sharedAnswer, status: 'incomplete' }, october)!;
  expect(unknown.view.combined).toMatchObject({ status: 'incomplete' });
  expect(unknown.view.artists[1]).not.toHaveProperty('net');
});

it('shows a named participant the same three rings from totals alone', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-10-14T09:00:00Z'));
  try {
    let answer: unknown = sharedAnswer;
    const open = async (role: 'owner' | 'booking_manager', artists = [syntheticScope[1]]) => {
      const app = renderWithSession(<App />, { role, path: '/statistics', rpcHandlers: {
        list_accessible_artists: () => ({ error: null, data: artists.map(({ id, name }) => (
          { id, slug: id, display_name: name, timezone: 'Europe/London', default_currency: 'GBP', is_active: true })) }),
        get_finance_goals: () => ({ data: null, error: null }),
        get_shared_finance_goals: (args?: Record<string, unknown>) => (args?.p_month === '2026-10-01'
          ? { data: answer, error: null } : { data: null, error: null }),
        get_statistics: () => ({ error: null, data: statisticsResult(true) }),
      } });
      await waitFor(() => expect(app.rpcCalls.some((call) => call.name === 'get_shared_finance_goals')).toBe(true));
      return app;
    };
    const app = await open('booking_manager');
    const ring = await screen.findByRole('button', { name: /^Artist B/ });
    expect(ring).toHaveTextContent('92%');
    expect(ring).toHaveTextContent('£2,100');
    expect(screen.getByRole('button', { name: /^Artist A/ })).toHaveTextContent('100%');
    expect(screen.getByRole('button', { name: /^Together/ })).toHaveTextContent('96%');

    fireEvent.click(ring);
    const detail = screen.getByRole('group', { name: /Artist B/ });
    expect(within(detail).getByText("Credited from Artist A's surplus").nextSibling).toHaveTextContent('+£680');
    expect(within(detail).getByText('Rent debt from planning').nextSibling).toHaveTextContent('£300');
    // Totals only: no price, rent, session count or form for either artist.
    for (const hidden of ['Session value', 'Studio rent, calculated', 'Paid sessions']) expect(within(detail).queryByText(hidden)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();

    // The month is the only thing sent, and Statistics is asked for nobody else.
    expect(app.rpcCalls.filter((call) => call.name === 'get_shared_finance_goals').map((call) => call.args)).toEqual([{ p_month: '2026-10-01' }]);
    expect(app.rpcCalls.filter((call) => call.name === 'get_statistics' && JSON.stringify(call.args).includes(A))).toEqual([]);
    expect(app.rpcCalls.some((call) => call.name === 'get_finance_goals')).toBe(false);

    app.unmount();

    // Not issued: nothing, also for someone with both artists in scope.
    answer = null;
    const off = await open('owner', syntheticScope);
    expect(off.rpcCalls.some((call) => call.name === 'get_finance_goals')).toBe(true);
    expect(document.querySelector('.finance-goals')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('never draws one group\'s totals once the owner has issued another', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-14T09:00:00Z'));
  const groupA = (month: string) => ({ ...sharedAnswer, month });
  // Same own artist, another partner, another admission.
  const groupB = (month: string) => ({ ...sharedAnswer, month, admission: 'b'.repeat(64),
    participants: [{ ...sharedAnswer.participants[0], name: 'Artist C' }, sharedAnswer.participants[1]] });
  type Reply = { data: unknown; error: unknown };
  let reply: (month: string) => Reply | Promise<Reply> = (month) => ({ data: groupA(month), error: null });
  let auth: (event: string) => void = () => {};
  const base = createFakeClient({ role: 'booking_manager', rpcHandlers: {
    list_accessible_artists: () => ({ error: null, data: [
      { id: B, slug: B, display_name: 'Artist B', timezone: 'Europe/London', default_currency: 'GBP', is_active: true }] }),
    get_shared_finance_goals: (args?: Record<string, unknown>) => reply(String(args!.p_month)),
  } });
  // Each session check reads the profile anew, as the real client does.
  const own = { select: () => own, eq: () => own, maybeSingle: async () => ({ data: { ...PROFILES.booking_manager }, error: null }) };
  const from = (table: string) => (table === 'profiles' ? own : base.from(table as never));
  const client = { ...base, from, auth: { ...base.auth, onAuthStateChange: (listener: (event: string) => void) => {
    auth = listener;
    return { data: { subscription: { unsubscribe: () => {} } } };
  } } } as unknown as CrmClient;
  function Page() {
    const { state } = useSession();
    return state === 'active' ? <ArtistScopeProvider><StatisticsFinanceGoals /></ArtistScopeProvider> : null;
  }
  render(<LanguageProvider><SessionProvider client={client}><Page /></SessionProvider></LanguageProvider>);
  const ring = (name: string) => screen.queryByRole('button', { name: new RegExp(`^Artist ${name}`) });
  const previous = () => fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
  const check = () => act(async () => { auth('TOKEN_REFRESHED'); });
  try {
    // A past month of group A is open when the owner replaces it with B.
    await waitFor(() => expect(ring('A')).not.toBeNull());
    previous();
    await waitFor(() => expect(ring('A')).not.toBeNull());
    expect(screen.getByText('September 2026')).toBeInTheDocument();
    reply = (month) => ({ data: groupB(month), error: null });
    await check();
    await waitFor(() => expect(ring('C')).not.toBeNull());
    expect(ring('A')).toBeNull();
    expect(screen.getByText('October 2026')).toBeInTheDocument();

    // A late answer that still names group A: refused, and the card is read anew.
    let finish: ((value: Reply) => void) | undefined;
    reply = (month) => (month === '2026-09-01'
      ? new Promise<Reply>((resolve) => { finish = resolve; }) : { data: groupB(month), error: null });
    previous();
    await waitFor(() => expect(finish).toBeDefined());
    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(ring('A') !== null));
    watch.observe(document.body, { childList: true, subtree: true });
    await act(async () => { finish!({ data: groupA('2026-09-01'), error: null }); });
    await waitFor(() => expect(ring('C')).not.toBeNull());
    watch.disconnect();
    expect(seen).not.toContain(true);
    expect(screen.getByText('October 2026')).toBeInTheDocument();

    // A failed past month hides the current one too, until a new answer.
    reply = (month) => (month === '2026-09-01' ? { data: null, error: { message: 'Failed to fetch' } } : { data: groupB(month), error: null });
    previous();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(document.body).not.toHaveTextContent('£');
    expect(screen.queryByRole('button', { name: 'Next month' })).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(ring('C')).not.toBeNull());

    // Withdrawn while a past month is asked for: nothing is left.
    reply = () => ({ data: null, error: null });
    previous();
    await waitFor(() => expect(document.querySelector('.finance-goals')).toBeNull());
  } finally {
    now.mockRestore();
  }
});
