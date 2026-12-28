// The private goals behind the rings on Statistics, and the one planning write.
//
// get_finance_goals answers null unless the owner has configured a group, listed
// this viewer and given view_finance on both artists. Any other answer, an
// unknown shape or a database without the migration also means "off": the screen
// then shows nothing, never a partial figure.

import { ApiError, type CrmClient } from './api';
import { describeApiFailure } from './api-errors';
import { exactPence, parseGoalMonth, parseSharedGoals, type GoalMonth, type SharedGoals } from './finance-goals';
import type { ReserveDeclaration, ReserveEvent, ReservePlan } from './rent-reserve-plan';
import { currentLanguage } from './i18n';

export interface FinanceGoalsAnswer {
  workspaceId: string;
  /** Checked by parseGoalVersions before anything is shown. */
  versions: unknown;
  plan: ReservePlan | null;
  mayRecord: boolean;
}

const NO_MONTH: GoalMonth = { year: 0, month: 0 };

/** A first of the month, or a month no check accepts. */
export const parseMonth = (value: unknown): GoalMonth => parseGoalMonth(value) ?? NO_MONTH;
const monthText = ({ year, month }: GoalMonth) => `${year}-${String(month).padStart(2, '0')}-01`;

function parsePlan(value: unknown): ReservePlan | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const withMonth = (list: unknown) => (Array.isArray(list)
    ? list.map((one) => (one && typeof one === 'object' ? { ...one, month: parseMonth((one as { month?: unknown }).month) } : one))
    : list);
  const declarations = withMonth(raw.declarations);
  // The owner's statement for a month is what opens it.
  return {
    enabled: raw.enabled, currency: raw.currency, eligible: declarations, declarations, events: withMonth(raw.events),
  } as unknown as ReservePlan;
}

export function createFinanceGoalsApi(client: CrmClient) {
  return {
    async loadFinanceGoals(): Promise<FinanceGoalsAnswer | null> {
      const { data, error } = await client.rpc('get_finance_goals');
      const raw = data as Record<string, unknown> | null;
      // Told apart from "off", so an open card can offer to try again.
      if (error) throw new ApiError(describeApiFailure(error, 'load net goals', currentLanguage()), error);
      if (!raw || typeof raw !== 'object' || typeof raw.workspaceId !== 'string') return null;
      return {
        workspaceId: raw.workspaceId, versions: raw.versions, plan: parsePlan(raw.plan), mayRecord: raw.mayRecord === true,
      };
    },

    /**
     * One month of totals for a participant the owner has named. The caller sends
     * no artist and no group; null means "off", as it does everywhere else here.
     */
    async loadSharedFinanceGoals(month: GoalMonth): Promise<SharedGoals | null> {
      const { data, error } = await client.rpc('get_shared_finance_goals', { p_month: monthText(month) });
      if (error) throw new ApiError(describeApiFailure(error, 'load net goals', currentLanguage()), error);
      return parseSharedGoals(data, month);
    },

    /** The server checks permission, month, cap and key again; it moves no money. */
    async recordRentReserveEvent(workspaceId: string, event: ReserveEvent | ReserveDeclaration): Promise<void> {
      const declared = event.kind === 'declare' ? event : event.seen;
      const { error } = await client.rpc('record_rent_reserve_event', {
        p_workspace_id: workspaceId,
        p_key: event.key,
        p_artist_id: event.artistId,
        p_month: monthText(event.month),
        p_kind: event.kind,
        p_amount_pence: event.kind === 'declare' ? null : exactPence(event.amount),
        p_reserve_pence: declared ? exactPence(declared.availableReserve) : null,
        p_unpaid_pence: declared ? exactPence(declared.unpaidRent) : null,
        p_reverses: event.kind === 'declare' ? null : event.reverses ?? null,
        p_note: event.kind === 'declare' ? null : event.note ?? null,
        p_seen_shortfall_pence: event.kind === 'declare' || !event.seen ? null : exactPence(event.seen.shortfall),
      });
      if (error) throw new ApiError(describeApiFailure(error, 'record that planning entry', currentLanguage()), error);
    },
  };
}

export type FinanceGoalsApi = ReturnType<typeof createFinanceGoalsApi>;
