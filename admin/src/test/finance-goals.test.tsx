import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FinanceGoals } from '../components/FinanceGoals';
import type { CrmClient } from '../lib/api';
import {
  buildFinanceGoals, goalMonthAt, goalMonthWindow, goalPercent, parseFinanceGoalsConfig, shiftGoalMonth,
} from '../lib/finance-goals';
import { LanguageProvider } from '../lib/i18n';
import type { Period } from '../lib/statistics';
import { createStatisticsApi, type StatisticsStudioShare } from '../lib/statistics-api';
import { A, B, forecasts, share, shareA, shareB, statistics, syntheticConfig, syntheticScope } from './finance-goals-fixtures';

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
      null, undefined, {}, { ...syntheticConfig, combinedGoal: 0 }, { ...syntheticConfig, currency: 'EUR' },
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
    expect(combined).toMatchObject({ gross: 930000, rent: 252000, net: 678000, shortfall: 22000, unpaidSessions: 1 });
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

it('reads both artists in one get_statistics call', async () => {
  const rpc = vi.fn(async () => ({ data: { artists: [] }, error: null }));
  await createStatisticsApi({ rpc } as unknown as CrmClient).loadStatistics({ window: OCT, artistIds: [A, B] });
  expect(rpc).toHaveBeenCalledExactlyOnceWith('get_statistics', { p_artist_ids: [A, B], p_from: OCT.from, p_to: OCT.to });
});

describe('goal rings', () => {
  const now = Date.parse('2026-10-14T09:00:00Z');
  const load = vi.fn(async (window: Period) => ({ statistics: statistics(window, shareA, shareB) }));
  const show = (props: Partial<Parameters<typeof FinanceGoals>[0]> = {}) => render(
    <LanguageProvider><FinanceGoals config={syntheticConfig} scope={syntheticScope} load={load} now={now} {...props} /></LanguageProvider>,
  );

  it('renders and reads nothing without configuration or without both artists in scope', () => {
    load.mockClear();
    expect(show({ config: null }).container).toBeEmptyDOMElement();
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
