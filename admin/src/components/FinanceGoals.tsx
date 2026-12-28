// Three rings for the month: both artists together, then each on their own.
//
// Off unless a complete private configuration names two artists the viewer can
// reach. The caller supplies the read, so this file holds no goal, no name and
// no id. Interaction notes and sources: specs/finance-goal-rings/spec.md.

import { useId, useState, type KeyboardEvent } from 'react';
import { useAsync } from './AsyncData';
import { ErrorState, LoadingState } from './StateViews';
import {
  buildFinanceGoals,
  goalMonthAt,
  goalMonthWindow,
  goalPercent,
  goalProgress,
  goalsInForce,
  monthIndex,
  parseGoalVersions,
  sameAdmission,
  shiftGoalMonth,
  type ArtistGoal,
  type CombinedGoal,
  type FinanceGoalsView,
  type GoalMonth,
  type MonthForecast,
  type PlanTotals,
  type SharedGoals,
} from '../lib/finance-goals';
import { financeGoalsCopy, type FinanceGoalsCopy } from '../lib/finance-goals-copy';
import { readReserve, type ReserveDeclaration, type ReserveEvent, type ReservePlan, type ReserveState } from '../lib/rent-reserve-plan';
import { RentReservePlan } from './RentReservePlan';
import { formatMoney } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import type { Period } from '../lib/statistics';
import type { StatisticsResult } from '../lib/statistics-api';
import './FinanceGoals.css';

export interface FinanceGoalsProps {
  /** Private, owner-controlled, by first month. Anything but complete ones renders nothing. */
  versions: unknown;
  /** Artists in the viewer's current scope. Both participants must be in it. */
  scope: readonly { id: string; name: string }[];
  load: (window: Period, artistIds: readonly string[]) => Promise<{
    statistics: StatisticsResult;
    forecasts?: readonly MonthForecast[];
  }>;
  /** Private manual plan over a declared rent reserve. Absent: no trace of it. */
  reservePlan?: ReservePlan | null;
  /** Records one planning event. Without it the plan is read-only. */
  onReserveEvent?: (event: ReserveEvent | ReserveDeclaration) => Promise<void>;
  now?: number;
}

export function FinanceGoals({ versions, scope, load, reservePlan, onReserveEvent, now = Date.now() }: FinanceGoalsProps) {
  const goals = parseGoalVersions(versions);
  if (!goals || !goalsInForce(goals, goalMonthAt(now))
    || !goals[0].participants.every((one) => scope.some((artist) => artist.id === one.artistId))) return null;
  const ids = goals[0].participants.map((one) => one.artistId);
  return (
    <GoalsCard
      firstMonth={goals[0].from}
      lastMonth={goalMonthAt(now)}
      read={(month) => load(goalMonthWindow(month), ids)}
      readAgainOn={ids.join()}
      show={(answer, month) => {
        const view = buildFinanceGoals(goalsInForce(goals, month) ?? goals[0], answer.statistics, goalMonthWindow(month), answer.forecasts);
        const reserves = view && readReserve(reservePlan, view, month);
        return view && {
          view, reserves,
          // Earned figures stay as they are; a plan in review has no amount.
          plans: (reserves ?? []).map((state) => ({
            artistId: state.artistId,
            allocated: state.status === 'ready' ? state.allocated : state.allocations.length > 0 ? null : 0,
            debt: state.debt?.outstanding ?? 0,
          })),
          names: Object.fromEntries(scope.map((artist) => [artist.id, artist.name])),
        };
      }}
      onReserveEvent={onReserveEvent}
    />
  );
}

/** The same card for a participant the owner has named: server totals, read-only. */
export function SharedFinanceGoals({ current, load }: {
  /** The current month, as just read. A newer read replaces the one on screen. */
  current: SharedGoals;
  load: (month: GoalMonth) => Promise<SharedGoals | null>;
}) {
  const { language } = useLanguage();
  return (
    <GoalsCard
      firstMonth={current.firstMonth}
      lastMonth={current.month}
      read={async (month) => {
        const answer = monthIndex(month) === monthIndex(current.month) ? current : await load(month);
        if (!answer || !sameAdmission(answer, current)) throw new Error(financeGoalsCopy[language].unavailable);
        return answer;
      }}
      readAgainOn={current}
      show={(answer, month) => (monthIndex(answer.month) === monthIndex(month) && sameAdmission(answer, current) ? { ...answer, reserves: null } : null)}
    />
  );
}

type RingKey = 'combined' | 0 | 1;

interface ShownMonth {
  view: FinanceGoalsView;
  names: Record<string, string>;
  plans: readonly PlanTotals[];
  /** The full plan with its form; null in the shared view. */
  reserves: ReserveState[] | null;
}

function GoalsCard<Answer extends object>({ firstMonth, lastMonth, read, readAgainOn, show, onReserveEvent }: {
  firstMonth: GoalMonth;
  lastMonth: GoalMonth;
  read: (month: GoalMonth) => Promise<Answer>;
  readAgainOn: unknown;
  /** Null when the answer is not for this month. */
  show: (answer: Answer, month: GoalMonth) => ShownMonth | null;
  onReserveEvent?: (event: ReserveEvent | ReserveDeclaration) => Promise<void>;
}) {
  const { language, locale } = useLanguage();
  const copy = financeGoalsCopy[language];
  const id = useId();
  const [back, setBack] = useState(0);
  const [open, setOpen] = useState<RingKey | null>(null);
  const [withForecast, setWithForecast] = useState(false);
  const [refusals, setRefusals] = useState(0);

  const month = shiftGoalMonth(lastMonth, -back);
  const first = monthIndex(firstMonth) >= monthIndex(month);
  const { data, loading, reload } = useAsync<{ answer: Answer } | { failed: string }>(
    // A failure replaces the previous figures, so a retry cannot bring them back.
    () => read(month).then((answer) => ({ answer }),
      (cause: unknown) => ({ failed: cause instanceof Error ? cause.message : copy.unavailable })),
    [monthIndex(month), readAgainOn, refusals],
  );
  // While another month loads, useAsync still holds the previous answer. `show`
  // refuses it, so one month never wears another's name.
  const shown = data && 'answer' in data ? show(data.answer, month) : null;
  const view = shown?.view ?? null;
  const reserves = shown?.reserves ?? null;
  const plans = shown?.plans ?? [];

  const nameOf = (artistId: string) => shown?.names[artistId] ?? '';
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(Date.UTC(month.year, month.month - 1, 1));
  const hasForecast = view !== null
    && [view.combined, ...view.artists].some((goal) => goal.status === 'ready' && goal.forecast !== null);
  const showForecast = hasForecast && withForecast;

  // A refusal usually means the figures moved, so read them again.
  const record = onReserveEvent && ((event: ReserveEvent | ReserveDeclaration) =>
    onReserveEvent(event).catch((cause: unknown) => { setRefusals((count) => count + 1); throw cause; }));

  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || open === null) return;
    event.stopPropagation();
    document.getElementById(`${id}-ring-${open}`)?.focus();
    setOpen(null);
  };

  const ring = (key: RingKey, name: string, goal: ArtistGoal | CombinedGoal) => (
    <GoalRing
      id={`${id}-ring-${key}`}
      controls={`${id}-detail`}
      name={name}
      goal={goal}
      planned={plannedOf(plans, goal)}
      open={open === key}
      onToggle={() => setOpen(open === key ? null : key)}
      showForecast={showForecast}
      copy={copy}
      language={language}
    />
  );
  const opened = view === null || open === null ? null : open === 'combined' ? view.combined : view.artists[open];
  const openedReserve = opened && 'artistId' in opened
    ? reserves?.find((state) => state.artistId === opened.artistId) : undefined;

  return (
    <section className="card finance-goals" aria-labelledby={`${id}-title`} onKeyDown={closeOnEscape}>
      <header className="finance-goals-head">
        <h2 id={`${id}-title`}>{copy.title}</h2>
        <div className="finance-goals-month">
          <button type="button" aria-label={copy.previous} disabled={first} onClick={() => setBack(back + 1)}>‹</button>
          <span aria-live="polite">{monthName}</span>
          <button type="button" aria-label={copy.next} disabled={back === 0} onClick={() => setBack(back - 1)}>›</button>
        </div>
      </header>
      {view ? (
        <>
          <div className="finance-goals-rings">
            {ring('combined', copy.combined, view.combined)}
            {ring(0, nameOf(view.artists[0].artistId), view.artists[0])}
            {ring(1, nameOf(view.artists[1].artistId), view.artists[1])}
          </div>
          {opened && open !== null ? (
            <div
              id={`${id}-detail`}
              className="finance-goals-detail"
              role="group"
              aria-labelledby={`${id}-ring-${open}`}
            >
              <GoalDetail goal={opened} artists={view.artists} nameOf={nameOf} showForecast={showForecast} plans={plans} totalsOnly={reserves === null} copy={copy} language={language} />
              {openedReserve ? (
                <RentReservePlan
                  key={`${openedReserve.artistId} ${monthIndex(month)}`}
                  state={openedReserve}
                  month={month}
                  current={back === 0}
                  onRecord={record}
                  copy={copy.reserve}
                  amount={(value) => money(value, language)}
                />
              ) : null}
            </div>
          ) : null}
          <p className="finance-goals-basis">{copy.basis}</p>
          {hasForecast ? (
            <label className="finance-goals-toggle">
              <input type="checkbox" checked={withForecast} onChange={(event) => setWithForecast(event.target.checked)} />
              {copy.forecastToggle}
            </label>
          ) : null}
        </>
      ) : loading ? <LoadingState label={copy.loading} />
        : <ErrorState message={data && 'failed' in data ? data.failed : copy.unavailable} onRetry={reload} />}
    </section>
  );
}

/** Planned progress of one artist. The combined ring stays earned net only. */
function plannedOf(plans: readonly PlanTotals[], goal: ArtistGoal | CombinedGoal): number {
  return ('artistId' in goal && plans.find((one) => one.artistId === goal.artistId)?.allocated) || 0;
}

const money = (value: number, language: Language) =>
  formatMoney(value / 100, 'GBP', language).replace(/[.,]00(?=\D*$)/, '');

function GoalRing({ id, controls, name, goal, planned, open, onToggle, showForecast, copy, language }: {
  id: string;
  controls: string;
  name: string;
  goal: ArtistGoal | CombinedGoal;
  planned: number;
  open: boolean;
  onToggle: () => void;
  showForecast: boolean;
  copy: FinanceGoalsCopy;
  language: Language;
}) {
  const ready = goal.status === 'ready';
  const credited = ready && 'creditedIn' in goal ? goal.creditedIn : 0;
  const own = ready ? Math.min(100, (goal.net * 100) / goal.goal) : 0;
  const credit = ready ? Math.min(100 - own, (credited * 100) / goal.goal) : 0;
  const plan = ready ? Math.min(100 - own - credit, (planned * 100) / goal.goal) : 0;
  const ahead = ready && showForecast && goal.forecast
    ? Math.min(100 - own - credit - plan, (goal.forecast.net * 100) / goal.goal) : 0;

  return (
    <button
      type="button"
      id={id}
      className="finance-goal"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={onToggle}
    >
      <span className="finance-goal-name">{name}</span>
      <span className="finance-goal-figure">
        <svg viewBox="0 0 100 100" aria-hidden="true" focusable="false">
          <circle className={ready ? 'track' : 'track is-missing'} cx="50" cy="50" r="42" pathLength="100" />
          {own > 0 ? <circle className="own" cx="50" cy="50" r="42" pathLength="100" strokeDasharray={`${own} 100`} /> : null}
          {credit > 0 ? <circle className="credited" cx="50" cy="50" r="42" pathLength="100" strokeDasharray={segments(own, credit)} /> : null}
          {plan > 0 ? ['planned', 'planned-core'].map((part) => (
            <circle key={part} className={part} cx="50" cy="50" r="42" pathLength="100" strokeDasharray={`0 ${own + credit + 0.8} ${Math.max(0.2, plan - 0.8)} 100`} />
          )) : null}
          {ahead > 0 ? <circle className="ahead" cx="50" cy="50" r="42" pathLength="100" strokeDasharray={`0 ${own + credit + plan} ${ahead} 100`} /> : null}
        </svg>
        <span className="finance-goal-percent">{ready ? `${goalPercent(goalProgress(goal), goal.goal)}%` : '—'}</span>
      </span>
      {ready ? (
        <>
          <span className="finance-goal-net">{money(goal.net, language)}</span>
          <span className="finance-goal-of">{copy.of(money(goal.goal, language))}</span>
          {credited > 0 ? <span className="finance-goal-credit">{copy.credited(money(credited, language))}</span> : null}
          {planned > 0 ? <span className="finance-goal-of">{copy.reserve.planned(money(planned, language))}</span> : null}
        </>
      ) : <span className="finance-goal-of">{goal.status === 'incomplete' ? copy.notComplete : copy.noAccess}</span>}
    </button>
  );
}

/** Short strokes, so the credited arc differs from the own one without colour. */
function segments(start: number, length: number): string {
  const parts = [0, start + 0.8];
  for (let left = length - 0.8; left > 0; left -= 3) parts.push(Math.min(2, left), 1);
  parts[parts.length - 1] = 100;
  return parts.join(' ');
}

function GoalDetail({ goal, artists, nameOf, showForecast, plans, totalsOnly, copy, language }: {
  goal: ArtistGoal | CombinedGoal;
  artists: readonly ArtistGoal[];
  nameOf: (artistId: string) => string;
  showForecast: boolean;
  plans: readonly PlanTotals[];
  /** No reserve plan panel below, so its totals are listed here. */
  totalsOnly: boolean;
  copy: FinanceGoalsCopy;
  language: Language;
}) {
  const isArtist = 'artistId' in goal;
  if (goal.status !== 'ready') {
    return (
      <>
        <p>{goal.status === 'unavailable' ? copy.unavailable : goal.incompleteSessions > 0 ? copy.incomplete(goal.incompleteSessions) : copy.monthIncomplete}</p>
        {isArtist ? null : <p>{copy.combinedIncomplete}</p>}
        {goal.unpaidSessions > 0 ? <p>{copy.unpaid}: {goal.unpaidSessions}</p> : null}
      </>
    );
  }

  const amount = (value: number) => money(value, language);
  const total = artists.reduce((sum, artist) => sum + (artist.status === 'ready' ? artist.net : 0), 0);
  // A share of the pair exists only when both sides of it are known.
  const bothKnown = artists.every((artist) => artist.status === 'ready') && total > 0;
  const share = (net: number) => `${Math.round((net * 100) / total)}%`;
  const other = isArtist ? nameOf(artists.find((artist) => artist.artistId !== goal.artistId)?.artistId ?? '') : '';

  const rows: [string, string | number, string?][] = [
    [copy.net, amount(goal.net), 'is-total'],
    [copy.goal, amount(goal.goal)],
    goal.shortfall > 0 ? [copy.shortfall, amount(goal.shortfall)] : [copy.surplus, amount(goal.surplus)],
  ];
  if (goal.gross !== null && goal.rent !== null) rows.unshift([copy.gross, amount(goal.gross)], [copy.rent, `−${amount(goal.rent)}`]);
  if ('contributions' in goal) {
    if (bothKnown) goal.contributions.forEach((one) => rows.push([copy.share(nameOf(one.artistId)), `${amount(one.net)} · ${share(one.net)}`]));
  } else {
    if (goal.creditedIn > 0) {
      rows.push([copy.creditedFrom(other), `+${amount(goal.creditedIn)}`, 'is-credited'], [copy.remaining, amount(goal.remaining)]);
    }
    if (goal.creditedOut > 0) rows.push([copy.creditedTo(other), amount(goal.creditedOut), 'is-credited']);
    if (bothKnown) rows.push([copy.shareOwn, share(goal.net)]);
  }
  const own = isArtist ? plans.find((plan) => plan.artistId === goal.artistId) : undefined;
  const planned = isArtist ? (totalsOnly ? own?.allocated ?? 0 : 0) : plans.reduce((sum, plan) => sum + (plan.allocated ?? 0), 0);
  const planInReview = isArtist ? totalsOnly && own?.allocated === null : plans.some((plan) => plan.allocated === null);
  if (planned > 0 && !planInReview) rows.push([copy.reserve.allocated, amount(planned), 'is-planned']);
  if (totalsOnly && own && own.debt > 0) rows.push([copy.reserve.debt, amount(own.debt)]);
  if (goal.paidSessions !== null) rows.push([copy.paid, goal.paidSessions]);
  if (goal.unpaidSessions > 0) rows.push([copy.unpaid, goal.unpaidSessions]);
  if (showForecast && goal.forecast) rows.push([copy.forecast, amount(goal.forecast.net), 'is-ahead']);

  return (
    <>
      <dl>
        {rows.map(([label, value, tone]) => (
          <div key={label} className={tone}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {isArtist && (goal.creditedIn > 0 || goal.creditedOut > 0) ? <p>{copy.creditNote}</p> : null}
      {planInReview ? <p>{isArtist ? copy.reserve.needsReview : copy.reserve.combinedReview}</p> : null}
      {totalsOnly && own && (planned > 0 || own.debt > 0) ? <p>{copy.reserve.notMoney}</p> : null}
      {goal.unpaidSessions > 0 ? <p>{copy.unpaidNote}</p> : null}
      {showForecast && goal.forecast ? <p>{copy.forecastNote(goal.forecast.sessions, goal.forecast.unpricedSessions)}</p> : null}
    </>
  );
}
