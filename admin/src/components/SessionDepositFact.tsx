import { useEffect, useState } from 'react';
import { formatMoney } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { canAccess } from '../lib/permissions';
import { useApi, useSession } from '../lib/session';
import { sessionDepositEvidence, type SessionDepositEvidence } from '../lib/session-deposit-evidence';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';
import { Link } from '../lib/router';
import type { Appointment } from '../lib/appointment-api';

export function SessionDepositFact({ appointment }: { appointment: Appointment }) {
  const { profile, memberships } = useSession();
  const scope = memberships.filter(member => member.artist_id === appointment.artist_id);
  if (!canAccess(profile?.role, 'viewFinance', scope) || !appointment.project_id
    || !['tattoo_session', 'touch_up'].includes(appointment.appointment_type)) return null;
  return <SessionDepositFactRead key={`${appointment.id}:${appointment.artist_id}:${appointment.client_id}:${appointment.project_id}:${appointment.currency}`} appointment={appointment} />;
}

function SessionDepositFactRead({ appointment }: { appointment: Appointment }) {
  const api = useApi();
  const { language } = useLanguage();
  const ru = language === 'ru';
  const [result, setResult] = useState<SessionDepositEvidence | null>(null);
  const [refresh, setRefresh] = useState(0);
  useAppointmentResponseRefresh(() => setRefresh(n => n + 1));
  useEffect(() => {
    let cancelled = false;
    setResult(null);
    api.getVisitOutcomeContext(appointment.id)
      .then(context => {
        if (!cancelled) setResult(sessionDepositEvidence(appointment, context));
      })
      .catch(() => { if (!cancelled) setResult({ kind: 'unavailable' }); });
    return () => { cancelled = true; };
  }, [api, appointment.id, appointment.artist_id, appointment.client_id, appointment.project_id,
    appointment.currency, appointment.appointment_type, appointment.calendar_version, appointment.payment_status, refresh]);
  return (
    <div>
      <dt>{ru ? 'Депозит за ближайший сеанс' : 'Next session deposit'}</dt>
      <dd>
        {result === null ? <span className="muted" role="status">{ru ? 'Проверка оплаты…' : 'Checking payment…'}</span>
          : result.kind === 'unavailable' ? <span className="muted" role="status">{ru ? 'Нет подтверждённых данных' : 'Payment evidence unavailable'}</span>
          : <Link to={`/appointments/${appointment.id}`} className="client-workspace-fact">
            {result.amount > 0
              ? (ru ? 'Учтено: ' : 'Recorded: ') + formatMoney(result.amount, result.currency, language)
              : (ru ? 'Нет учтённого депозита за этот сеанс' : 'No deposit allocated to this session')}
            {result.needsReview ? <span className="badge warn">{ru ? 'Нужна сверка' : 'Review needed'}</span> : null}
          </Link>}
      </dd>
    </div>
  );
}
