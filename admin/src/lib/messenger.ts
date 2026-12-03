// Shared, pure presentation rules for the Messages screens.
//
// Nothing here reads the network. Each helper turns a stored fact into what
// the operator sees, and each one refuses to claim more than the provider
// reported: "sent" is never shown as "delivered", and "read" appears only when
// the provider itself reported it.

import type { Language } from './i18n';
import type { CommunicationStatus, ConversationMessage } from './communications-api';
import type { EmailMessage } from './types';

/** Up to two initials for an avatar. Handles and addresses keep their first letters. */
export function avatarInitials(label: string): string {
  const cleaned = label.replace(/^[@+]/, '').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return `${[...parts[0]][0]}${[...parts[1]][0]}`.toUpperCase();
  return [...cleaned].slice(0, 2).join('').toUpperCase();
}

/** A stable hue per label, so one client keeps one avatar colour. */
export function avatarHue(label: string): number {
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.codePointAt(0)!) % 360;
  return hash;
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

const LOCALE: Record<Language, string> = { en: 'en-GB', ru: 'ru-RU' };

/**
 * List time: clock time today, "Yesterday", a weekday within a week, then a
 * short date. The exact moment stays available in the title attribute.
 */
export function shortActivityTime(value: string | null, language: Language, now = new Date()): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const locale = LOCALE[language];
  if (sameDay(date, now)) {
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return language === 'ru' ? 'Вчера' : 'Yesterday';
  const ageDays = (now.getTime() - date.getTime()) / 86_400_000;
  if (ageDays >= 0 && ageDays < 6) {
    const weekday = date.toLocaleDateString(locale, { weekday: 'short' });
    return weekday.charAt(0).toUpperCase() + weekday.slice(1);
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  }
  return date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export function clockTime(value: string | null, language: Language): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(LOCALE[language], { hour: '2-digit', minute: '2-digit' });
}

/** Key and label for a date separator inside a conversation. */
export function dayKey(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'unknown'
    : `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function dayLabel(value: string, language: Language, now = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  if (sameDay(date, now)) return language === 'ru' ? 'Сегодня' : 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return language === 'ru' ? 'Вчера' : 'Yesterday';
  return date.toLocaleDateString(LOCALE[language], {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

// ---------------------------------------------------------------------------
// Delivery state: messaging channels
// ---------------------------------------------------------------------------

export type DeliveryTone = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

/**
 * WhatsApp and Instagram report sent, delivered and read through the
 * provider webhook. Only an outbound message has a delivery state at all.
 */
export function messageDelivery(
  message: Pick<ConversationMessage, 'direction' | 'status'>,
): DeliveryTone | null {
  if (message.direction !== 'outbound') return null;
  return statusTone(message.status);
}

export function statusTone(status: CommunicationStatus | null | undefined): DeliveryTone | null {
  switch (status) {
    case 'queued': return 'pending';
    case 'sent': return 'sent';
    case 'delivered': return 'delivered';
    case 'read': return 'read';
    case 'failed': return 'failed';
    default: return null;
  }
}

export const DELIVERY_LABEL: Record<Language, Record<DeliveryTone, string>> = {
  en: { pending: 'Queued', sent: 'Sent', delivered: 'Delivered', read: 'Read', failed: 'Not delivered' },
  ru: { pending: 'В очереди', sent: 'Отправлено', delivered: 'Доставлено', read: 'Прочитано', failed: 'Не доставлено' },
};

// ---------------------------------------------------------------------------
// Delivery state: email
// ---------------------------------------------------------------------------

export type EmailDisplayState =
  | 'draft'
  | 'awaiting_approval'
  | 'queued'
  | 'accepted'
  | 'delivered'
  | 'delayed'
  | 'failed'
  | 'bounced'
  | 'complained'
  | 'suppressed'
  | 'cancelled';

/**
 * One label per stored email, from the strongest evidence available.
 *
 * Provider delivery events (the signed Resend webhook) outrank the outbox
 * status, because they describe what happened after the hand-off. A plain
 * "sent" without an event means only that the provider accepted the message;
 * it is labelled as such and never as delivered.
 */
export function emailDisplayState(
  message: Pick<EmailMessage, 'status' | 'provider_delivery_status' | 'created_by_kind'> & { provider?: string | null },
): EmailDisplayState {
  switch (message.provider_delivery_status) {
    case 'delivered': return 'delivered';
    case 'delayed': return 'delayed';
    case 'bounced': return 'bounced';
    case 'complained': return 'complained';
    case 'failed': return 'failed';
    case 'suppressed': return 'suppressed';
    case 'sent': return 'accepted';
    default: break;
  }
  switch (message.status) {
    case 'draft': return message.created_by_kind === 'human' ? 'awaiting_approval' : 'draft';
    case 'approved':
    case 'queued': return 'queued';
    case 'sent': return 'accepted';
    case 'failed': return 'failed';
    default: return 'cancelled';
  }
}

export const EMAIL_STATE_LABEL: Record<Language, Record<EmailDisplayState, string>> = {
  en: {
    draft: 'Draft',
    awaiting_approval: 'Awaiting approval',
    queued: 'Queued',
    accepted: 'Accepted by provider',
    delivered: 'Delivered',
    delayed: 'Delivery delayed',
    failed: 'Delivery failed',
    bounced: 'Rejected by server',
    complained: 'Spam complaint',
    suppressed: 'Delivery blocked',
    cancelled: 'Cancelled',
  },
  ru: {
    draft: 'Черновик',
    awaiting_approval: 'Ожидает подтверждения',
    queued: 'В очереди',
    accepted: 'Принято провайдером',
    delivered: 'Доставлено',
    delayed: 'Доставка задержана',
    failed: 'Ошибка доставки',
    bounced: 'Отклонено сервером',
    complained: 'Жалоба на спам',
    suppressed: 'Доставка заблокирована',
    cancelled: 'Отменено',
  },
};

/** "Accepted by Resend" when the provider is known, the generic label otherwise. */
export function emailStateLabel(
  state: EmailDisplayState,
  language: Language,
  provider?: string | null,
): string {
  if (state === 'accepted' && provider === 'resend') {
    return language === 'ru' ? 'Принято Resend' : 'Accepted by Resend';
  }
  if (state === 'accepted' && provider === 'google_gmail') {
    return language === 'ru' ? 'Отправлено через Gmail' : 'Sent via Gmail';
  }
  return EMAIL_STATE_LABEL[language][state];
}

export function emailStateTone(state: EmailDisplayState): 'danger' | 'warn' | 'ok' | 'muted' {
  if (state === 'failed' || state === 'bounced' || state === 'complained' || state === 'suppressed') return 'danger';
  if (state === 'awaiting_approval' || state === 'delayed' || state === 'draft') return 'warn';
  if (state === 'delivered') return 'ok';
  return 'muted';
}

/** A delivery problem the operator must see in the list, not only inside the thread. */
export function isEmailDeliveryProblem(state: EmailDisplayState): boolean {
  return emailStateTone(state) === 'danger' || state === 'delayed';
}

// ---------------------------------------------------------------------------
// Message kinds
// ---------------------------------------------------------------------------

/** Provider events that are not a message of their own and render as a small note. */
export const EVENT_TYPES = new Set(['reaction', 'edit', 'revoke']);

const ATTACHMENT_LABEL: Record<Language, Record<string, string>> = {
  en: {
    image: 'Photo', video: 'Video', audio: 'Voice message', document: 'Document', sticker: 'Sticker',
    ig_reel: 'Reel', ig_post: 'Post', ig_story: 'Story', story_mention: 'Story mention', share: 'Shared post',
    contacts: 'Contact', template: 'Template', button: 'Button reply', interactive: 'Reply option',
    ephemeral: 'Disappearing media', unsupported: 'Unsupported message', unsupported_type: 'Unsupported message',
  },
  ru: {
    image: 'Фото', video: 'Видео', audio: 'Голосовое сообщение', document: 'Документ', sticker: 'Стикер',
    ig_reel: 'Reels', ig_post: 'Публикация', ig_story: 'История', story_mention: 'Упоминание в истории', share: 'Репост',
    contacts: 'Контакт', template: 'Шаблон', button: 'Ответ кнопкой', interactive: 'Выбор варианта',
    ephemeral: 'Исчезающее медиа', unsupported: 'Неподдерживаемое сообщение', unsupported_type: 'Неподдерживаемое сообщение',
  },
};

export function attachmentLabel(type: string, language: Language): string {
  return ATTACHMENT_LABEL[language][type] ?? (language === 'ru' ? 'Вложение' : 'Attachment');
}

/** Attachment chips for a message: one per stored type, or the message type itself. */
export function attachmentChips(
  message: Pick<ConversationMessage, 'message_type' | 'attachments'>,
  language: Language,
): string[] {
  const types = (message.attachments ?? []).map((entry) => entry?.type).filter(Boolean) as string[];
  if (types.length > 0) {
    const counts = new Map<string, number>();
    for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
    return [...counts].map(([type, count]) => `${attachmentLabel(type, language)}${count > 1 ? ` ×${count}` : ''}`);
  }
  if (message.message_type && message.message_type !== 'text') return [attachmentLabel(message.message_type, language)];
  return [];
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/** Lower-case, accent-free, digits kept: what a search compares. */
export function searchFold(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ё/g, 'е');
}

/** Digits only, so "+44 7700 900123" finds "07700900123". */
export function phoneDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

export function matchesSearch(term: string, haystack: (string | null | undefined)[]): boolean {
  const folded = searchFold(term).trim();
  if (!folded) return true;
  const digits = phoneDigits(term);
  return haystack.some((value) => {
    if (!value) return false;
    if (searchFold(value).includes(folded)) return true;
    if (digits.length >= 4) {
      const candidate = phoneDigits(value);
      if (candidate.length >= 4) {
        // A UK local number and its +44 form share their last ten digits.
        const tail = (d: string) => d.slice(-10);
        return candidate.includes(digits) || tail(candidate).includes(tail(digits));
      }
    }
    return false;
  });
}
