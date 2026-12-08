import { useRef, useState } from 'react';
import { formatDateTime } from '../lib/format';
import type { Language } from '../lib/i18n';

// Presentational candidate only. The server must determine eligibility and
// artist/session ownership; a UI flag is not an authorization boundary.
export type ScheduledCheckin = {
  jobId: string;
  sessionId: string;
  artistId: string;
  scheduledAt: string;
  channel: 'email' | 'whatsapp' | 'instagram' | 'unresolved';
  state: 'scheduled' | 'cancelled' | 'queued' | 'sent' | 'unknown';
  canCancel: boolean;
};
export type CheckinCancelOutcome = 'cancelled' | 'already_cancelled' | 'too_late_or_uncertain' | 'not_available';
type Props = {
  message: ScheduledCheckin;
  language: Language;
  onCancel: (message: Pick<ScheduledCheckin, 'jobId' | 'sessionId' | 'artistId'>) => Promise<CheckinCancelOutcome>;
};

export function ScheduledCheckinCard(props: Props) {
  const { message } = props;
  // Changing scope or server observation discards stale local confirmation.
  return <CheckinCard key={JSON.stringify([message.artistId, message.sessionId, message.jobId, message.scheduledAt, message.channel, message.state, message.canCancel])} {...props} />;
}

function CheckinCard({ message, language, onCancel }: Props) {
  const ru = language === 'ru';
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckinCancelOutcome | 'error' | null>(null);
  const inFlight = useRef(false);
  const allowed = message.state === 'scheduled' && message.canCancel === true && result === null;
  const cancelled = result === 'cancelled' || result === 'already_cancelled' || message.state === 'cancelled';
  const uncertain = result === 'too_late_or_uncertain' || result === 'error' || message.state === 'unknown';
  const stateLabel = cancelled ? (ru ? 'Отменено' : 'Cancelled')
    : uncertain ? (ru ? 'Отмена не подтверждена' : 'Cancellation not confirmed')
    : result === 'not_available' ? (ru ? 'Сообщение недоступно' : 'Message unavailable')
    : message.state === 'sent' ? (ru ? 'Отправлено' : 'Sent')
    : message.state === 'queued' ? (ru ? 'В очереди' : 'Queued')
    : (ru ? 'Запланировано' : 'Scheduled');
  const channel = { email: 'Email', whatsapp: 'WhatsApp', instagram: 'Instagram',
    unresolved: ru ? 'Канал ещё не определён' : 'Channel not resolved' }[message.channel];

  async function cancel() {
    if (!allowed || !confirming || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const outcome = await onCancel({ jobId: message.jobId, sessionId: message.sessionId, artistId: message.artistId });
      setResult(['cancelled', 'already_cancelled', 'too_late_or_uncertain', 'not_available'].includes(outcome) ? outcome : 'error');
    } catch {
      setResult('error');
    } finally {
      inFlight.current = false;
      setConfirming(false);
      setBusy(false);
    }
  }

  return (
    <section className="notice" aria-label={ru ? 'Автоматическая проверка самочувствия' : 'Automatic wellbeing check'}>
      <strong>{ru ? 'Проверка самочувствия' : 'Wellbeing check'}</strong>
      <p className="meta">{formatDateTime(message.scheduledAt, language)} · {channel}</p>
      <p role="status">{stateLabel}</p>
      {uncertain ? <p role="alert">{ru ? 'Обнови статус перед повторным действием. Сообщение могло быть передано на отправку.' : 'Refresh the status before another action. Delivery may already have started.'}</p> : null}
      {allowed && !confirming ? <button type="button" onClick={() => setConfirming(true)}>{ru ? 'Отменить сообщение' : 'Cancel message'}</button> : null}
      {allowed && confirming ? (
        <div className="stack">
          <p>{ru ? 'Отменить только это сообщение? Запись и остальные сообщения сохранятся.' : 'Cancel only this message? The appointment and other messages will stay unchanged.'}</p>
          <div className="actions">
            <button type="button" className="danger" disabled={busy} onClick={() => { void cancel(); }}>{ru ? 'Подтвердить отмену сообщения' : 'Confirm message cancellation'}</button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)}>{ru ? 'Оставить сообщение' : 'Keep message'}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
