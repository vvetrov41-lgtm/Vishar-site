import { useEffect, useState } from 'react';
import { useLanguage } from '../lib/i18n';
import { formatDateTime } from '../lib/format';
import { useApi } from '../lib/session';
import {
  bookingCardChannelLabel,
  bookingCardChannelName,
  bookingCardReasonLabel,
  formatSessionMoney,
  type BookingCardStatus,
} from '../lib/session-pricing';

/**
 * Shows, for one appointment, whether the booking card goes out, in which one
 * channel and with which amounts, or exactly what is missing. Read-only: the
 * card and its channel are decided by the database from the stored CRM facts.
 */
type CrmApi = ReturnType<typeof useApi>;

type LoadState =
  | { gen: number; kind: 'ready'; status: BookingCardStatus }
  | { gen: number; kind: 'error' };

interface RequestKey {
  api: CrmApi;
  sessionId: string;
  refreshKey: string | number | undefined;
  gen: number;
}

export function BookingCardStatusLine({
  sessionId,
  refreshKey,
}: {
  sessionId: string;
  refreshKey?: string | number;
}) {
  const api = useApi();
  const { language, locale } = useLanguage();
  const [req, setReq] = useState<RequestKey>({ api, sessionId, refreshKey, gen: 0 });
  const [loadState, setLoadState] = useState<LoadState | null>(null);

  // Synchronously advance the request generation whenever any input changes
  // (including A -> B -> A before B settles), so old A and late B can never
  // reappear during render or after an out-of-order resolution.
  let activeGen = req.gen;
  if (req.api !== api || req.sessionId !== sessionId || req.refreshKey !== refreshKey) {
    activeGen = req.gen + 1;
    setReq({ api, sessionId, refreshKey, gen: activeGen });
    setLoadState(null);
  }

  useEffect(() => {
    const expectedGen = activeGen;
    let cancelled = false;
    api.getSessionBookingCardStatus(sessionId)
      .then((value) => {
        if (!cancelled) {
          setLoadState((prev) => (prev && prev.gen > expectedGen ? prev : { gen: expectedGen, kind: 'ready', status: value }));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadState((prev) => (prev && prev.gen > expectedGen ? prev : { gen: expectedGen, kind: 'error' }));
        }
      });
    return () => { cancelled = true; };
  }, [api, sessionId, refreshKey, activeGen]);

  const current = loadState && loadState.gen === activeGen ? loadState : null;

  if (!current) return null;
  const ru = language === 'ru';
  if (current.kind === 'error') {
    return (
      <p className="meta booking-card-status" data-state="error">
        {ru
          ? 'Карточка записи: не удалось проверить статус'
          : 'Booking card: could not check status'}
      </p>
    );
  }

  const status = current.status;
  if (!status.reason) return null;
  if (status.reason === 'appointment_type_without_card' || status.reason === 'appointment_in_past') {
    return null;
  }

  const label = ru ? 'Карточка записи' : 'Booking card';
  if (!status.eligible) {
    return (
      <p className="meta booking-card-status" data-state="blocked">
        {label}: {bookingCardReasonLabel(status.reason, language)}
      </p>
    );
  }

  const money = status.card_kind === 'tattoo_deposit_paid'
    && status.currency
    && status.deposit_paid != null
    && status.remaining_balance != null
    ? (ru
      ? ` · депозит ${formatSessionMoney(status.deposit_paid, status.currency, locale)}, остаток ${formatSessionMoney(status.remaining_balance, status.currency, locale)}`
      : ` · deposit ${formatSessionMoney(status.deposit_paid, status.currency, locale)}, balance ${formatSessionMoney(status.remaining_balance, status.currency, locale)}`)
    : status.card_kind === 'tattoo_manual_confirmed' && status.currency && status.session_price != null
      ? (ru
        ? ` · без депозита, стоимость ${formatSessionMoney(status.session_price, status.currency, locale)}`
        : ` · no deposit recorded, session price ${formatSessionMoney(status.session_price, status.currency, locale)}`)
      : '';

  const channelBlock = status.channels_enabled && status.in_rollout_window
    ? bookingCardChannelLabel(status.channel_outcome, status.channel, language)
    : '';
  if (channelBlock) {
    return (
      <p className="meta booking-card-status" data-state="blocked">
        {label}: {channelBlock}
      </p>
    );
  }

  const channel = status.channel_outcome === 'selected' && status.channel
    ? ` · ${bookingCardChannelName(status.channel)}`
    : '';

  let delivery: string;
  if (!status.channels_enabled) {
    delivery = ru ? 'отправка карточек выключена' : 'card sending is off';
  } else if (!status.in_rollout_window) {
    delivery = ru
      ? `отправка для записей с ${status.rollout_starts_at ? formatDateTime(status.rollout_starts_at, language) : '—'}`
      : `sending starts with appointments from ${status.rollout_starts_at ? formatDateTime(status.rollout_starts_at, language) : '—'}`;
  } else if (status.deliveries.length) {
    delivery = status.deliveries
      .map((item) => `${bookingCardChannelName(item.channel)}: ${deliveryLabel(item.status, ru, item.skip_reason)}`)
      .join(', ');
  } else {
    delivery = ru ? 'будет отправлена' : 'will be sent';
  }

  return (
    <p className="meta booking-card-status" data-state="ready">
      {label}{money}{channel} · {delivery}
    </p>
  );
}

function deliveryLabel(status: string, ru: boolean, reason: string | null): string {
  if (status === 'skipped' && reason === 'prior_manual_confirmation_sent') {
    return ru ? 'подтверждение уже отправлено' : 'confirmation already sent';
  }
  if (status === 'skipped' && reason === 'prior_manual_confirmation_uncertain') {
    return ru ? 'результат прежней отправки требует проверки' : 'previous delivery needs checking';
  }
  const labels: Record<string, [string, string]> = {
    pending: ['pending', 'ожидает'],
    queued: ['queued', 'в очереди'],
    sent: ['sent', 'отправлена'],
    failed: ['failed', 'ошибка'],
    skipped: ['skipped', 'пропущена'],
    superseded: ['replaced', 'заменена'],
  };
  const pair = labels[status];
  return pair ? pair[ru ? 1 : 0] : status;
}
