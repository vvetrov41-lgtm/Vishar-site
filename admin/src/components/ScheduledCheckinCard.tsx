import { useEffect, useRef, useState } from 'react';
import { formatDateTime } from '../lib/format';
import type { Language } from '../lib/i18n';

// Presentational candidate only. The server must determine eligibility and
// artist/session ownership; a UI flag is not an authorization boundary.
export type ScheduledCheckin = {
  jobId: string;
  sessionId: string;
  artistId: string;
  /** Opaque server-issued revision of eligibility and occurrence state. */
  revision: string;
  scheduledAt: string;
  channel: 'email' | 'whatsapp' | 'instagram' | 'unresolved';
  state: 'scheduled' | 'cancelled' | 'queued' | 'sent' | 'unknown';
  canCancel: boolean;
  /** Authoritative recovery observation plus the caller's durable local attempt journal.
   * Missing or unavailable recovery evidence must never be treated as clear. */
  recovery?: CheckinRecovery;
};
export type CheckinCancelOutcome = 'cancelled' | 'already_cancelled' | 'too_late_or_uncertain' | 'not_available';
type Occurrence = Pick<ScheduledCheckin, 'jobId' | 'sessionId' | 'artistId'>;
type Attempt = Occurrence & { operationId: string; revision: string };
export type CheckinRecovery = { state: 'clear' } | { state: 'unavailable' } | { state: 'pending'; attempt: Attempt };
type ReconcileRequest = Attempt & { refreshId: string; currentRevision: string };
export type CheckinReconciliation = ReconcileRequest & {
  outcome: 'safe_to_confirm_again' | 'cancelled' | 'still_uncertain';
};
type Props = {
  message: ScheduledCheckin;
  language: Language;
  onCancel: (attempt: Attempt) => Promise<CheckinCancelOutcome>;
  // Must be an uncached server reconciliation of the named attempt; never
  // manufacture this attestation from an ordinary scheduled-status read.
  onReconcile?: (request: ReconcileRequest) => Promise<CheckinReconciliation>;
};

export function ScheduledCheckinCard(props: Props) {
  const { message } = props;
  // Ordinary refreshes must not erase uncertain-attempt state.
  return <CheckinCard key={JSON.stringify([message.artistId, message.sessionId, message.jobId])} {...props} />;
}

function CheckinCard({ message, language, onCancel, onReconcile }: Props) {
  const ru = language === 'ru';
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const receiptObservation = JSON.stringify([message.revision, message.scheduledAt, message.channel, message.state]);
  const recovery = message.recovery;
  const restored = recovery?.state === 'pending' ? recovery.attempt : null;
  const restoredAttempt = restored && restored.jobId === message.jobId && restored.sessionId === message.sessionId
    && restored.artistId === message.artistId && restored.operationId && restored.revision ? restored : null;
  const observation = JSON.stringify([receiptObservation, message.canCancel, recovery?.state, restoredAttempt?.operationId, restoredAttempt?.revision]);
  const confirming = confirmation === observation;
  const [attempt, setAttempt] = useState<Attempt | null>(restoredAttempt);
  // Retain a recovered attempt even if a subsequent ordinary observation
  // omits it. Only a matching reconciliation receipt can release the gate.
  useEffect(() => {
    if (restoredAttempt && !attempt) setAttempt(restoredAttempt);
  }, [restoredAttempt, attempt]);
  const activeAttempt = attempt ?? restoredAttempt;
  const conflictingAttempt = Boolean(attempt && restoredAttempt && (attempt.operationId !== restoredAttempt.operationId
    || attempt.revision !== restoredAttempt.revision));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CheckinCancelOutcome | 'error' | null>(null);
  const [reconciled, setReconciled] = useState<{ observation: string; operationId: string; revision: string; outcome: CheckinReconciliation['outcome'] } | null>(null);
  const inFlight = useRef(false);
  const validReceipt = !conflictingAttempt && activeAttempt && reconciled?.observation === receiptObservation
    && reconciled.operationId === activeAttempt.operationId && reconciled.revision === activeAttempt.revision ? reconciled.outcome : null;
  const cancelled = result === 'cancelled' || result === 'already_cancelled' || message.state === 'cancelled' || validReceipt === 'cancelled';
  const uncertain = !cancelled && (message.state === 'unknown' || recovery?.state !== 'clear' || conflictingAttempt
    || (Boolean(activeAttempt) && validReceipt !== 'safe_to_confirm_again') || result === 'too_late_or_uncertain' && validReceipt !== 'safe_to_confirm_again'
    || result === 'error' && validReceipt !== 'safe_to_confirm_again');
  const allowed = Boolean(message.revision) && message.state === 'scheduled' && message.canCancel === true && !cancelled && !uncertain
    && recovery?.state === 'clear' && (result === null && !activeAttempt || validReceipt === 'safe_to_confirm_again');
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
      const current = { jobId: message.jobId, sessionId: message.sessionId, artistId: message.artistId, revision: message.revision, operationId: crypto.randomUUID() };
      setReconciled(null);
      setAttempt(current);
      const outcome = await onCancel(current);
      setResult(['cancelled', 'already_cancelled', 'too_late_or_uncertain', 'not_available'].includes(outcome) ? outcome : 'error');
    } catch {
      setResult('error');
    } finally {
      inFlight.current = false;
      setConfirmation(null);
      setBusy(false);
    }
  }

  async function reconcile() {
    if (!onReconcile || !activeAttempt || conflictingAttempt || !uncertain || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setConfirmation(null);
    try {
      const request = { ...activeAttempt, currentRevision: message.revision, refreshId: crypto.randomUUID() };
      const response = await onReconcile(request);
      if (response.jobId !== request.jobId || response.artistId !== request.artistId
        || response.sessionId !== request.sessionId || response.operationId !== request.operationId
        || response.refreshId !== request.refreshId || response.revision !== request.revision
        || response.currentRevision !== request.currentRevision) return;
      // Keep the uncertain attempt until a receipt for the currently displayed
      // observation authorizes a new explicit confirmation. A late response for
      // an earlier revision cannot arm a newer one, even under identical IDs.
      if (response.outcome === 'cancelled' || response.outcome === 'safe_to_confirm_again') {
        setReconciled({ observation: receiptObservation, operationId: request.operationId, revision: request.revision, outcome: response.outcome });
      }
    } catch {
      // Failed or unmatched reconciliation cannot authorize a second attempt.
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="notice" aria-label={ru ? 'Автоматическая проверка самочувствия' : 'Automatic wellbeing check'}>
      <strong>{ru ? 'Проверка самочувствия' : 'Wellbeing check'}</strong>
      <p className="meta">{formatDateTime(message.scheduledAt, language)} · {channel}</p>
      <p role="status">{stateLabel}</p>
      {uncertain ? <p role="alert">{ru ? 'Обнови статус перед повторным действием. Сообщение могло быть передано на отправку.' : 'Refresh the status before another action. Delivery may already have started.'}</p> : null}
      {uncertain && !cancelled && activeAttempt && !conflictingAttempt && onReconcile ? <button type="button" disabled={busy} onClick={() => { void reconcile(); }}>{ru ? 'Проверить статус сообщения' : 'Refresh message status'}</button> : null}
      {allowed && !confirming ? <button type="button" disabled={busy} onClick={() => setConfirmation(observation)}>{ru ? 'Отменить сообщение' : 'Cancel message'}</button> : null}
      {allowed && confirming ? (
        <div className="stack">
          <p>{ru ? 'Отменить только это сообщение? Запись и остальные сообщения сохранятся.' : 'Cancel only this message? The appointment and other messages will stay unchanged.'}</p>
          <div className="actions">
            <button type="button" className="danger" disabled={busy} onClick={() => { void cancel(); }}>{ru ? 'Подтвердить отмену сообщения' : 'Confirm message cancellation'}</button>
            <button type="button" disabled={busy} onClick={() => setConfirmation(null)}>{ru ? 'Оставить сообщение' : 'Keep message'}</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
