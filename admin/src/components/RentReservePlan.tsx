// The planning part of one artist's breakdown: what was planned from the
// declared reserve, the rent debt it leaves, and one form to record an event.
// Labels say "plan" throughout, because none of this is a payment.

import { useRef, useState, type FormEvent } from 'react';
import type { FinanceGoalsCopy } from '../lib/finance-goals-copy';
import type { GoalMonth } from '../lib/finance-goals';
import { parsePounds, type ReserveEvent, type ReserveEventKind, type ReserveState } from '../lib/rent-reserve-plan';

export function RentReservePlan({ state, month, current, onRecord, copy, amount }: {
  state: ReserveState;
  month: GoalMonth;
  /** Repayments and adjustments belong to the month they are noted in. */
  current: boolean;
  onRecord?: (event: ReserveEvent) => Promise<void>;
  copy: FinanceGoalsCopy['reserve'];
  amount: (pence: number) => string;
}) {
  const { debt } = state;
  const hasDebt = debt !== null && [debt.carried, debt.added, debt.repaid, debt.adjusted, debt.outstanding].some((value) => value !== 0);
  const signed = (value: number) => `${value < 0 ? '−' : '+'}${amount(Math.abs(value))}`;
  const actions: ReserveEventKind[] = [];
  if (state.status === 'ready' && state.available > 0) actions.push('allocate');
  if (state.debt && state.allocations.length > 0) actions.push('reverse');
  if (current && debt && debt.outstanding > 0) actions.push('repay', 'adjust');

  const plan: [string, number][] = state.status === 'ready' && state.open ? [
    [copy.declaredUnpaid, state.declaredUnpaid],
    [copy.declaredReserve, state.declaredReserve],
    [copy.allocated, state.allocated],
    [copy.remaining, state.remaining],
    [copy.available, state.available],
  ] : [];

  return (
    <section className="rent-reserve">
      <h3>{copy.title}</h3>
      <p>{copy.notMoney}</p>
      {state.status === 'review' ? <p className="rent-reserve-review">{copy.review[state.reason]}</p> : null}
      {state.status === 'ready' && !state.open ? <p>{copy.closed}</p> : null}
      {plan.length ? (
        <dl>{plan.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{amount(value)}</dd></div>)}</dl>
      ) : null}
      {hasDebt ? (
        <>
          <h4>{copy.debt}</h4>
          <dl>
            {debt.carried ? <div><dt>{copy.carried}</dt><dd>{amount(debt.carried)}</dd></div> : null}
            {debt.added ? <div><dt>{copy.added}</dt><dd>{signed(debt.added)}</dd></div> : null}
            {debt.repaid ? <div><dt>{copy.repaid}</dt><dd>{signed(-debt.repaid)}</dd></div> : null}
            {debt.adjusted ? <div><dt>{copy.adjusted}</dt><dd>{signed(debt.adjusted)}</dd></div> : null}
            <div className="is-total"><dt>{copy.outstanding}</dt><dd>{amount(debt.outstanding)}</dd></div>
          </dl>
        </>
      ) : null}
      {onRecord && actions.length ? (
        <ReserveForm actions={actions} state={state} month={month} onRecord={onRecord} copy={copy} amount={amount} />
      ) : null}
    </section>
  );
}

function ReserveForm({ actions, state, month, onRecord, copy, amount }: {
  actions: ReserveEventKind[];
  state: ReserveState;
  month: GoalMonth;
  onRecord: (event: ReserveEvent) => Promise<void>;
  copy: FinanceGoalsCopy['reserve'];
  amount: (pence: number) => string;
}) {
  const [chosen, setChosen] = useState(actions[0]);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  // One key per intended action: a retry after a lost answer reuses it, and any
  // change to the fields starts a new one.
  const key = useRef<string | null>(null);
  const kind = actions.includes(chosen) ? chosen : actions[0];
  const latest = state.allocations[state.allocations.length - 1];
  const limit = kind === 'allocate' && state.status === 'ready' ? state.available
    : kind === 'repay' ? state.debt?.outstanding ?? 0 : null;
  const edit = (change: () => void) => { key.current = null; setProblem(''); change(); };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const minus = kind === 'adjust' && /^\s*[-−]/.test(text);
    const typed = kind === 'reverse' ? latest.amount / 100 : parsePounds(text.replace(/^\s*[-−]/, (sign) => kind === 'adjust' ? '' : sign));
    if (!typed) return setProblem(copy.badAmount);
    if (limit !== null && Math.round(typed * 100) > limit) return setProblem(copy.upTo(amount(limit)));
    const reason = note.trim();
    if ((kind === 'reverse' || kind === 'adjust') && !reason) return setProblem(copy.needNote);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    try {
      await onRecord({
        key: key.current, artistId: state.artistId, month, kind, amount: minus ? -typed : typed,
        ...(kind === 'reverse' ? { reverses: latest.key } : {}),
        ...(reason ? { note: reason } : {}),
      });
      edit(() => { setText(''); setNote(''); });
    } catch {
      setProblem(copy.failed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      <label>
        {copy.action}
        <select value={kind} disabled={busy} onChange={(event) => edit(() => setChosen(event.target.value as ReserveEventKind))}>
          {actions.map((action) => (
            <option key={action} value={action}>
              {copy.actions[action]}{action === 'reverse' ? `: ${amount(latest.amount)}` : ''}
            </option>
          ))}
        </select>
      </label>
      {kind === 'reverse' ? null : (
        <label>
          {copy.amount}
          <input
            // A signed amount needs the full keyboard: iOS decimal pads have no minus.
            inputMode={kind === 'adjust' ? 'text' : 'decimal'}
            autoComplete="off"
            value={text}
            disabled={busy}
            placeholder={limit !== null ? copy.upTo(amount(limit)) : copy.signed}
            onChange={(event) => edit(() => setText(event.target.value))}
          />
        </label>
      )}
      {kind === 'reverse' || kind === 'adjust' ? (
        <label>
          {copy.note}
          <input value={note} disabled={busy} maxLength={200} onChange={(event) => edit(() => setNote(event.target.value))} />
        </label>
      ) : null}
      {problem ? <p role="alert">{problem}</p> : null}
      <button type="submit" disabled={busy}>{copy.submit}</button>
    </form>
  );
}
