// How Today's "Needs you now" list is narrowed and what each row asks for.
//
// Presentation only: the triage engines decide which rows exist and in what
// order. This maps the kind of a row to one of four groups an operator thinks
// in, and to the verb of the step that opening the row leads to.

import type { Language } from './i18n';
import type { TodayItem, TodayItemKind } from './today-workspace';

export type TodayGroup = 'clients' | 'bookings' | 'money' | 'system';

export const TODAY_GROUPS: TodayGroup[] = ['clients', 'bookings', 'money', 'system'];

const GROUP_BY_KIND: Record<TodayItemKind, TodayGroup> = {
  reply: 'clients',
  email_send_failed: 'clients',
  email_draft_to_approve: 'clients',
  new_enquiry: 'clients',
  overdue_follow_up: 'clients',
  unmatched_inbound: 'clients',
  client_follow_up_due: 'clients',
  client_cold: 'clients',
  reschedule_requested: 'bookings',
  unconfirmed_appointment: 'bookings',
  visit_outcome: 'bookings',
  next_session_missing: 'bookings',
  payment_to_confirm: 'money',
  deposit_outstanding: 'money',
  calendar_sync: 'system',
  conflict: 'system',
  integration_failure: 'system',
  integration_attention: 'system',
};

export function todayGroupFor(kind: TodayItemKind): TodayGroup {
  // A server that learns a new kind before this build does still gets a row.
  return GROUP_BY_KIND[kind] ?? 'system';
}

const VERBS: Record<Language, Partial<Record<TodayItemKind, string>>> = {
  en: {
    reply: 'Reply',
    email_send_failed: 'Fix email',
    email_draft_to_approve: 'Read draft',
    new_enquiry: 'Review',
    overdue_follow_up: 'Follow up',
    unmatched_inbound: 'Sort',
    reschedule_requested: 'Move',
    unconfirmed_appointment: 'Confirm',
    next_session_missing: 'Book',
    payment_to_confirm: 'Check',
    deposit_outstanding: 'See deposit',
  },
  ru: {
    reply: 'Ответить',
    email_send_failed: 'Исправить',
    email_draft_to_approve: 'Прочитать',
    new_enquiry: 'Разобрать',
    overdue_follow_up: 'Связаться',
    unmatched_inbound: 'Разобрать',
    reschedule_requested: 'Перенести',
    unconfirmed_appointment: 'Подтвердить',
    next_session_missing: 'Записать',
    payment_to_confirm: 'Проверить',
    deposit_outstanding: 'К депозиту',
  },
};

/** What the person will do after opening the row. The row itself only opens. */
export function todayVerb(kind: TodayItemKind, language: Language): string {
  return VERBS[language][kind] ?? (language === 'ru' ? 'Открыть' : 'Open');
}

export function countTodayGroups(items: Pick<TodayItem, 'kind'>[]): Record<TodayGroup, number> {
  const counts: Record<TodayGroup, number> = { clients: 0, bookings: 0, money: 0, system: 0 };
  for (const item of items) counts[todayGroupFor(item.kind)] += 1;
  return counts;
}

const SHORT: Record<Language, Partial<Record<TodayItemKind, string>>> = {
  en: {
    reschedule_requested: 'move', reply: 'reply', email_send_failed: 'email', email_draft_to_approve: 'draft',
    payment_to_confirm: 'payment', unconfirmed_appointment: 'unconfirmed', deposit_outstanding: 'deposit',
    new_enquiry: 'enquiry', overdue_follow_up: 'follow-up', next_session_missing: 'next session', calendar_sync: 'calendar',
  },
  ru: {
    reschedule_requested: 'перенос', reply: 'ответ', email_send_failed: 'письмо', email_draft_to_approve: 'черновик',
    payment_to_confirm: 'платёж', unconfirmed_appointment: 'запись не подтверждена', deposit_outstanding: 'депозит',
    new_enquiry: 'заявка', overdue_follow_up: 'напоминание', next_session_missing: 'следующий сеанс', calendar_sync: 'календарь',
  },
};

/** One or two words for a matter that is folded under another. */
export function todayShort(kind: TodayItemKind, language: Language): string {
  return SHORT[language][kind] ?? (language === 'ru' ? 'ещё дело' : 'other');
}

/**
 * Consecutive rows of one client, as `gatherByClient` leaves them. Matched on
 * the record id alone: a row's subject may be a chat handle, an email address
 * or the text of a follow-up, so two rows of one client need not agree on it.
 */
export function groupByClient<T extends Pick<TodayItem, 'clientId'>>(items: T[]): T[][] {
  return items.reduce<T[][]>((groups, item) => {
    const last = groups[groups.length - 1]?.[0];
    if (last && item.clientId && last.clientId === item.clientId) {
      groups[groups.length - 1]!.push(item);
    } else groups.push([item]);
    return groups;
  }, []);
}

/** These rows are titled with what to do, not with who it is about. */
const TASK_TITLED: TodayItemKind[] = ['overdue_follow_up', 'client_follow_up_due'];

/**
 * Who a block of rows is about: the client record's name, else how a channel
 * names them. Never the text of a task; null when nothing here names a person.
 */
export function clientGroupTitle(rows: Pick<TodayItem, 'kind' | 'subject'>[], recordName: string | null): string | null {
  return recordName ?? rows.find((row) => row.subject && !TASK_TITLED.includes(row.kind))?.subject ?? null;
}

/**
 * Everything about one client in one place, where the first of it already was.
 * Matched on the record id, never the name: two people may share one.
 */
export function gatherByClient<T extends Pick<TodayItem, 'clientId'>>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.flatMap((item) => {
    if (!item.clientId) return [item];
    if (seen.has(item.clientId)) return [];
    seen.add(item.clientId);
    return items.filter((other) => other.clientId === item.clientId);
  });
}

/** Time alone for today, no year for this year: the row has to stay one line. */
export function compactMoment(value: string, now: Date, language: Language): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const locale = language === 'ru' ? 'ru-RU' : 'en-GB';
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(date);
  if (date.toDateString() === now.toDateString()) return time;
  const day = new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  }).format(date);
  return `${day}, ${time}`;
}
