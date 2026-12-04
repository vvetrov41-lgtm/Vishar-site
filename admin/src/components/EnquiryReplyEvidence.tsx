import { useEffect, useState } from 'react';
import type { CrmRole } from '../lib/types';
import type { EnquiryReplyState, ReplyOutsideCrmChannel } from '../lib/api';
import { can } from '../lib/permissions';
import { formatDateTime } from '../lib/format';

type ReplyApi = {
  getEnquiryReplyState(enquiryId: string): Promise<EnquiryReplyState>;
  setEnquiryReplyOutsideCrm(enquiryId: string, channel: ReplyOutsideCrmChannel | null): Promise<unknown>;
};

const CHANNELS: ReplyOutsideCrmChannel[] = ['instagram', 'whatsapp', 'email', 'phone', 'in_person', 'other'];

/**
 * Whether the artist has answered this enquiry, and from what evidence
 * (crm_private.enquiry_reply_state). When the reply went out where the CRM
 * cannot see it, the operator can say so: the enquiry then counts as
 * answered, without a reply time, and stays in the statistics.
 */
export function EnquiryReplyEvidence({
  enquiryId,
  role,
  api,
  language,
  onEvidenceChange,
}: {
  enquiryId: string;
  role: CrmRole | null | undefined;
  api: ReplyApi;
  language: 'en' | 'ru';
  onEvidenceChange?: (state: EnquiryReplyState | null) => void;
}) {
  const [state, setState] = useState<EnquiryReplyState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retryVersion, setRetryVersion] = useState(0);
  const [channel, setChannel] = useState<ReplyOutsideCrmChannel>('instagram');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setState(null);
    setLoadFailed(false);
    setError(null);
    api.getEnquiryReplyState(enquiryId)
      .then((value) => {
        if (!live) return;
        const valid = value != null && value.enquiry_id === enquiryId && typeof value.answered === 'boolean';
        setState(valid ? value : null);
        setLoadFailed(!valid);
      })
      .catch(() => { if (live) { setState(null); setLoadFailed(true); } });
    return () => { live = false; };
  }, [api, enquiryId, retryVersion]);

  useEffect(() => {
    onEvidenceChange?.(state?.enquiry_id === enquiryId ? state : null);
  }, [state, enquiryId, onEvidenceChange]);

  const ru = language === 'ru';
  const channelLabel: Record<ReplyOutsideCrmChannel, string> = ru
    ? { instagram: 'Instagram', whatsapp: 'WhatsApp', email: 'Email', phone: 'Телефон', in_person: 'Лично', other: 'Другое' }
    : { instagram: 'Instagram', whatsapp: 'WhatsApp', email: 'Email', phone: 'Phone', in_person: 'In person', other: 'Other' };
  const sourceLabel: Record<string, string> = ru
    ? { communication_message: 'сообщение WhatsApp/Instagram', crm_email: 'письмо из CRM', gmail_mailbox: 'письмо в Gmail' }
    : { communication_message: 'WhatsApp/Instagram message', crm_email: 'email from the CRM', gmail_mailbox: 'email in Gmail' };

  if (!state || state.enquiry_id !== enquiryId) {
    return loadFailed ? (
      <div className="enquiry-reply-evidence" style={{ marginTop: 16 }}>
        <p className="notice warn" role="status">{ru ? 'Не удалось проверить, был ли ответ клиенту.' : 'Could not verify whether the client was answered.'}</p>
        {error ? <p className="notice error" role="alert">{error}</p> : null}
        <button type="button" disabled={busy} onClick={() => setRetryVersion(value => value + 1)}>
          {ru ? 'Повторить проверку' : 'Retry verification'}
        </button>
      </div>
    ) : null;
  }
  const canRecord = can(role, 'transitionEnquiry');

  async function save(next: ReplyOutsideCrmChannel | null) {
    if (busy || !canRecord) return;
    setBusy(true);
    setError(null);
    try {
      await api.setEnquiryReplyOutsideCrm(enquiryId, next);
      const refreshed = await api.getEnquiryReplyState(enquiryId);
      if (!refreshed || refreshed.enquiry_id !== enquiryId || typeof refreshed.answered !== 'boolean') throw new Error('Reply evidence unavailable');
      setState(refreshed);
    } catch {
      setState(null);
      setLoadFailed(true);
      setError(ru ? 'Результат сохранения не подтверждён. Повтори проверку перед новым изменением.' : 'Save outcome could not be confirmed. Retry verification before changing it again.');
    } finally {
      setBusy(false);
    }
  }

  let summary: string;
  if (state.first_reply_at) {
    summary = ru
      ? `Первый ответ: ${formatDateTime(state.first_reply_at, language)} (${sourceLabel[state.first_reply_source ?? ''] ?? state.first_reply_source})`
      : `First reply: ${formatDateTime(state.first_reply_at, language)} (${sourceLabel[state.first_reply_source ?? ''] ?? state.first_reply_source})`;
  } else if (state.answered) {
    summary = ru ? 'Ответ был, время первого ответа неизвестно.' : 'Answered; the first reply time is not known.';
  } else {
    summary = ru ? 'Ответа клиенту не видно ни в одном канале.' : 'No reply to the client is visible on any channel.';
  }

  return (
    <div className="enquiry-reply-evidence" style={{ marginTop: 16 }}>
      <h3 style={{ margin: '0 0 6px', fontSize: '0.9rem' }}>{ru ? 'Ответ клиенту' : 'Reply to the client'}</h3>
      <p style={{ margin: '0 0 8px' }}>{summary}</p>
      {state.outside_crm_channel ? (
        <p style={{ color: 'var(--muted)', fontSize: '0.85rem', margin: '0 0 8px' }}>
          {ru
            ? `Отмечено: ответ отправлен вне CRM (${channelLabel[state.outside_crm_channel]}).`
            : `Recorded: answered outside the CRM (${channelLabel[state.outside_crm_channel]}).`}
          {canRecord ? (
            <>
              {' '}
              <button type="button" className="link-button" disabled={busy} onClick={() => void save(null)}>
                {ru ? 'Отменить отметку' : 'Undo'}
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {canRecord && !state.answered ? (
        <div className="actions" style={{ marginTop: 0 }}>
          <select
            aria-label={ru ? 'Канал ответа' : 'Reply channel'}
            value={channel}
            disabled={busy}
            onChange={(event) => setChannel(event.target.value as ReplyOutsideCrmChannel)}
          >
            {CHANNELS.map((value) => <option key={value} value={value}>{channelLabel[value]}</option>)}
          </select>
          <button type="button" disabled={busy} onClick={() => void save(channel)}>
            {ru ? 'Я уже ответил вне CRM' : 'I already replied outside the CRM'}
          </button>
        </div>
      ) : null}
      {error ? <p className="notice error">{error}</p> : null}
    </div>
  );
}
