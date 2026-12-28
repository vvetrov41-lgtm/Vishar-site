// Invented figures for tests and the preview. No real goal, artist, id or client.
// Prices behind them: A nine sessions at 700 (rent 180 each), B six at 500
// (rent 150 each).
import type { FinanceGoalsConfig, MonthForecast } from '../lib/finance-goals';
import type { Period } from '../lib/statistics';
import type { StatisticsResult, StatisticsStudioShare } from '../lib/statistics-api';

export const A = 'synthetic-artist-a';
export const B = 'synthetic-artist-b';
export const syntheticScope = [{ id: A, name: 'Artist A' }, { id: B, name: 'Artist B' }];

export const syntheticConfig: FinanceGoalsConfig = {
  currency: 'GBP',
  combinedGoal: 7000,
  participants: [{ artistId: A, netGoal: 4000 }, { artistId: B, netGoal: 3000 }],
  surplusFrom: A,
};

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
    { artistId: A, ...window, currency: 'GBP', net: 520, sessions: 1, unpricedSessions: 0 },
    { artistId: B, ...window, currency: 'GBP', net: 350, sessions: 1, unpricedSessions: 1 },
  ];
}
