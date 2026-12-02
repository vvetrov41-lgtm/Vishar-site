// One email conversation, with live mailbox history and the protected CRM
// approval path in the same workspace.
//
// Live Gmail is read-only. Draft approval still releases mail through the
// existing outbox; this screen deliberately has no direct-send composer.

import { useBlockingLoad } from '../lib/detail-loading';
import { BackButton } from '../components/DetailContext';
import { useState } from 'react';
import { useAsync } from '../components/AsyncData';
import { EmailDraftEditor } from '../components/EmailDraftEditor';
import { ClientContextStrip } from '../components/ClientContextStrip';
import { EmptyState, ErrorState, LoadingState, Section } from '../components/StateViews';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import type { LiveGmailMessage } from '../lib/email-api';
import type { OutgoingReviewIssue } from '../lib/outgoing-review-api';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { can } from '../lib/permissions';
import { Link } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { groupEmailThreads, stateFor, type EmailThread } from '../lib/email-threads';
import type { EmailMessageDetail } from '../lib/types';

type LiveGmailMessageGroup = {
  subject: string;
  message_count: number;
  messages: LiveGmailMessage[];
};

interface ThreadView {
  thread: Omit<EmailThread, 'artist_id'> | null;
  actionable: EmailMessageDetail | null;
  liveGmail: LiveGmailMessageGroup[] | null;
  liveGmailError: string | null;
}

export function EmailThreadPage({ threadKey }: { threadKey: string }) {
  const api = useApi();
  const { profile } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];
  const role = profile?.role;
  const mayApprove = can(role, 'approveEmail');
  const mayDismissFailure = mayApprove;
  const [busy, setBusy] = useState(false);
  const [editingDraft, setEditingDraft] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [emailReview, setEmailReview] = useState<{ id: string; updatedAt: string | null; body: string; issues: OutgoingReviewIssue[]; unavailable: boolean } | null>(null);

  const { data, loading, error, reload } = useAsync<ThreadView>(
    async () => {
      const [kind, id] = splitKey(threadKey);
      const messages = kind === 'enquiry'
        ? await api.listEmailMessages({ enquiryId: id, limit: 100 })
        : kind === 'client'
          ? await api.listEmailMessages({ clientId: id, limit: 100 })
          : (await api.listEmailMessages({ limit: 200 })).filter((message) => message.id === id);

      // Inbox and Today use client keys, while stored drafts normally carry an
      // enquiry key. Aggregate the client's visible history without changing
      // the underlying records or binding Gmail to an arbitrary enquiry.
      const singleArtist = new Set(messages.map((message) => message.artist_id)).size <= 1;
      const grouped = kind === 'client' && !singleArtist ? [] : groupEmailThreads(kind === 'client'
        ? messages.map((message) => ({ ...message, enquiry_id: null })) : messages);
      let thread: ThreadView['thread'] = grouped.find((candidate) => candidate.key === threadKey) ?? null;
      if (thread && kind === 'client') {
        const original = messages.filter((message) => thread?.messages.some((row) => row.id === message.id));
        const enquiryIds = [...new Set(original.map((message) => message.enquiry_id).filter(Boolean))];
        const projectIds = [...new Set(original.map((message) => message.project_id).filter(Boolean))];
        thread = { ...thread, messages: original,
          enquiry_id: enquiryIds.length === 1 ? enquiryIds[0]! : null,
          project_id: projectIds.length === 1 ? projectIds[0]! : null };
      }
      if (!thread && kind === 'client') {
        // Gmail-only correspondence is valid even without an outbox record.
        // Resolve the client under RLS before requesting provider history.
        const client = await api.getClient(id);
        if (client) thread = {
          key: threadKey, client_id: client.id, enquiry_id: null, project_id: null,
          to_email: client.email ?? '', subject: client.full_name,
          last_activity_at: client.updated_at, state: 'closed',
          actionable_message_id: null, messages: [],
        };
      }
      const actionable = thread?.actionable_message_id
        ? await api.getEmailMessage(thread.actionable_message_id)
        : null;

      let liveGmail: LiveGmailMessageGroup[] | null = null;
      let liveGmailError: string | null = null;
      try {
        if (kind === 'client' && thread?.client_id) {
          liveGmail = (await api.listLiveGmailForClient(thread.client_id)).threads;
        } else if (thread?.enquiry_id) {
          liveGmail = (await api.listLiveGmailHistory(thread.enquiry_id)).threads;
        } else if (thread?.client_id) {
          liveGmail = (await api.listLiveGmailForClient(thread.client_id)).threads;
        }
      } catch (cause) {
        liveGmailError = cause instanceof Error ? cause.message : 'gmail_live_unavailable';
      }

      return { thread, actionable, liveGmail, liveGmailError };
    },
    [api, threadKey],
  );

  async function approve(message: EmailMessageDetail) {
    setActionError(null);
    setNotice(null);
    // A change to the stored body or revision makes an earlier review invalid.
    const currentReview = emailReview && emailReview.id === message.id
      && emailReview.updatedAt === (message.updated_at ?? null) && emailReview.body === message.body;
    if (!currentReview) {
      setBusy(true);
      try {
        const result = await api.reviewOutgoingMessage({ emailMessageId: message.id, body: message.body });
        setEmailReview({ id: message.id, updatedAt: message.updated_at ?? null, body: message.body,
          issues: result.issues, unavailable: false });
      } catch {
        // A failed check is visibly unverified, and the next click is an
        // explicit manual override; no approval occurs in this branch.
        setEmailReview({ id: message.id, updatedAt: message.updated_at ?? null, body: message.body,
          issues: [], unavailable: true });
      } finally { setBusy(false); }
      return;
    }
    const confirmed = await confirmDialog({
      title: copy.confirmTitle,
      message: copy.confirmBody,
      confirmLabel: copy.approve,
      cancelLabel: cancelLabelFor(language),
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.approveEmailDraft(message.id);
      setEmailReview(null);
      setNotice(copy.approved);
      reload();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : copy.approveFailed);
    } finally {
      setBusy(false);
    }
  }

  async function dismissFailure(messageId: string) {
    setActionError(null);
    setNotice(null);
    const confirmed = await confirmDialog({
      title: copy.dismissConfirmTitle,
      message: copy.dismissConfirmBody,
      confirmLabel: copy.dismissFailure,
      cancelLabel: cancelLabelFor(language),
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await api.dismissFailedEmailMessage(messageId);
      setNotice(copy.dismissedFailure);
      reload();
    } catch {
      setActionError(copy.dismissFailureFailed);
    } finally {
      setBusy(false);
    }
  }

  const blockingLoad = useBlockingLoad(loading, data != null, threadKey);
  if (blockingLoad) return <LoadingState label={copy.loading} />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data?.thread) {
    return <EmptyState title={copy.notFound} hint={copy.notFoundHint} />;
  }

  const { thread, actionable, liveGmail, liveGmailError } = data;

  return (
    <>
      <div className="card conversation-header">
        <BackButton to="/inbox" className="badge" fallbackLabel={copy.back} />
        <h2 className="conversation-title">{thread.subject || copy.noSubject}</h2>
        <div className="meta conversation-badges">
          <span className="badge channel-email">{copy.email}</span>
          {thread.messages.length ? <span className={badgeClass(thread)}>{stateLabel(thread, language)}</span> : null}
        </div>
        <p className="meta">{copy.to}: {thread.to_email}</p>

        {thread.client_id ? (
          <>
            <ClientContextStrip clientId={thread.client_id} />
            <div className="actions">
              <Link to={`/clients/${thread.client_id}`} className="badge">{copy.openClient}</Link>
              {thread.enquiry_id ? (
                <Link to={`/enquiries/${thread.enquiry_id}`} className="badge">{copy.openEnquiry}</Link>
              ) : null}
              {thread.project_id ? (
                <Link to={`/projects/${thread.project_id}`} className="badge">{copy.openProject}</Link>
              ) : null}
            </div>
          </>
        ) : (
          <p className="meta">{copy.noClient}</p>
        )}
      </div>

      {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}
      {notice ? <p className="notice ok" role="status">{notice}</p> : null}

      {actionable && (thread.state === 'send_failed' || actionable.created_by_kind === 'human') ? (
        <Section title={thread.state === 'send_failed' ? copy.failedTitle : copy.draftTitle}>
          {thread.state === 'send_failed' ? (
            <p className="meta">{copy.failedHint}</p>
          ) : (
            <p className="meta">
              {actionable.created_by_kind === 'human' ? copy.draftByPerson : copy.draftByMachine}
            </p>
          )}
          <p className="email-subject"><strong>{actionable.subject}</strong></p>
          {actionable.status === 'draft' && actionable.updated_at && can(role, 'createEmailDraft') ? (
            <EmailDraftEditor key={`${actionable.id}-${actionable.updated_at}`} draft={{ ...actionable, updated_at: actionable.updated_at }}
              api={api} language={language} onEditingChange={setEditingDraft} onSaved={reload} />
          ) : <pre className="email-body">{actionable.body}</pre>}
          {thread.state === 'awaiting_approval' ? (
            mayApprove ? (
              <div className="actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || editingDraft}
                  onClick={() => { void approve(actionable); }}
                >
                  {busy ? copy.reviewing :
                    emailReview && emailReview.id === actionable.id
                      && emailReview.updatedAt === (actionable.updated_at ?? null)
                      && emailReview.body === actionable.body
                      ? (emailReview.unavailable || emailReview.issues.length ? copy.sendAnyway : copy.approve)
                      : copy.reviewFirst}
                </button>
                {emailReview && emailReview.id === actionable.id
                    && emailReview.updatedAt === (actionable.updated_at ?? null)
                    && emailReview.body === actionable.body ? (
                  <div className={emailReview.unavailable || emailReview.issues.length ? 'notice warn' : 'notice'} role="status">
                    <p>{emailReview.unavailable ? copy.reviewUnavailable
                      : emailReview.issues.length ? copy.reviewWarnings : copy.reviewClean}</p>
                    {emailReview.issues.length ? (
                      <ul>{emailReview.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="notice" role="status">{copy.approvalNotYours}</p>
            )
          ) : null}
          {thread.state === 'send_failed' && mayDismissFailure ? (
            <div className="actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => { void dismissFailure(actionable.id); }}
              >
                {copy.dismissFailure}
              </button>
            </div>
          ) : null}
        </Section>
      ) : null}

      {liveGmail || liveGmailError ? (
        <Section title={copy.liveHistory}>
          {liveGmailError ? (
            <div className="notice warn" role="status">
              <p>{liveGmailError === 'gmail_reconnect_required' ? copy.gmailReconnect : copy.gmailUnavailable}</p>
              <button type="button" onClick={reload}>{copy.retry}</button>
            </div>
          ) : liveGmail?.length ? (
            <div className="list">
              {liveGmail.map((liveThread, threadIndex) => (
                <div key={`gmail-${threadIndex}`} className="row">
                  <div className="inbox-row-head">
                    <span className="title">{liveThread.subject || copy.noSubject}</span>
                    <span className="badge">{copy.live}</span>
                  </div>
                  <div className="list">
                    {liveThread.messages.map((message, index) => (
                      <LiveMessage
                        key={`gmail-${threadIndex}-${index}`}
                        message={message}
                        language={language}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title={copy.noLiveHistory} hint={copy.noLiveHistoryHint} />
          )}
        </Section>
      ) : (
        <p className="meta email-scope-note">{copy.liveNeedsEnquiry}</p>
      )}

      <Section title={copy.crmHistory}>
        {thread.messages.length === 0 ? (
          <EmptyState title={copy.noHistory} hint={copy.noHistoryHint} />
        ) : (
          <div className="list">
            {thread.messages.map((message) => (
              <div key={message.id} className="row">
                <div className="inbox-row-head">
                  <span className="title">{message.subject}</span>
                  <span className={`badge ${stateBadge(stateFor(message.provider_delivery_status === 'delivered' ? 'sent' : message.provider_delivery_status && ['bounced','complained','failed','suppressed'].includes(message.provider_delivery_status) ? 'failed' : message.provider_delivery_status === 'delayed' ? 'queued' : message.status))}`}>
                    {message.provider_delivery_status ? COPY[language].providerDelivery[message.provider_delivery_status] : statusLabel(message.status, language)}
                  </span>
                </div>
                <div className="meta">
                  {formatDateTime(message.created_at, language)}
                  {message.error_code ? ` · ${copy.deliveryProblem}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <p className="meta email-scope-note">{copy.sendBoundary}</p>
    </>
  );
}

function LiveMessage({ message, language }: { message: LiveGmailMessage; language: Language }) {
  const copy = COPY[language];
  return (
    <div className="row">
      <div className="inbox-row-head">
        <span className="title">{message.direction === 'inbound' ? copy.clientMessage : copy.studioMessage}</span>
        <span className={`badge ${message.direction === 'inbound' ? 'warn' : 'ok'}`}>
          {message.direction === 'inbound' ? copy.incoming : copy.outgoing}
        </span>
      </div>
      <div className="meta">
        {message.from} → {message.to}
        {message.timestamp ? ` · ${formatDateTime(message.timestamp, language)}` : ''}
      </div>
      <pre className="email-body">{message.body}</pre>
    </div>
  );
}

function splitKey(key: string): ['enquiry' | 'client' | 'message', string] {
  if (key.startsWith('enquiry-')) return ['enquiry', key.slice('enquiry-'.length)];
  if (key.startsWith('client-')) return ['client', key.slice('client-'.length)];
  return ['message', key.replace(/^message-/, '')];
}

function badgeClass(thread: Pick<EmailThread, 'state'>): string {
  if (thread.state === 'send_failed') return 'badge danger';
  if (thread.state === 'awaiting_approval') return 'badge warn';
  if (thread.state === 'sent') return 'badge ok';
  return 'badge';
}

function stateBadge(state: ReturnType<typeof stateFor>): string {
  if (state === 'send_failed') return 'danger';
  if (state === 'awaiting_approval') return 'warn';
  if (state === 'sent') return 'ok';
  return '';
}

function stateLabel(thread: Pick<EmailThread, 'state'>, language: Language): string {
  return COPY[language].state[thread.state];
}

function statusLabel(status: EmailMessageDetail['status'], language: Language): string {
  return COPY[language].status[status];
}

const COPY = {
  en: {
    email: 'Email',
    back: 'Back to Inbox',
    loading: 'Loading this email…',
    notFound: 'That email conversation is not here',
    notFoundHint: 'It may belong to an artist outside your access, or it may have been removed.',
    noSubject: 'No subject',
    to: 'To',
    openClient: 'Open client',
    openEnquiry: 'Open enquiry',
    openProject: 'Open project',
    noClient: 'This address is not linked to a client card.',
    draftTitle: 'Waiting for your approval',
    draftByMachine: 'Written automatically. Nothing is sent until you approve it.',
    draftByPerson: 'Written by a person. Nothing is sent until it is approved.',
    failedTitle: 'This did not send',
    failedHint: 'This email did not send. If it no longer needs to be sent, dismiss the warning. If it still needs to go out, fix the address or Gmail and create a new email.',
    dismissFailure: 'Dismiss warning',
    dismissedFailure: 'Warning dismissed. The email remains in CRM history.',
    dismissFailureFailed: 'Could not dismiss that failed email.',
    dismissConfirmTitle: 'Dismiss this warning?',
    dismissConfirmBody: 'The email will stay in CRM history as “Cancelled” and will no longer require attention.',
    approve: 'Approve and send',
    reviewFirst: 'Check before sending',
    reviewing: 'Checking…',
    reviewClean: 'AI found no obvious contradiction. Check details yourself before sending.',
    reviewWarnings: 'AI found items to check. Edit the draft or send manually if you are sure.',
    reviewUnavailable: 'AI check unavailable. Check the details yourself before sending.',
    sendAnyway: 'Send anyway',
    approved: 'Approved. It now goes out through the send queue.',
    approveFailed: 'Could not approve that email.',
    approvalNotYours: 'Only the studio owner can approve an email for sending.',
    confirmTitle: 'Approve this email?',
    confirmBody: 'It will be sent to the client from the studio mailbox. This cannot be recalled.',
    liveHistory: 'Live Gmail conversation',
    live: 'Live Gmail',
    incoming: 'Incoming',
    outgoing: 'Outgoing',
    clientMessage: 'Client',
    studioMessage: 'Studio',
    noLiveHistory: 'No Gmail messages found',
    noLiveHistoryHint: 'There is no mailbox thread between this client and the connected artist account yet.',
    gmailReconnect: 'Gmail needs to be reconnected before live replies can be read here.',
    gmailUnavailable: 'Live Gmail is temporarily unavailable. Stored CRM email history is still available below.',
    retry: 'Retry Gmail',
    liveNeedsEnquiry: 'Live Gmail history is available after this email is linked to an enquiry.',
    crmHistory: 'CRM delivery history',
    noHistory: 'Nothing sent yet',
    noHistoryHint: 'Approved emails appear here once they leave.',
    deliveryProblem: 'delivery problem',
    sendBoundary: 'Live Gmail above is read-only. Sending still goes through CRM draft approval and the protected outbox.',
    state: {
      send_failed: 'Send failed',
      awaiting_approval: 'Draft to approve',
      in_flight: 'Sending',
      sent: 'Sent',
      closed: 'Closed',
    },
    providerDelivery: { sent: 'Accepted by Resend', delivered: 'Delivered', delayed: 'Delivery delayed', bounced: 'Bounced', complained: 'Spam complaint', failed: 'Delivery failed', suppressed: 'Suppressed' },
    status: {
      draft: 'Draft',
      approved: 'Approved',
      queued: 'Queued',
      sent: 'Sent',
      failed: 'Failed',
      cancelled: 'Cancelled',
    },
  },
  ru: {
    email: 'Почта',
    back: 'Назад к сообщениям',
    loading: 'Загружаем письмо…',
    notFound: 'Этой переписки здесь нет',
    notFoundHint: 'Возможно, она относится к мастеру вне вашего доступа или была удалена.',
    noSubject: 'Без темы',
    to: 'Кому',
    openClient: 'Открыть клиента',
    openEnquiry: 'Открыть заявку',
    openProject: 'Открыть проект',
    noClient: 'Этот адрес не связан с карточкой клиента.',
    draftTitle: 'Ждёт вашего утверждения',
    draftByMachine: 'Составлено автоматически. Ничего не уйдёт, пока вы не утвердите.',
    draftByPerson: 'Составлено человеком. Ничего не уйдёт до утверждения.',
    failedTitle: 'Письмо не отправлено',
    failedHint: 'Письмо не отправилось. Если его больше не нужно отправлять, закройте уведомление. Если нужно отправить, исправьте адрес или Gmail и создайте письмо заново.',
    dismissFailure: 'Закрыть уведомление',
    dismissedFailure: 'Уведомление закрыто. Письмо осталось в истории.',
    dismissFailureFailed: 'Не удалось закрыть уведомление.',
    dismissConfirmTitle: 'Закрыть это уведомление?',
    dismissConfirmBody: 'Письмо останется в истории со статусом «Отменено» и больше не будет требовать внимания.',
    approve: 'Утвердить и отправить',
    reviewFirst: 'Проверить перед отправкой',
    reviewing: 'Проверяем…',
    reviewClean: 'AI не нашёл явных противоречий. Проверь детали самостоятельно.',
    reviewWarnings: 'AI нашёл спорные моменты. Исправь черновик или отправь вручную, если всё верно.',
    reviewUnavailable: 'Проверка AI недоступна. Проверь детали самостоятельно.',
    sendAnyway: 'Всё равно отправить',
    approved: 'Утверждено. Письмо уйдёт через очередь отправки.',
    approveFailed: 'Не удалось утвердить письмо.',
    approvalNotYours: 'Утверждать письма может только владелец студии.',
    confirmTitle: 'Утвердить это письмо?',
    confirmBody: 'Оно будет отправлено клиенту из почты студии. Отозвать письмо будет нельзя.',
    liveHistory: 'Переписка Gmail',
    live: 'Gmail сейчас',
    incoming: 'Входящее',
    outgoing: 'Исходящее',
    clientMessage: 'Клиент',
    studioMessage: 'Студия',
    noLiveHistory: 'Писем в Gmail не найдено',
    noLiveHistoryHint: 'Между этим клиентом и подключённой почтой мастера пока нет переписки.',
    gmailReconnect: 'Нужно переподключить Gmail, чтобы читать ответы клиента прямо здесь.',
    gmailUnavailable: 'Gmail сейчас недоступен. Сохранённая история CRM остаётся доступна ниже.',
    retry: 'Повторить Gmail',
    liveNeedsEnquiry: 'Живая история Gmail появится, когда письмо будет связано с заявкой.',
    crmHistory: 'История отправки CRM',
    noHistory: 'Пока ничего не отправлено',
    noHistoryHint: 'Утверждённые письма появятся здесь после отправки.',
    deliveryProblem: 'проблема с доставкой',
    sendBoundary: 'Gmail выше работает только на чтение. Отправка по-прежнему идёт через утверждение черновика и защищённую очередь CRM.',
    state: {
      send_failed: 'Не отправлено',
      awaiting_approval: 'На утверждение',
      in_flight: 'Отправляется',
      sent: 'Отправлено',
      closed: 'Закрыто',
    },
    providerDelivery: { sent: 'Принято Resend', delivered: 'Доставлено', delayed: 'Доставка задержана', bounced: 'Отклонено сервером', complained: 'Жалоба на спам', failed: 'Ошибка доставки', suppressed: 'Доставка заблокирована' },
    status: {
      draft: 'Черновик',
      approved: 'Утверждено',
      queued: 'В очереди',
      sent: 'Отправлено',
      failed: 'Ошибка',
      cancelled: 'Отменено',
    },
  },
} as const;
