// A manual plan: how much of an owner-declared rent reserve is counted towards
// a salary goal, and the rent debt that leaves behind.
//
// It is a note, not money. It moves nothing, pays nothing, marks no rent as
// paid and touches no ledger. Statistics calculates studio rent but cannot say
// that a reserve exists or that rent is unpaid, so both amounts come only from
// the owner's declaration. Unknown, conflicting or unauthorized input stops the
// plan and asks for a review; nothing is ever allocated automatically.
//
// Input amounts are pounds, results whole pence. Contract: specs/finance-goal-rings.

import { exactPence, monthIndex, type ArtistGoal, type FinanceGoalsView, type GoalMonth } from './finance-goals';

export type ReserveEventKind =
  /** Counts reserve towards the month's goal and adds the same rent debt. */
  | 'allocate'
  /** Cancels one allocation entirely: its progress and its debt. */
  | 'reverse'
  /** The owner notes that debt was made good. */
  | 'repay'
  /** Corrects the debt only, up or down. */
  | 'adjust';

/** Append-only. A correction is a further event, never an edit. */
export interface ReserveEvent {
  /** Made once per intended action; a resend carries the same key. */
  key: string;
  artistId: string;
  /** The goal month the event belongs to. */
  month: GoalMonth;
  kind: ReserveEventKind;
  /** Pounds. Positive, except `adjust`, which is signed and not zero. */
  amount: number;
  /** `reverse` only: the allocation's key. */
  reverses?: string;
  /** Required for `reverse` and `adjust`. */
  note?: string;
  /** `allocate`: the figures it was decided on, in pounds. Refused if they moved. */
  seen?: { shortfall: number; availableReserve: number; unpaidRent: number };
}

/** The owner opens a month to settle it and states both amounts. Never by a date. */
export interface ReserveDeclaration {
  key: string;
  artistId: string;
  month: GoalMonth;
  kind: 'declare';
  /** Pounds; zero is a statement, a blank is not. */
  availableReserve: number;
  unpaidRent: number;
}

export interface ReservePlan {
  enabled: boolean;
  currency: 'GBP';
  /** One artist's month the owner has opened to settle. Never opened by a date. */
  eligible: { artistId: string; month: GoalMonth }[];
  /** Owner's own statement for the month, before that month's allocations. */
  declarations: { artistId: string; month: GoalMonth; availableReserve: number; unpaidRent: number }[];
  /** In the order they were recorded. */
  events: ReserveEvent[];
}

export type ReserveReview =
  | 'invalid'
  | 'conflict'
  | 'ineligible'
  | 'undeclared'
  | 'figures'
  | 'over_cap';

export interface RentDebt {
  carried: number;
  added: number;
  repaid: number;
  adjusted: number;
  outstanding: number;
}

/** `allocations`: this month's, not reversed. `debt` null when the log cannot be trusted. */
export type ReserveState = { artistId: string; allocations: { key: string; amount: number }[] } & (
  | { status: 'review'; reason: ReserveReview; debt: RentDebt | null }
  | {
      status: 'ready';
      /** False when the owner has not opened this month. */
      open: boolean;
      declaredReserve: number;
      declaredUnpaid: number;
      /** Planned progress. Never part of net, credit or a combined total. */
      allocated: number;
      /** The most that can still be allocated. */
      available: number;
      /** Goal still not covered by net, credit and the plan. */
      remaining: number;
      debt: RentDebt;
    }
);

const sameMonth = (a: GoalMonth, b: GoalMonth) => monthIndex(a) === monthIndex(b);

/** The plan with one more statement for a month; the latest one counts. */
export function withDeclaration(plan: ReservePlan, { artistId, month, availableReserve, unpaidRent }: ReserveDeclaration): ReservePlan {
  const others = plan.declarations.filter((one) => one.artistId !== artistId || !sameMonth(one.month, month));
  const declarations = [...others, { artistId, month, availableReserve, unpaidRent }];
  return { ...plan, eligible: declarations, declarations };
}

/** A typed amount in pounds, or null. */
export function parsePounds(text: string): number | null {
  return /^\d{1,7}([.,]\d{1,2})?$/.test(text.trim()) ? Number(text.trim().replace(',', '.')) : null;
}

const isMonth = (month: GoalMonth | undefined) =>
  !!month && Number.isInteger(month.year) && Number.isInteger(month.month) && month.month >= 1 && month.month <= 12;

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

function validEvent(event: ReserveEvent): boolean {
  if (!event) return false;
  const amount = exactPence(event.amount);
  const noted = isText(event.note);
  if (!isText(event.key) || !isText(event.artistId) || !isMonth(event.month) || amount === null) return false;
  switch (event.kind) {
    case 'allocate': case 'repay': return amount > 0;
    case 'reverse': return amount > 0 && isText(event.reverses) && noted;
    case 'adjust': return amount !== 0 && noted;
    default: return false;
  }
}

const sameEvent = (a: ReserveEvent, b: ReserveEvent) =>
  a.artistId === b.artistId && sameMonth(a.month, b.month) && a.kind === b.kind
  && a.amount === b.amount && a.reverses === b.reverses && (a.note ?? '') === (b.note ?? '');

/** Resends collapse to one. The same key with other content is a conflict. */
function uniqueEvents(events: readonly ReserveEvent[]): ReserveEvent[] | null {
  const seen = new Map<string, ReserveEvent>();
  for (const event of events) {
    const earlier = seen.get(event.key);
    if (earlier && !sameEvent(earlier, event)) return null;
    if (!earlier) seen.set(event.key, event);
  }
  return [...seen.values()];
}

interface Log {
  debt: RentDebt;
  allocations: { key: string; amount: number }[];
}

/** The whole log is checked, whichever month is shown: debt may never go below zero. */
function readLog(events: readonly ReserveEvent[], artistId: string, shown: GoalMonth): Log | null {
  const debt: RentDebt = { carried: 0, added: 0, repaid: 0, adjusted: 0, outstanding: 0 };
  const allocations = new Map<string, { month: GoalMonth; amount: number }>();
  let running = 0;
  const ordered = events.filter((event) => event.artistId === artistId)
    .sort((a, b) => monthIndex(a.month) - monthIndex(b.month));
  for (const event of ordered) {
    const amount = exactPence(event.amount)!;
    let change = amount;
    if (event.kind === 'allocate') allocations.set(event.key, { month: event.month, amount });
    if (event.kind === 'repay') change = -amount;
    if (event.kind === 'reverse') {
      const target = allocations.get(event.reverses!);
      if (!target || target.amount !== amount || !sameMonth(target.month, event.month)) return null;
      allocations.delete(event.reverses!);
      change = -amount;
    }
    running += change;
    if (running < 0 || !Number.isSafeInteger(running)) return null;
    if (monthIndex(event.month) > monthIndex(shown)) continue;
    debt.outstanding = running;
    if (!sameMonth(event.month, shown)) debt.carried = running;
    else if (event.kind === 'repay') debt.repaid += amount;
    else if (event.kind === 'adjust') debt.adjusted += amount;
    else debt.added += change;
  }
  return {
    debt,
    allocations: [...allocations].filter(([, one]) => sameMonth(one.month, shown))
      .map(([key, one]) => ({ key, amount: one.amount })),
  };
}

/** Null when the owner has no plan at all; the rings then look as they did. */
export function readReserve(plan: ReservePlan | null | undefined, view: FinanceGoalsView, shown: GoalMonth): ReserveState[] | null {
  if (!plan || plan.enabled !== true) return null;
  return view.artists.map((artist) => readArtistReserve(plan, view, artist, shown));
}

function readArtistReserve(plan: ReservePlan, view: FinanceGoalsView, artist: ArtistGoal, shown: GoalMonth): ReserveState {
  const { artistId } = artist;
  const known = view.artists.map((one) => one.artistId);
  const review = (reason: ReserveReview, log: Log | null = null): ReserveState =>
    ({ artistId, status: 'review', reason, debt: log?.debt ?? null, allocations: log?.allocations ?? [] });

  if (plan.currency !== 'GBP' || ![plan.eligible, plan.declarations, plan.events].every(Array.isArray)) return review('invalid');
  if (!plan.events.every((event) => validEvent(event) && known.includes(event.artistId))) return review('invalid');
  const events = uniqueEvents(plan.events);
  if (!events) return review('conflict');
  const log = readLog(events, artistId, shown);
  if (!log) return review('conflict');

  const here = (one: { artistId: string; month: GoalMonth }) => one?.artistId === artistId && isMonth(one.month) && sameMonth(one.month, shown);
  const allocated = log.allocations.reduce((sum, one) => sum + one.amount, 0);
  const opened = plan.eligible.filter(here).length;
  if (opened > 1) return review('conflict', log);
  if (!opened) {
    if (allocated > 0) return review('ineligible', log);
    return {
      artistId, status: 'ready', open: false, declaredReserve: 0, declaredUnpaid: 0, allocated: 0, available: 0,
      remaining: artist.status === 'ready' ? artist.remaining : 0, ...log,
    };
  }

  const declared = plan.declarations.filter(here);
  if (declared.length !== 1) return review(declared.length ? 'conflict' : 'undeclared', log);
  const reserve = exactPence(declared[0].availableReserve);
  const unpaid = exactPence(declared[0].unpaidRent);
  if (reserve === null || unpaid === null || reserve < 0 || unpaid < 0) return review('invalid', log);
  // The shortfall depends on the other artist's surplus, so both must be known.
  if (artist.status !== 'ready' || view.combined.status !== 'ready') return review('figures', log);

  const cap = Math.min(artist.remaining, reserve, unpaid);
  // Also reached later, when a late payment lowers the shortfall.
  if (allocated > cap) return review('over_cap', log);
  return {
    artistId, status: 'ready', open: true, declaredReserve: reserve, declaredUnpaid: unpaid,
    allocated, available: cap - allocated, remaining: artist.remaining - allocated, ...log,
  };
}

/**
 * The plan with one more event, or why it is refused. A resend returns the plan
 * unchanged. Corrections stay possible while a month is over its cap.
 */
export function recordReserveEvent(plan: ReservePlan, view: FinanceGoalsView, event: ReserveEvent):
  { plan: ReservePlan } | { refused: ReserveReview } {
  if (plan.enabled !== true || !validEvent(event)) return { refused: 'invalid' };
  const earlier = plan.events.find((one) => one.key === event.key);
  if (earlier) return sameEvent(earlier, event) ? { plan } : { refused: 'conflict' };
  const next = { ...plan, events: [...plan.events, event] };
  const state = readReserve(next, view, event.month)?.find((one) => one.artistId === event.artistId);
  if (!state) return { refused: 'invalid' };
  if (state.status === 'review' && (event.kind === 'allocate' || !state.debt)) return { refused: state.reason };
  return { plan: next };
}
