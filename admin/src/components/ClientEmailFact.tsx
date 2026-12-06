import { useEffect, useState } from 'react';
import { summariseClientEmailEvidence, type ClientEmailEvidence } from '../lib/client-email-evidence';
import { formatDateTime } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import { Link } from '../lib/router';
import { can } from '../lib/permissions';
import { useApi, useOptionalSession } from '../lib/session';
import { useAppointmentResponseRefresh } from '../lib/use-appointment-response-refresh';

const EMAIL_LIMIT = 100;
const SNAPSHOT_LIMIT = 500;

type Props = {
  artistId: string;
  clientId: string;
  artistName?: string;
  onOpenMessages: () => void;
};

/** Latest known email activity for a single authorized artist/client pair.
 * The caller supplies an accessible artist, never an unscoped mailbox.
 * A local snapshot is evidence, not a live mailbox or a reply decision.
 */
export function ClientEmailFact(props: Props) {
  const session = useOptionalSession();
  if (!session?.api || !can(session.profile?.role, 'createEmailDraft') ||
    !props.artistId || !props.clientId) return null;
  return <ClientEmailFactRead key={JSON.stringify([props.artistId, props.clientId])} {...props} />;
}

function ClientEmailFactRead({ artistId, clientId, artistName, onOpenMessages }: Props) {
  const api = useApi();
  const { language } = useLanguage();
  const ru = language === 'ru';
  const [facts, setFacts] = useState<ClientEmailEvidence | null>(null);
  const [refresh, setRefresh] = useState(0);
  useAppointmentResponseRefresh(() => setRefresh(value => value + 1));

  useEffect(() => {
    let cancelled = false;
    setFacts(null);
    void Promise.all([
      api.listGmailMetadataSnapshots(artistId, clientId).catch(() => null),
      api.listEmailMessages({ artistId, clientId, limit: EMAIL_LIMIT }).catch(() => null),
    ]).then(([snapshots, messages]) => {
      if (cancelled) return;
      const evidence = summariseClientEmailEvidence({ artistId, clientId }, snapshots, messages);
      setFacts({
        ...evidence,
        incomplete: evidence.incomplete || (snapshots?.length ?? 0) >= SNAPSHOT_LIMIT ||
          (messages?.length ?? 0) >= EMAIL_LIMIT,
      });
    });
    return () => { cancelled = true; };
  }, [api, artistId, clientId, refresh]);

  const latest = facts?.latestAt && facts.latestDirection
    ? formatDateTime(facts.latestAt, language) + ' · ' + (
      facts.latestDirection === 'inbound' ? (ru ? 'Входящее' : 'Incoming') : (ru ? 'Исходящее' : 'Outgoing'))
    : null;

  return (
    <div className="client-email-fact">
      <dt>{ru ? 'Последнее известное письмо' : 'Last known email'}{artistName ? ' · ' + artistName : ''}</dt>
      <dd>
        {facts === null ? <span className="muted" role="status">{ru ? 'Загрузка…' : 'Loading…'}</span> : <>
          {latest ? <span className="client-workspace-fact">{latest}</span>
            : <span className="muted">{ru ? 'Нет подтверждённых данных о письмах' : 'No known email activity'}</span>}
          <div className="meta">{facts.lastSnapshotRefreshAt
            ? (ru ? 'Снимок почты: ' : 'Mailbox snapshot: ') + formatDateTime(facts.lastSnapshotRefreshAt, language)
            : (ru ? 'Актуальность почты неизвестна' : 'Mailbox freshness unknown')}</div>
          {facts.incomplete ? <div className="meta" role="status">{ru ? 'История неполная' : 'Incomplete email evidence'}</div> : null}
          {facts.operatorReason && facts.operatorThreadKey ? <div className="meta">
            <Link to={`/inbox/email/${facts.operatorThreadKey}`}>
              {facts.operatorReason === 'send_failed'
                ? (ru ? 'Ошибка отправки письма' : 'Email send failed')
                : (ru ? 'Черновик ожидает подтверждения' : 'Email draft awaits approval')}
            </Link>
          </div> : null}
          <button type="button" className="secondary" onClick={onOpenMessages}>{ru ? 'Открыть переписку' : 'Open messages'}</button>
        </>}
      </dd>
    </div>
  );
}
