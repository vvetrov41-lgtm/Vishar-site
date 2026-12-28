// Invented figures for tests and the preview. No real goal, artist, id or client.
// Prices behind them: A nine sessions at 700 (rent 180 each), B six at 500
// (rent 150 each).
import type { FinanceGoalsConfig, MonthForecast } from '../lib/finance-goals';
import type { ReservePlan } from '../lib/rent-reserve-plan';
import type { Period } from '../lib/statistics';
import type { StatisticsResult, StatisticsStudioShare } from '../lib/statistics-api';

export const A = 'synthetic-artist-a';
export const B = 'synthetic-artist-b';
export const syntheticScope = [{ id: A, name: 'Artist A' }, { id: B, name: 'Artist B' }];

export const syntheticConfig: FinanceGoalsConfig = {
  currency: 'GBP',
  participants: [{ artistId: A, netGoal: 4000 }, { artistId: B, netGoal: 3000 }],
  surplusFrom: A,
};

/** As the server returns it: goals by first month. */
export const syntheticVersions = [{ from: '2026-08-01', ...syntheticConfig }];

export function share(sessions: number, gross: number, rent: number, extra: Partial<StatisticsStudioShare> = {}): StatisticsStudioShare {
  return {
    currency: 'GBP', gross, studio_fee: rent, artist_net: gross - rent, effective_percent: null,
    sessions, incomplete_sessions: 0, unpaid_sessions: 0, ...extra,
  };
}
export const shareA = share(9, 6300, 1620);
export const shareB = share(6, 3000, 900, { unpaid_sessions: 1 });

/** Only the fields the goals read; null means no finance access. */
export function statistics(window: Period, a: StatisticsStudioShare | null, b: StatisticsStudioShare | null): StatisticsResult {
  const artist = (artist_id: string, studio_share: StatisticsStudioShare | null) =>
    ({ artist_id, finance: studio_share !== null, current: { finance: studio_share ? { studio_share } : null } });
  return { from: window.from, to: window.to, artists: [artist(A, a), artist(B, b)] } as unknown as StatisticsResult;
}

export function forecasts(window: Period): MonthForecast[] {
  return [
    { source: 'confirmed_month_net', artistId: A, ...window, currency: 'GBP', net: 520, sessions: 1, unpricedSessions: 0 },
    { source: 'confirmed_month_net', artistId: B, ...window, currency: 'GBP', net: 350, sessions: 1, unpricedSessions: 1 },
  ];
}

/** September: neither artist reaches the goal and there is no surplus to credit. */
export const septemberShares = [share(7, 4900, 1260), share(8, 4000, 1200)] as const;

/** B planned 150 in September and may plan again in October. */
export const syntheticPlan: ReservePlan = {
  enabled: true,
  currency: 'GBP',
  eligible: [{ artistId: B, month: { year: 2026, month: 9 } }, { artistId: B, month: { year: 2026, month: 10 } }],
  declarations: [
    { artistId: B, month: { year: 2026, month: 9 }, availableReserve: 180, unpaidRent: 240 },
    { artistId: B, month: { year: 2026, month: 10 }, availableReserve: 400, unpaidRent: 540 },
  ],
  events: [{ key: 'synthetic-1', artistId: B, month: { year: 2026, month: 9 }, kind: 'allocate', amount: 150 }],
};

/** The same October as shareA and shareB, as the server totals it for participant B. */
export const sharedAnswer = {
  month: '2026-10-01', firstMonth: '2026-08-01', currency: 'GBP', status: 'ready', artistId: B, admission: 'a'.repeat(64),
  participants: [
    { self: false, name: 'Artist A', goal: 4000, net: 4680, creditedIn: 0, plan: { allocated: 0, debt: 0 } },
    { self: true, name: 'Artist B', goal: 3000, net: 2100, creditedIn: 680, plan: { allocated: 150, debt: 300 } },
  ],
};
