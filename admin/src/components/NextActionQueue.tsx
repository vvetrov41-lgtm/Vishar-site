// Dormant read-only Next Action queue. Nothing imports this screen: mounting it
// is a separate decision, and it stays off unless a build sets the flag.
import { useEffect, useState } from 'react';
import { readQueue, type Queue, type QueueBlock, type QueueRow, type ReadQueuePage, type UnitRef } from '../lib/next-action-queue';

export function nextActionQueueEnabled(): boolean {
  return import.meta.env.VITE_CRM_NEXT_ACTION_QUEUE_ENABLED === 'true';
}

const RULES: Record<string, [string, string]> = {
  reschedule_requested: ['Offer a new time', 'Предложить новое время'],
  reply_required: ['Reply', 'Ответить'],
  message_unclear: ['Check the message', 'Проверить сообщение'],
  personal_new_signal: ['Possible new request', 'Возможно, новый запрос'],
  email_failed: ['Resend the email', 'Отправить письмо снова'],
  email_draft: ['Approve the draft', 'Одобрить черновик'],
  visit_outcome: ['Record the visit outcome', 'Отметить итог визита'],
  payment_unconfirmed: ['Check the payment', 'Проверить оплату'],
  booking_accepted: ['Confirm the booking', 'Подтвердить запись'],
  date_unconfirmed: ['Send the date', 'Отправить дату'],
  deposit_due_soon: ['Check the deposit', 'Проверить депозит'],
  deposit_reversed: ['Deposit reversed: check the project', 'Депозит отменён: проверить проект'],
  deposit_paid_unbooked: ['Book the session', 'Назначить сеанс'],
  deposit_not_requested: ['Request or waive the deposit', 'Запросить депозит или отменить'],
  deposit_waived_unbooked: ['Book the session', 'Назначить сеанс'],
  first_reply: ['Reply to the enquiry', 'Ответить на заявку'],
  agreement_unproven: ['Confirm what is agreed', 'Уточнить, о чём договорились'],
  facts_conflict: ['Records disagree: check', 'Записи расходятся: проверить'],
  source_stale: ['Check the source, it may be out of date', 'Проверить источник: данные могли устареть'],
  answer_unproven: ['Confirm it was answered', 'Подтвердить, что ответ дан'],
  next_session_missing: ['Book the next session', 'Назначить следующий сеанс'],
  rebooking_unclear: ['Decide on rebooking', 'Решить про перенос записи'],
  follow_up_due: ['Do the follow-up', 'Сделать follow-up'],
  studio_owes: ['Do what was promised', 'Сделать обещанное'],
  wait_elapsed: ['Follow up, wait or close', 'Напомнить, ждать или закрыть'],
  follow_up_planned: ['Follow-up planned', 'Follow-up запланирован'],
  deposit_requested: ['Waiting for the deposit', 'Ждём депозит'],
  awaiting_intake: ['Waiting for the form', 'Ждём анкету'],
  awaiting_client: ['Waiting for the client', 'Ждём клиента'],
  next_step_unknown: ['Who is next?', 'Чей следующий шаг?'],
  visit_booked: ['Visit booked', 'Визит назначен'],
  on_hold: ['Paused', 'На паузе'],
  snoozed: ['Snoozed', 'Отложено'],
  waiting: ['Waiting until a date', 'Ждём до даты'],
  unplaced_urgent: ['Urgent record with no unit: check', 'Срочная запись без привязки: проверить'],
  record_unplaced: ['Records with no unit: check', 'Записи без привязки: проверить'],
  fact_bound: ['Too much history to read: check by hand', 'Слишком длинная история: проверить вручную'],
  nothing_open: ['Nothing open', 'Открытых дел нет'],
};

const BLOCK_ORDER = ['act', 'to_confirm', 'review', 'waiting'] as const;

const COPY = {
  en: { loading: 'Loading…', failed: 'The queue could not be read. This does not mean there is nothing to do.',
    partial: 'The list is incomplete. There may be more to do.', empty: 'Nothing open.', unknown: 'Check the record',
    unnamed: 'Unnamed client', act: 'To do', to_confirm: 'To confirm', review: 'To check', waiting: 'Waiting', also: 'Also' },
  ru: { loading: 'Загрузка…', failed: 'Очередь не прочиталась. Это не значит, что дел нет.',
    partial: 'Список неполный: дел может быть больше.', empty: 'Открытых дел нет.', unknown: 'Проверить запись',
    unnamed: 'Клиент без имени', act: 'Сделать', to_confirm: 'Подтвердить', review: 'Проверить', waiting: 'Ожидание', also: 'Ещё' },
} as const;

type State = { artistId: string; queue: Queue | null; failed: boolean };

export function NextActionQueue({ artistId, read, labelFor, language }: {
  artistId: string;
  read: ReadQueuePage;
  labelFor: (unit: UnitRef) => string | null;
  language: 'en' | 'ru';
}) {
  const [state, setState] = useState<State>({ artistId, queue: null, failed: false });
  useEffect(() => {
    let current = true;
    setState({ artistId, queue: null, failed: false });
    readQueue(read, artistId).then(
      (queue) => { if (current) setState({ artistId, queue, failed: false }); },
      () => { if (current) setState({ artistId, queue: null, failed: true }); },
    );
    return () => { current = false; };
  }, [artistId, read]);

  const copy = COPY[language];
  // Another artist's rows are never shown while the new ones load.
  const { queue, failed } = state.artistId === artistId ? state : { queue: null, failed: false };
  if (failed) return <p role="alert">{copy.failed}</p>;
  if (!queue) return <p role="status">{copy.loading}</p>;

  // Own keys only: a code such as "constructor" is unknown, not a label.
  const known = (code: string) => Object.prototype.hasOwnProperty.call(RULES, code);
  const rule = (code: string) => (known(code) ? RULES[code]![language === 'ru' ? 1 : 0] : copy.unknown);
  // An unknown rule, primary or also, is work to check whatever block it arrived in.
  const blockOf = (row: QueueRow): QueueBlock =>
    known(row.rule) && (row.block === 'clear' || row.also.every(known)) ? row.block : 'review';
  const open = queue.rows.filter((row) => blockOf(row) !== 'clear');
  return (
    <section>
      {!queue.complete && <p role="alert">{copy.partial}</p>}
      {queue.complete && open.length === 0 && <p>{copy.empty}</p>}
      {BLOCK_ORDER.map((block) => {
        const rows = open.filter((row) => blockOf(row) === block);
        return rows.length === 0 ? null : (
          <div key={block}>
            <h2>{copy[block]}</h2>
            <ul>
              {rows.map((row) => (
                <li key={`${row.unit.kind}:${row.unit.id}`}>
                  <strong>{labelFor(row.unit) ?? copy.unnamed}</strong>
                  {' · '}{row.rule === 'nothing_open' ? copy.unknown : rule(row.rule)}
                  {row.also.length > 0 && <small> {copy.also}: {row.also.map(rule).join(', ')}</small>}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}
