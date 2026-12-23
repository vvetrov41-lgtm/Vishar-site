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
