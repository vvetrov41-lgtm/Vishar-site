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
  goalsInForce,
  monthIndex,
  parseGoalVersions,
  shiftGoalMonth,
  type ArtistGoal,
  type CombinedGoal,
  type FinanceGoalsVersion,
  type MonthForecast,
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

export function FinanceGoals({ versions, now = Date.now(), ...rest }: FinanceGoalsProps) {
  const goals = parseGoalVersions(versions);
  if (!goals || !goalsInForce(goals, goalMonthAt(now))
    || !goals[0].participants.every((one) => rest.scope.some((artist) => artist.id === one.artistId))) return null;
  return <GoalsCard versions={goals} now={now} {...rest} />;
}

type RingKey = 'combined' | 0 | 1;

function GoalsCard({ versions, scope, load, now, reservePlan, onReserveEvent }: Omit<FinanceGoalsProps, 'versions' | 'now'> & {
  versions: FinanceGoalsVersion[];
  now: number;
}) {
  const { language, locale } = useLanguage();
  const copy = financeGoalsCopy[language];
  const id = useId();
  const [back, setBack] = useState(0);
  const [open, setOpen] = useState<RingKey | null>(null);
  const [withForecast, setWithForecast] = useState(false);
  const [refusals, setRefusals] = useState(0);

  const month = shiftGoalMonth(goalMonthAt(now), -back);
  const first = monthIndex(versions[0].from) >= monthIndex(month);
  const config = goalsInForce(versions, month) ?? versions[0];
  const window = goalMonthWindow(month);
  const ids = config.participants.map((one) => one.artistId);
  const { data, loading, reload } = useAsync(
    // A failure replaces the previous figures, so a retry cannot bring them back.
    () => load(window, ids).catch((cause: unknown) => ({ failed: cause instanceof Error ? cause.message : copy.unavailable })),
    [window.from, window.to, ids.join(), refusals],
  );
  // While another month loads, useAsync still holds the previous answer.
  // buildFinanceGoals refuses it, so one month never wears another's name.
  const view = data && 'statistics' in data ? buildFinanceGoals(config, data.statistics, window, data.forecasts) : null;

  const reserves = view ? readReserve(reservePlan, view, month) : null;

  const nameOf = (artistId: string) => scope.find((artist) => artist.id === artistId)?.name ?? '';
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
      planned={plannedOf(reserves, goal)}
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
              <GoalDetail goal={opened} artists={view.artists} nameOf={nameOf} showForecast={showForecast} reserves={reserves} copy={copy} language={language} />
              {openedReserve ? (
                <RentReservePlan
                  key={`${openedReserve.artistId} ${window.from}`}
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
function plannedOf(reserves: ReserveState[] | null, goal: ArtistGoal | CombinedGoal): number {
  if (!('artistId' in goal)) return 0;
  const state = reserves?.find((one) => one.artistId === goal.artistId);
  return state?.status === 'ready' ? state.allocated : 0;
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
        <span className="finance-goal-percent">{ready ? `${goalPercent(goal.net, goal.goal)}%` : '—'}</span>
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

function GoalDetail({ goal, artists, nameOf, showForecast, reserves, copy, language }: {
  goal: ArtistGoal | CombinedGoal;
  artists: readonly ArtistGoal[];
  nameOf: (artistId: string) => string;
  showForecast: boolean;
  reserves: ReserveState[] | null;
  copy: FinanceGoalsCopy;
  language: Language;
}) {
  const isArtist = 'artistId' in goal;
  if (goal.status !== 'ready') {
    return (
      <>
        <p>{goal.status === 'incomplete' ? copy.incomplete(goal.incompleteSessions) : copy.unavailable}</p>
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
    [copy.gross, amount(goal.gross)],
    [copy.rent, `−${amount(goal.rent)}`],
    [copy.net, amount(goal.net), 'is-total'],
    [copy.goal, amount(goal.goal)],
    goal.shortfall > 0 ? [copy.shortfall, amount(goal.shortfall)] : [copy.surplus, amount(goal.surplus)],
  ];
  if ('contributions' in goal) {
    if (bothKnown) goal.contributions.forEach((one) => rows.push([copy.share(nameOf(one.artistId)), `${amount(one.net)} · ${share(one.net)}`]));
  } else {
    if (goal.creditedIn > 0) {
      rows.push([copy.creditedFrom(other), `+${amount(goal.creditedIn)}`, 'is-credited'], [copy.remaining, amount(goal.remaining)]);
    }
    if (goal.creditedOut > 0) rows.push([copy.creditedTo(other), amount(goal.creditedOut), 'is-credited']);
    if (bothKnown) rows.push([copy.shareOwn, share(goal.net)]);
  }
  const planned = (reserves ?? []).reduce((sum, state) => sum + (state.status === 'ready' ? state.allocated : 0), 0);
  const planInReview = (reserves ?? []).some((state) => state.status === 'review' && state.allocations.length > 0);
  if (!isArtist && planned > 0 && !planInReview) rows.push([copy.reserve.allocated, amount(planned), 'is-planned']);
  rows.push([copy.paid, goal.paidSessions]);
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
      {!isArtist && planInReview ? <p>{copy.reserve.combinedReview}</p> : null}
      {goal.unpaidSessions > 0 ? <p>{copy.unpaidNote}</p> : null}
      {showForecast && goal.forecast ? <p>{copy.forecastNote(goal.forecast.sessions, goal.forecast.unpricedSessions)}</p> : null}
    </>
  );
}
