// Cancelling and marking a no-show: the server lets neither back to an active
// state, so every screen that offers one asks the same question first.

import { confirmDialog } from './confirm-dialog';
import type { Language } from './i18n';

const COPY = {
  en: {
    cancelled: { title: 'Cancel this booking?', confirm: 'Cancel booking' },
    no_show: { title: 'Mark as no-show?', confirm: 'Mark no-show' },
    keep: 'Keep booking',
    final: 'This booking cannot be restored afterwards, only booked again.',
  },
  ru: {
    cancelled: { title: 'Отменить запись?', confirm: 'Отменить запись' },
    no_show: { title: 'Отметить, что клиент не пришёл?', confirm: 'Не пришёл' },
    keep: 'Оставить запись',
    final: 'Вернуть эту запись потом нельзя, только создать новую.',
  },
} as const;

export function confirmCloseBooking(status: 'cancelled' | 'no_show', which: string, startAt: string, language: Language): Promise<boolean> {
  const copy = COPY[language];
  const final = Date.parse(startAt) > Date.now() ? ` ${copy.final}` : '';
  return confirmDialog({
    title: copy[status].title,
    message: `${which}.${final}`,
    confirmLabel: copy[status].confirm,
    cancelLabel: copy.keep,
    tone: 'danger',
  });
}
