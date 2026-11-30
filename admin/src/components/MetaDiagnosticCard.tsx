// Dormant owner UI. Mount only behind the explicit build gate and visible
// artist scope. Credentials live in component memory, never URL/storage/logs.
import { useEffect, useRef, useState } from 'react';
import { Section } from './StateViews';
import { useLanguage } from '../lib/i18n';
import { useApi } from '../lib/session';
import type { MetaDiagnosticRun, MetaDiagnosticStatus } from '../lib/meta-diagnostic-api';

const CODE = /^TEST[0-9]{1,20}$/;

export function MetaDiagnosticCard({ artistId }: { artistId: string }) {
  const api = useApi();
  const { language } = useLanguage();
  const ru = language === 'ru';
  const [code, setCode] = useState('');
  const [run, setRun] = useState<MetaDiagnosticRun | null>(null);
  const [status, setStatus] = useState<MetaDiagnosticStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [expired, setExpired] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!run) return;
    const remaining = Date.parse(run.expiresAt) - Date.now();
    const expire = () => { setExpired(true); setRun(previous => previous ? {...previous, token:''} : null); };
    if (remaining <= 0) { expire(); return; }
    const timer = window.setTimeout(expire, remaining);
    return () => window.clearTimeout(timer);
  }, [run?.expiresAt]);

  async function issue() {
    if (busy || !CODE.test(code) || (run && !expired && !status?.cancelled)) return;
    setBusy(true); setError(false);
    try {
      const next = await api.issueMetaDiagnostic(artistId, code);
      if (!mounted.current) return;
      setRun(next); setStatus(null); setCode(''); setExpired(false);
    } catch { if (mounted.current) setError(true); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function refresh() {
    if (busy || !run) return;
    setBusy(true); setError(false);
    try {
      const next = await api.getMetaDiagnostic(run.eventId);
      if (!mounted.current) return;
      setStatus(next);
      if (next.claimed || next.cancelled || next.expired) setRun(previous => previous ? {...previous, token:''} : null);
      if (next.expired) setExpired(true);
    } catch { if (mounted.current) setError(true); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function cancel() {
    if (busy || !run) return;
    setBusy(true); setError(false);
    try {
      await api.cancelMetaDiagnostic(run.eventId);
      if (!mounted.current) return;
      setRun(previous => previous ? {...previous, token:''} : null);
      // Cancellation does not imply that an in-flight provider request stopped.
      const next = await api.getMetaDiagnostic(run.eventId);
      if (mounted.current) setStatus(next);
    } catch { if (mounted.current) setError(true); }
    finally { if (mounted.current) setBusy(false); }
  }

  const active = !!run && !expired && !status?.cancelled;
  const deliveryLabels = {
    not_queued: ru ? 'Не поставлено в очередь' : 'Not queued',
    pending: ru ? 'Ожидает отправки' : 'Pending',
    leased: ru ? 'Отправляется' : 'Sending',
    succeeded: ru ? 'Meta подтвердила получение' : 'Meta acknowledged receipt',
    failed: ru ? 'Ошибка доставки' : 'Delivery failed',
    expired: ru ? 'Срок истёк' : 'Expired',
  };

  return (
    <Section title={ru ? 'Диагностика Meta Ads' : 'Meta Ads diagnostics'}>
      <div className="card stack" data-testid="meta-diagnostic-card">
        <p className="muted">{ru
          ? 'Изолированная проверка формы записи. Только синтетические данные. Подтверждение Meta не доказывает дедупликацию.'
          : 'Isolated booking form check. Synthetic data only. A Meta acknowledgement does not prove deduplication.'}</p>
        <label htmlFor="meta-diagnostic-code">{ru ? 'Код из Meta Test Events' : 'Meta Test Events code'}</label>
        <input id="meta-diagnostic-code" type="text" autoComplete="off" spellCheck={false} maxLength={24}
          value={code} onChange={event => setCode(event.target.value.trim())} disabled={busy || active}
          placeholder={ru ? "Например, TEST12345" : "For example, TEST12345"} />
        <div className="actions">
          <button type="button" disabled={busy || active || !CODE.test(code)} onClick={() => void issue()}>
            {ru ? 'Создать тестовый запуск' : 'Create diagnostic run'}
          </button>
        </div>
        {error ? <p className="notice warn" role="alert">{ru
          ? 'Диагностика недоступна или операция не подтверждена. Не повторяйте запуск вслепую.'
          : 'Diagnostics unavailable or operation not confirmed. Do not blindly repeat issuance.'}</p> : null}
        {run ? <>
          <p className="muted">{ru ? 'Пиксель: ' : 'Pixel: '}{run.datasetId}</p>
          <p className="muted" style={{overflowWrap:'anywhere'}}>{ru ? 'ID события: ' : 'Event ID: '}{run.eventId}</p>
          <p>{ru ? 'Действует до: ' : 'Expires: '}{new Date(run.expiresAt).toLocaleString(ru ? 'ru-RU' : 'en-GB')}</p>
          {expired ? <p role="status">{ru ? 'Срок запуска истёк' : 'Run expired'}</p> : null}
          <p className="muted">{ru
            ? 'Ключ хранится только в памяти этой страницы. Отправка формы пока недоступна; не переносите ключ в обычную форму записи.'
            : 'The credential stays in this page memory. Form submission is not available yet; do not transfer it into the ordinary booking form.'}</p>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => void refresh()}>{ru ? 'Обновить статус' : 'Refresh status'}</button>
            <button type="button" disabled={busy || !active} onClick={() => void cancel()}>{ru ? 'Отменить запуск' : 'Cancel run'}</button>
          </div>
        </> : null}
        {status ? <div className="stack" role="status">
          <p>{ru ? 'Проверка полей и файлов: ' : 'Form and file validation: '}{status.intakeState === 'complete' ? (ru ? 'Пройдена' : 'Passed') : (ru ? 'Не подтверждена' : 'Not confirmed')}</p>
          <p>{ru ? 'Согласие на рекламу: ' : 'Measurement consent: '}{status.consentGranted === null ? (ru ? 'Не проверено' : 'Not checked') : status.consentGranted ? (ru ? 'Получено' : 'Granted') : (ru ? 'Отклонено' : 'Denied')}</p>
          <p>{ru ? 'Серверный Lead: ' : 'Server Lead: '}{deliveryLabels[status.deliveryState]}</p>
          <p>{ru ? 'Попытки: ' : 'Attempts: '}{status.attempts}/3</p>
          <p>{ru ? 'Браузерный Lead и дедупликация: не подтверждены' : 'Browser Lead and deduplication: not verified'}</p>
          {status.cancelled ? <p>{ru ? 'Запуск отменён. Уже начатая отправка могла завершиться.' : 'Run cancelled. An in-flight send may still complete.'}</p> : null}
        </div> : null}
      </div>
    </Section>
  );
}
