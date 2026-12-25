import { useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import { formatDateTime, formatMoney } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { useApi } from '../lib/session';
import type { Appointment } from '../lib/appointment-api';
import type { SessionFinance } from '../lib/types';
import type { PaymentMethod } from '../lib/visit-outcome-api';

const METHODS: PaymentMethod[] = ['studio_direct', 'bank_transfer', 'cash', 'card', 'other'];

export function parseDepositPence(raw: string): number | null {
  const value = raw.trim().replace(',', '.');
  if (!/^(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const pence = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return pence > 0 && pence <= 10000000 ? pence : null;
}

export function groupedReceiptInput(
  entries: { sessionId: string; price: number; raw: string }[], received: string
) {
  if (entries.length < 2 || entries.length > 12 || new Set(entries.map(e => e.sessionId)).size !== entries.length) return null;
  const total = parseDepositPence(received);
  if (total === null) return null;
  const allocations = entries.map(e => ({ sessionId: e.sessionId, pence: parseDepositPence(e.raw), price: e.price }));
  if (allocations.some(e => e.pence === null || !Number.isFinite(e.price) || e.pence! > Math.round(e.price * 100))) return null;
  if (allocations.reduce((sum, e) => sum + e.pence!, 0) !== total) return null;
  return { amount: total / 100, allocations: allocations.map(e => ({ sessionId: e.sessionId, amount: e.pence! / 100 })) };
}

// Only a named server-side validation rejection on the initial request can
// release the edit lock. Once any outcome is uncertain, even a later rejection
// cannot prove the original request did not commit.
export function canEditRejectedGroupedReceipt(cause: unknown, retrying: boolean): boolean {
  if (retrying || !(cause instanceof ApiError) || !cause.cause || typeof cause.cause !== 'object') return false;
  const { code, message } = cause.cause as { code?: unknown; message?: unknown };
  return (code === '23514' && (
    message === 'existing unallocated project deposit needs review' ||
    message === 'appointment already covered, not eligible, or has no agreed price' ||
    message === 'existing session payment or invoice needs review'
  )) || (code === '23503' && message === 'appointment does not exist') ||
    (code === '22023' && (
      message === 'invalid grouped receipt details' ||
      message === 'provide 2 to 12 explicit session allocations' ||
      message === 'distinct positive session allocations must add up to the received total' ||
      message === 'grouped receipts require one artist, client and project' ||
      message === 'project cannot receive this grouped GBP deposit'
    ));
}

const COPY = {
  en: {
    title: 'Record one deposit for multiple sessions',
    help: 'Only for money already received. Enter the transfer total and the agreed deposit for each booked date. CRM records one receipt and prepares one grouped confirmation.',
    select: 'Select session', amount: 'Deposit for this session', total: 'Total actually received, GBP',
    price: 'Session price', due: 'Due at this session', method: 'Payment method',
    allocated: 'Allocated', submit: 'Record one deposit', busy: 'Recording…',
    confirm: 'Confirm money received?', confirmAction: 'Record received deposit',
    confirmed: 'Receipt recorded. Booking confirmation is handled by CRM.',
    mismatch: 'Select 2–12 dates, enter valid individual amounts, and match the received total.',
    failed: 'Could not confirm the receipt. Retry with exactly the same details.',
    rejected: 'CRM rejected this receipt. Review the current session details before correcting and submitting it again.',
    retry: 'Retry the same receipt', review: 'Receipt not yet confirmed. Keep the same details until CRM confirms the result.',
    methods: { studio_direct: 'Received by studio', bank_transfer: 'Bank transfer', cash: 'Cash', card: 'Card', other: 'Other' },
  },
  ru: {
    title: 'Записать один депозит на несколько сеансов',
    help: 'Только для уже полученных денег. Введи общую сумму перевода и согласованную долю депозита на каждую дату. CRM запишет один платёж и подготовит одну общую карточку.',
    select: 'Выбрать сеанс', amount: 'Депозит за сеанс', total: 'Всего получено, GBP',
    price: 'Стоимость сеанса', due: 'Остаток на сеанс', method: 'Способ оплаты',
    allocated: 'Распределено', submit: 'Записать один депозит', busy: 'Записываю…',
    confirm: 'Подтвердить получение денег?', confirmAction: 'Записать полученный депозит',
    confirmed: 'Платёж записан. Подтверждение записи обработает CRM.',
    mismatch: 'Выбери 2–12 дат. Сумма долей должна точно совпадать с полученным платежом.',
    failed: 'Не удалось подтвердить запись платежа. Повтори запрос с теми же данными.',
    rejected: 'CRM отклонила платёж. Проверь актуальные данные сеансов перед исправлением и повторной записью.',
    retry: 'Повторить тот же запрос', review: 'Результат записи ещё не подтверждён. Не меняй данные до подтверждения CRM.',
    methods: { studio_direct: 'Приняла студия', bank_transfer: 'Перевод', cash: 'Наличные', card: 'Карта', other: 'Другое' },
  },
} as const;

export function GroupedDepositReceiptPanel({ appointments, sessionFinance, onChanged }: {
  appointments: Appointment[];
  sessionFinance: SessionFinance[];
  onChanged: () => void;
}) {
  const api = useApi();
  const { language } = useLanguage();
  const c = COPY[language];
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [received, setReceived] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('studio_direct');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Keep the exact first submitted operation across an ambiguous response.
  // A retry never regenerates the key or sends changed terms.
  const pending = useRef<Parameters<typeof api.recordGroupedSessionDepositReceipt>[0] | null>(null);
  const submitting = useRef(false);

  const candidates = appointments.flatMap(a => {
    const f = sessionFinance.find(f => f.session_id === a.id);
    const price = f?.price;
    if (a.appointment_type !== 'tattoo_session' || a.status !== 'confirmed'
      || a.payment_status !== 'unpaid' || a.currency !== 'GBP' || Date.parse(a.start_at) <= Date.now()
      || !f || f.currency !== 'GBP' || f.payment_status !== 'unpaid'
      || price == null || !Number.isFinite(price) || price <= 0) return [];
    return [{ id: a.id, startAt: a.start_at, price }];
  }).sort((a,b) => a.startAt.localeCompare(b.startAt));
  const selected = candidates.filter(a => Object.hasOwn(amounts, a.id));
  const entries = selected.map(a => ({ sessionId: a.id, price: a.price, raw: amounts[a.id] }));
  const input = groupedReceiptInput(entries, received);
  const allocated = entries.reduce((sum,e) => sum + (parseDepositPence(e.raw) ?? 0), 0) / 100;
  const locked = busy || pending.current !== null;
  const money = (n: number) => formatMoney(n, 'GBP', language);

  async function submit() {
    if (submitting.current || (!pending.current && !input)) return;
    const retrying = pending.current !== null;
    submitting.current = true;
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      if (!pending.current && input) {
        const breakdown = selected.map(a => formatDateTime(a.startAt, language) + ': ' + money((parseDepositPence(amounts[a.id]) ?? 0)/100)).join('; ');
        const ok = await confirmDialog({
          title: c.confirm,
          message: money(input.amount) + '. ' + breakdown,
          confirmLabel: c.confirmAction,
          cancelLabel: cancelLabelFor(language),
        });
        if (!ok) return;
        pending.current = { ...input, method, requestId: crypto.randomUUID() };
      }
      if (!pending.current) return;
      const result = await api.recordGroupedSessionDepositReceipt(pending.current);
      if (!result.confirmed || !result.payment_transaction_id || !result.deposit_group_id) throw new Error(c.failed);
      pending.current = null;
      setAmounts({});
      setReceived('');
      setNotice(c.confirmed);
      onChanged();
    } catch (cause) {
      if (pending.current && canEditRejectedGroupedReceipt(cause, retrying)) {
        pending.current = null;
        setError(c.rejected);
      } else {
        setError(cause instanceof Error ? cause.message : c.failed);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (candidates.length < 2 && !pending.current && !notice) return null;

  return (
    <details className="booking-disclosure" style={{ marginTop: 18 }}>
      <summary>{c.title}</summary>
      <p className="notice">{c.help}</p>
      <div className="list">
        {candidates.map(a => {
          const checked = Object.hasOwn(amounts,a.id);
          const pence = parseDepositPence(amounts[a.id] ?? '');
          const due = pence !== null && pence <= Math.round(a.price * 100)
            ? (Math.round(a.price * 100)-pence)/100 : null;
          return (
            <div className="row" key={a.id}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input type="checkbox" checked={checked} disabled={locked || (!checked && selected.length >= 12)}
                  onChange={e => setAmounts(current => {
                    const next = { ...current };
                    if (e.target.checked) next[a.id] = ''; else delete next[a.id];
                    return next;
                  })} />
                {formatDateTime(a.startAt, language)}
              </label>
              <p className="meta">{c.price}: {money(a.price)}</p>
              {checked ? <>
                <label htmlFor={'group-deposit-' + a.id}>{c.amount}</label>
                <input id={'group-deposit-' + a.id} inputMode="decimal" value={amounts[a.id]}
                  disabled={locked} onChange={e => setAmounts(current => ({ ...current, [a.id]: e.target.value }))} />
                {due !== null ? <p className="meta">{c.due}: {money(due)}</p> : null}
              </> : null}
            </div>
          );
        })}
      </div>
      <label htmlFor="group-received-total">{c.total}</label>
      <input id="group-received-total" inputMode="decimal" value={received} disabled={locked}
        onChange={e => setReceived(e.target.value)} />
      <p className="meta">{c.allocated}: {money(allocated)}</p>
      <label htmlFor="group-receipt-method">{c.method}</label>
      <select id="group-receipt-method" value={method} disabled={locked}
        onChange={e => setMethod(e.target.value as PaymentMethod)}>
        {METHODS.map(m => <option key={m} value={m}>{c.methods[m]}</option>)}
      </select>
      {pending.current ? <p className="notice warn">{c.review}</p> :
        selected.length > 0 && !input ? <p className="notice">{c.mismatch}</p> : null}
      <div className="actions">
        <button type="button" className="primary" disabled={busy || (!pending.current && !input)}
          onClick={() => { void submit(); }}>
          {busy ? c.busy : pending.current ? c.retry : c.submit}
        </button>
      </div>
      {error ? <p role="alert" className="notice warn">{error}</p> : null}
      {notice ? <p role="status" className="notice ok">{notice}</p> : null}
    </details>
  );
}
