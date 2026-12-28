// Monthly net goals for exactly two artists: a pure view over get_statistics.
//
// Net is `studio_share.artist_net`: completed, paid tattoo sessions and
// touch-ups by session date, less the rent crm_private.studio_fee_for_price
// calculates per session (guest rates included). Nothing here knows the rent
// rule, reads the payments ledger, or sees a client record.
//
// Every amount below is in whole pence. Contract: specs/finance-goal-rings.

import { DEFAULT_TIMEZONE, zonedParts, zonedTimestamp } from './calendar-week';
import type { Period } from './statistics';
import type { StatisticsResult } from './statistics-api';

export interface FinanceGoalsConfig {
  currency: 'GBP';
  /** Net goals in pounds, in display order. The combined goal is their sum. */
  participants: readonly [FinanceGoalParticipant, FinanceGoalParticipant];
  /** The one artist whose surplus may count towards the other; null for none. */
  surplusFrom: string | null;
}

export interface FinanceGoalParticipant {
  artistId: string;
  netGoal: number;
}

/** Goals in force from a month until the next version. */
export type FinanceGoalsVersion = FinanceGoalsConfig & { from: GoalMonth };

/** A calendar month in Europe/London. `month` is 1 to 12. */
export interface GoalMonth {
  year: number;
  month: number;
}

/**
 * Confirmed work still ahead inside the shown month, after rent. The current
 * `finance.forecast` cannot supply it: that block covers every future date,
 * mixes in estimates and is before rent. Absent until the server returns it.
 */
export interface MonthForecast {
  /** Names the exact source; anything else is not this figure and is hidden. */
  source: 'confirmed_month_net';
  artistId: string;
  from: string;
  to: string;
  currency: 'GBP';
  /** Pounds, only sessions with a saved price, each counted once. */
  net: number;
  sessions: number;
  unpricedSessions: number;
}

export type GoalStatus =
  | 'ready'
  /** Paid work without a usable GBP price, or another currency. */
  | 'incomplete'
  /** No finance access, or no figure returned. */
  | 'unavailable';

interface ReadyFigures {
  status: 'ready';
  goal: number;
  /** Null in the shared view: a participant is not shown the other's detail. */
  gross: number | null;
  rent: number | null;
  net: number;
  /** Net above the goal; zero when short. */
  surplus: number;
  /** Goal not covered by the artist's own net. */
  shortfall: number;
  paidSessions: number | null;
  unpaidSessions: number;
  forecast: { net: number; sessions: number; unpricedSessions: number } | null;
}

interface MissingFigures {
  status: 'incomplete' | 'unavailable';
  goal: number;
  incompleteSessions: number;
  unpaidSessions: number;
}

export type ArtistGoal = { artistId: string } & (
  | (ReadyFigures & {
      /** Progress counted from the other artist's surplus. Not in `net`. */
      creditedIn: number;
      /** Surplus counted towards the other artist. `net` is not reduced. */
      creditedOut: number;
      /** Shortfall left after `creditedIn`. */
      remaining: number;
    })
  | MissingFigures
);

export type CombinedGoal =
  | (ReadyFigures & { contributions: { artistId: string; net: number }[] })
  | MissingFigures;

export interface FinanceGoalsView {
  combined: CombinedGoal;
  artists: [ArtistGoal, ArtistGoal];
}

// ---------------------------------------------------------------------------
// Configuration: absent, malformed or partial means the feature is off
// ---------------------------------------------------------------------------

/**
 * Whole pence, or null. Only a real number that is exactly pounds and pence
 * passes: null, a blank, text, NaN, an overflow or a third decimal is unknown,
 * and unknown is never zero.
 */
export function exactPence(pounds: unknown): number | null {
  if (typeof pounds !== 'number' || !Number.isFinite(pounds)) return null;
  const value = Math.round(pounds * 100);
  return Number.isSafeInteger(value) && value / 100 === pounds ? value : null;
}
const nonNegativePence = (value: unknown) => {
  const amount = exactPence(value);
  return amount !== null && amount >= 0 ? amount : null;
};
const count = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null);
const isGoal = (value: unknown): value is number => (exactPence(value) ?? 0) > 0;

export function parseFinanceGoalsConfig(value: unknown): FinanceGoalsConfig | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<FinanceGoalsConfig>;
  if (raw.currency !== 'GBP') return null;
  const people: unknown = raw.participants;
  if (!Array.isArray(people) || people.length !== 2) return null;
  if (!people.every((one) => one && typeof one.artistId === 'string' && one.artistId && isGoal(one.netGoal))) return null;
  const [first, second] = people as [FinanceGoalParticipant, FinanceGoalParticipant];
  if (first.artistId === second.artistId || !Number.isSafeInteger(exactPence(first.netGoal)! + exactPence(second.netGoal)!)) return null;
  const surplusFrom = raw.surplusFrom ?? null;
  if (surplusFrom !== null && surplusFrom !== first.artistId && surplusFrom !== second.artistId) return null;
  return {
    currency: 'GBP',
    participants: [
      { artistId: first.artistId, netGoal: first.netGoal },
      { artistId: second.artistId, netGoal: second.netGoal },
    ],
    surplusFrom,
  };
}

/** All versions of one group, oldest first. One bad version turns the feature off. */
export function parseGoalVersions(value: unknown): FinanceGoalsVersion[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const versions: FinanceGoalsVersion[] = [];
  for (const raw of value) {
    const config = parseFinanceGoalsConfig(raw);
    const from = parseGoalMonth(raw?.from);
    if (!config || !from) return null;
    const version = { ...config, from };
    const last = versions[versions.length - 1];
    if (last && (monthIndex(last.from) >= monthIndex(version.from)
      || last.participants.some((one, index) => one.artistId !== version.participants[index].artistId))) return null;
    versions.push(version);
  }
  return versions;
}

/** The first of a month as the server writes it, or null. */
export function parseGoalMonth(value: unknown): GoalMonth | null {
  const match = typeof value === 'string' ? /^(\d{4})-(0[1-9]|1[0-2])-01$/.exec(value) : null;
  return match ? { year: Number(match[1]), month: Number(match[2]) } : null;
}

export const monthIndex = (month: GoalMonth) => month.year * 12 + month.month;

/** The goals in force in a month, or null before the first. */
export function goalsInForce(versions: readonly FinanceGoalsVersion[], month: GoalMonth): FinanceGoalsVersion | null {
  return versions.filter((one) => monthIndex(one.from) <= monthIndex(month)).pop() ?? null;
}

// ---------------------------------------------------------------------------
// Months
// ---------------------------------------------------------------------------

export function goalMonthAt(instant: number): GoalMonth {
  const { year, month } = zonedParts(instant, DEFAULT_TIMEZONE);
  return { year, month };
}

export function shiftGoalMonth({ year, month }: GoalMonth, by: number): GoalMonth {
  const index = year * 12 + (month - 1) + by;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** [first midnight, next month's first midnight) in London, whatever the browser's zone. */
export function goalMonthWindow(value: GoalMonth): Period {
  const start = (at: GoalMonth) =>
    new Date(zonedTimestamp({ ...at, day: 1 }, DEFAULT_TIMEZONE)).toISOString();
  return { from: start(value), to: start(shiftGoalMonth(value, 1)) };
}

const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b);

export function coversWindow(answer: { from: string; to: string }, window: Period): boolean {
  return sameInstant(answer.from, window.from) && sameInstant(answer.to, window.to);
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

/** Null when the answer is for another window than the one shown. */
export function buildFinanceGoals(
  config: FinanceGoalsConfig,
  result: StatisticsResult,
  window: Period,
  forecasts: readonly MonthForecast[] = [],
): FinanceGoalsView | null {
  if (!coversWindow(result, window)) return null;

  const ids = config.participants.map((participant) => participant.artistId);
  // The answer must be for exactly these two, once each.
  const answers: unknown = result.artists;
  const exact = Array.isArray(answers) && answers.length === 2
    && ids.every((id) => answers.some((artist) => artist?.artist_id === id));
  const ahead = readForecasts(forecasts, ids, window);
  const [first, second] = config.participants.map((participant) =>
    readArtist(participant, exact ? result : null, ahead)) as [ArtistGoal, ArtistGoal];

  // One direction only, and capped twice: by the giver's surplus and by what
  // the other artist still lacks. It moves progress, never money.
  const giver = [first, second].find((artist) => artist.artistId === config.surplusFrom);
  const taker = giver === first ? second : first;
  if (giver?.status === 'ready' && taker.status === 'ready') {
    const credit = Math.min(giver.surplus, taker.shortfall);
    giver.creditedOut = credit;
    taker.creditedIn = credit;
    taker.remaining = taker.shortfall - credit;
  }

  return { combined: combine(first, second), artists: [first, second] };
}

type Ahead = NonNullable<ReadyFigures['forecast']>;

/** One bad, repeated or unknown entry hides the whole forecast. */
function readForecasts(entries: readonly MonthForecast[], ids: readonly string[], window: Period): Map<string, Ahead> {
  const read = new Map<string, Ahead>();
  if (!Array.isArray(entries)) return read;
  for (const entry of entries) {
    const net = nonNegativePence(entry?.net);
    const sessions = count(entry?.sessions);
    const unpricedSessions = count(entry?.unpricedSessions);
    if (
      net === null || sessions === null || unpricedSessions === null || (sessions === 0 && net > 0)
      || entry.source !== 'confirmed_month_net' || entry.currency !== 'GBP'
      || !coversWindow(entry, window) || !ids.includes(entry.artistId) || read.has(entry.artistId)
    ) return new Map();
    read.set(entry.artistId, { net, sessions, unpricedSessions });
  }
  return read;
}

function readArtist(participant: FinanceGoalParticipant, result: StatisticsResult | null, ahead: Map<string, Ahead>): ArtistGoal {
  const goal = exactPence(participant.netGoal)!;
  const artistId = participant.artistId;
  const missing = (status: MissingFigures['status'], incompleteSessions = 0, unpaidSessions = 0): ArtistGoal =>
    ({ artistId, status, goal, incompleteSessions, unpaidSessions });

  const answer = result?.artists.find((artist) => artist.artist_id === artistId);
  const share = answer?.finance === true ? answer.current?.finance?.studio_share : undefined;
  if (!share || typeof share.currency !== 'string') return missing('unavailable');

  const paid = count(share.sessions);
  const incomplete = count(share.incomplete_sessions);
  const unpaid = count(share.unpaid_sessions);
  if (paid === null || incomplete === null || unpaid === null) return missing('unavailable');
  if (share.currency !== 'GBP' || incomplete > 0) return missing('incomplete', incomplete, unpaid);

  const gross = nonNegativePence(share.gross);
  const rent = nonNegativePence(share.studio_fee);
  const net = nonNegativePence(share.artist_net);
  // The server's own figures must agree. This is not a second rent rule.
  if (gross === null || rent === null || net === null || gross - rent !== net || (paid === 0 && gross > 0)) {
    return missing('unavailable');
  }

  const shortfall = Math.max(0, goal - net);
  return {
    artistId, status: 'ready', goal, gross, rent, net,
    surplus: Math.max(0, net - goal),
    shortfall,
    paidSessions: paid,
    unpaidSessions: unpaid,
    forecast: ahead.get(artistId) ?? null,
    creditedIn: 0,
    creditedOut: 0,
    remaining: shortfall,
  };
}

const plus = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

function combine(first: ArtistGoal, second: ArtistGoal): CombinedGoal {
  const goal = first.goal + second.goal;
  // Gross, where known, bounds rent and net, so one check covers every sum here.
  if (first.status !== 'ready' || second.status !== 'ready' || !Number.isSafeInteger((first.gross ?? first.net) + (second.gross ?? second.net))) {
    const either = [first, second];
    return {
      status: either.every((artist) => artist.status !== 'incomplete') || either.some((artist) => artist.status === 'unavailable') ? 'unavailable' : 'incomplete',
      goal,
      incompleteSessions: either.reduce((sum, artist) => sum + (artist.status === 'ready' ? 0 : artist.incompleteSessions), 0),
      unpaidSessions: first.unpaidSessions + second.unpaidSessions,
    };
  }
  // Own nets only. The credited surplus is already inside the giver's net.
  const net = first.net + second.net;
  return {
    status: 'ready', goal, net,
    gross: plus(first.gross, second.gross),
    rent: plus(first.rent, second.rent),
    surplus: Math.max(0, net - goal),
    shortfall: Math.max(0, goal - net),
    paidSessions: plus(first.paidSessions, second.paidSessions),
    unpaidSessions: first.unpaidSessions + second.unpaidSessions,
    forecast: first.forecast && second.forecast && Number.isSafeInteger(first.forecast.net + second.forecast.net)
      ? {
          net: first.forecast.net + second.forecast.net,
          sessions: first.forecast.sessions + second.forecast.sessions,
          unpricedSessions: first.forecast.unpricedSessions + second.forecast.unpricedSessions,
        }
      : null,
    contributions: [first, second].map((artist) => ({ artistId: artist.artistId, net: artist.net })),
  };
}

/** Whole percent, rounded down so 99.9% never reads as reached. */
export function goalPercent(value: number, goal: number): number {
  return Math.floor((value * 100) / goal);
}

/**
 * What counts towards the ring. For one artist: own net up to the goal, plus the
 * credit from the other's surplus. Together: both nets once, with no credit.
 */
export function goalProgress(goal: Extract<ArtistGoal | CombinedGoal, { status: 'ready' }>): number {
  return 'creditedIn' in goal ? Math.min(goal.net, goal.goal) + goal.creditedIn : goal.net;
}

// ---------------------------------------------------------------------------
// The shared view: totals the server worked out for one named participant
// ---------------------------------------------------------------------------

/** Planned progress of one artist. `allocated` is null while the plan needs review. */
export interface PlanTotals {
  artistId: string;
  allocated: number | null;
  debt: number;
}

export interface SharedGoals {
  month: GoalMonth;
  firstMonth: GoalMonth;
  /** The viewer's own artist. The other one's id is not sent. */
  artistId: string;
  /** The server's opaque name for this issued access to this pair. Never shown. */
  admission: string;
  names: Record<string, string>;
  view: FinanceGoalsView;
  plans: PlanTotals[];
}

const OTHER = 'other';

/** Null unless the whole answer is for this month and adds up. */
export function parseSharedGoals(value: unknown, month: GoalMonth): SharedGoals | null {
  const raw = value as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || raw.currency !== 'GBP' || typeof raw.artistId !== 'string' || !raw.artistId
    || typeof raw.admission !== 'string' || !/^[0-9a-f]{64}$/.test(raw.admission)) return null;
  const shown = parseGoalMonth(raw.month);
  const firstMonth = parseGoalMonth(raw.firstMonth);
  if (!shown || !firstMonth || monthIndex(shown) !== monthIndex(month) || monthIndex(firstMonth) > monthIndex(month)) return null;
  const ready = raw.status === 'ready';
  if (!ready && raw.status !== 'incomplete') return null;
  const people: unknown = raw.participants;
  if (!Array.isArray(people) || people.length !== 2 || people.filter((one) => one?.self === true).length !== 1) return null;

  const names: Record<string, string> = {};
  const plans: PlanTotals[] = [];
  const artists: ArtistGoal[] = [];
  for (const one of people as Record<string, unknown>[]) {
    const artistId = one?.self === true ? raw.artistId : OTHER;
    if (!one || typeof one.name !== 'string' || !isGoal(one.goal)) return null;
    names[artistId] = one.name;
    const goal = exactPence(one.goal)!;
    if (one.plan) {
      const plan = one.plan as Record<string, unknown>;
      const allocated = plan.allocated === null ? null : nonNegativePence(plan.allocated);
      const debt = nonNegativePence(plan.debt);
      if (debt === null || (plan.allocated !== null && allocated === null)) return null;
      plans.push({ artistId, allocated, debt });
    }
    if (!ready) {
      artists.push({ artistId, status: 'incomplete', goal, incompleteSessions: 0, unpaidSessions: 0 });
      continue;
    }
    const net = nonNegativePence(one.net);
    const creditedIn = nonNegativePence(one.creditedIn);
    if (net === null || creditedIn === null) return null;
    const shortfall = Math.max(0, goal - net);
    artists.push({
      artistId, status: 'ready', goal, net, gross: null, rent: null, paidSessions: null, unpaidSessions: 0, forecast: null,
      surplus: Math.max(0, net - goal), shortfall, creditedIn, creditedOut: 0, remaining: shortfall - creditedIn,
    });
  }
  const [first, second] = artists as [ArtistGoal, ArtistGoal];
  if (first.status === 'ready' && second.status === 'ready') {
    first.creditedOut = second.creditedIn;
    second.creditedOut = first.creditedIn;
    if ([first, second].some((one) => one.remaining < 0 || one.creditedOut > one.surplus)) return null;
  }
  return { month: shown, firstMonth, artistId: raw.artistId, admission: raw.admission, names, plans, view: { combined: combine(first, second), artists: [first, second] } };
}

/** Both answers belong to one admission of one own artist. */
export const sameAdmission = (a: SharedGoals, b: SharedGoals) => a.admission === b.admission && a.artistId === b.artistId;
