// One email conversation, with live mailbox history and the protected CRM
// approval path in the same workspace.
//
// Live Gmail is read-only. Mailbox replies and CRM sends are shown as one
// timeline (see email-timeline.ts for the dedupe rules). The composer only
// creates a human draft; the existing review -> confirm -> approve path and
// the protected outbox remain the only way an email leaves.

import { InboxSplit } from '../components/InboxSplit';
import { InboxList } from './InboxPage';
import { useBlockingLoad } from '../lib/detail-loading';
import { reveal, useChatChrome } from '../lib/use-chat-chrome';
import './Inbox.css';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { translationPieces } from '../lib/message-translate-api';
import { useAsync } from '../components/AsyncData';
import { EmailDraftEditor } from '../components/EmailDraftEditor';
import { ClientContextStrip } from '../components/ClientContextStrip';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews';
import { cancelLabelFor, confirmDialog } from '../lib/confirm-dialog';
import type { LiveGmailMessage } from '../lib/email-api';
import { buildEmailTimeline, isLongEmail, type TimelineEntry } from '../lib/email-timeline';
import { Avatar, ChannelIcon, ChatBackLink, MoreIcon, TranslateIcon } from '../components/MessengerIcons';
import {
  avatarHue, avatarInitials, clockTime, dayKey, dayLabel, emailDisplayState, emailStateLabel, emailStateTone, isEmailDeliveryProblem,
} from '../lib/messenger';
import type { OutgoingReviewIssue } from '../lib/outgoing-review-api';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { GmailPhotoReferences } from '../components/GmailPhotoReferences';
import { can } from '../lib/permissions';
import { Link } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { groupEmailThreads, type EmailThread } from '../lib/email-threads';
import type { EmailMessageDetail } from '../lib/types';

type LiveGmailMessageGroup = {
  subject: string;
  message_count: number;
  messages: LiveGmailMessage[];
};

interface ThreadView {
  thread: (Omit<EmailThread, 'artist_id'> & { artist_id?: string; client_name?: string | null }) | null;
  actionable: EmailMessageDetail | null;
  liveGmail: LiveGmailMessageGroup[] | null;
  liveGmailError: string | null;
}

export function EmailThreadPage(props: { threadKey: string }) {
  return <InboxSplit list={<InboxList />}><EmailThreadView {...props} /></InboxSplit>;
}

function EmailThreadView({ threadKey }: { threadKey: string }) {
  const api = useApi();
  const { profile } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];
  const role = profile?.role;
  const mayApprove = can(role, 'approveEmail');
  const mayDismissFailure = mayApprove;
  useChatChrome();
  const [busy, setBusy] = useState(false);
  const [editingDraft, setEditingDraft] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [emailReview, setEmailReview] = useState<{ id: string; updatedAt: string | null; body: string; issues: OutgoingReviewIssue[]; unavailable: boolean } | null>(null);

  const { data, loading, error, reload } = useAsync<ThreadView>(
    async () => {
      const [kind, id, artistId] = splitKey(threadKey);
      const messages = kind === 'enquiry'
        ? await api.listEmailMessages({ enquiryId: id, limit: 100, includeBody: true })
        : kind === 'client'
          ? await api.listEmailMessages({ clientId: id, artistId, limit: 100, includeBody: true })
          : (await api.listEmailMessages({ limit: 200 })).filter((message) => message.id === id);

      // Inbox and Today use client keys, while stored drafts normally carry an
      // enquiry key. Aggregate the client's visible history without changing
      // the underlying records or binding Gmail to an arbitrary enquiry.
      const scoped = artistId
        ? messages.filter(message => message.artist_id === artistId && message.client_id === id)
        : messages;
      const singleArtist = new Set(scoped.map((message) => message.artist_id)).size <= 1;
      const grouped = kind === 'client' && !singleArtist ? [] : groupEmailThreads(kind === 'client'
        ? scoped.map((message) => ({ ...message, enquiry_id: null })) : scoped);
      let thread: ThreadView['thread'] = grouped.find((candidate) => candidate.key === (kind === 'client' ? `client-${id}` : threadKey)) ?? null;
      if (thread && kind === 'client') {
        const original = scoped.filter((message) => thread?.messages.some((row) => row.id === message.id));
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
          key: threadKey, artist_id: artistId, client_id: client.id, enquiry_id: null, project_id: null,
          to_email: client.email ?? '', subject: client.full_name,
          last_activity_at: client.updated_at, state: 'closed',
          actionable_message_id: null, messages: [],
        };
      }
      const [actionable, clientName] = await Promise.all([
        thread?.actionable_message_id ? api.getEmailMessage(thread.actionable_message_id) : Promise.resolve(null),
        // The header names the person, not the address. A failed read only
        // falls back to the address.
        thread?.client_id
          ? api.getClient(thread.client_id).then((client) => client?.full_name ?? null).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (thread) thread = { ...thread, client_name: clientName };

      let liveGmail: LiveGmailMessageGroup[] | null = null;
      let liveGmailError: string | null = null;
      try {
        if (kind === 'client' && thread?.client_id) {
          liveGmail = (await api.listLiveGmailForClient(thread.client_id, { artistId })).threads;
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
  const mayDraft = can(role, 'createEmailDraft');
  const maySend = mayDraft && can(role, 'approveEmail');
  const timeline = buildEmailTimeline(
    (liveGmail ?? []).flatMap((group) => group.messages.map((message) => ({ ...message, thread_subject: group.subject }))),
    thread.messages.filter((message) => message.id !== actionable?.id
      && !(message.status === 'draft' && message.created_by_kind !== 'human')),
  );
  const label = thread.client_name || thread.to_email || copy.email;
  const lastSubject = [...timeline].reverse().find((entry) => entry.subject)?.subject ?? thread.subject;
  // A new draft needs a record that tells the database whose letter it is.
  const composeTarget = thread.enquiry_id || thread.project_id;
  const canCompose = mayDraft && Boolean(composeTarget) && Boolean(thread.to_email) && !actionable;

  return (
    <div className="chat chat-email">
      <header className="chat-head">
        <ChatBackLink to="/inbox" label={copy.back} />
        <Avatar label={label} hue={avatarHue(label)} initials={avatarInitials(label)} />
        <div className="chat-head-title">
          <h2 className="chat-name">{label}</h2>
          <span className="chat-sub">
            <ChannelIcon channel="email" />
            <span className="chat-sub-text">{thread.to_email || copy.email}</span>
          </span>
        </div>
        {thread.client_id ? (
          <Link to={`/clients/${thread.client_id}`} className="chat-icon-button" ariaLabel={copy.openClient}>
            <PersonGlyph />
          </Link>
        ) : null}
        {thread.client_id || thread.enquiry_id || thread.project_id ? (
          <details className="chat-menu">
            <summary className="chat-icon-button" aria-label={copy.moreActions}><MoreIcon /></summary>
            <div className="chat-menu-sheet" role="menu">
              {thread.client_id ? <Link to={`/clients/${thread.client_id}`} className="chat-menu-item">{copy.openClient}</Link> : null}
              {thread.enquiry_id ? <Link to={`/enquiries/${thread.enquiry_id}`} className="chat-menu-item">{copy.openEnquiry}</Link> : null}
              {thread.project_id ? <Link to={`/projects/${thread.project_id}`} className="chat-menu-item">{copy.openProject}</Link> : null}
            </div>
          </details>
        ) : null}
      </header>

      {thread.client_id ? (
        thread.artist_id ? <div className="chat-context"><ClientContextStrip clientId={thread.client_id} artistId={thread.artist_id} /></div> : null
      ) : <p className="chat-note">{copy.noClient}</p>}

      {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}
      {notice ? <p className="notice ok" role="status">{notice}</p> : null}

      {liveGmailError ? (
        <div className="notice warn" role="status">
          <p>{liveGmailError === 'gmail_reconnect_required' ? copy.gmailReconnect : copy.gmailUnavailable}</p>
          <button type="button" onClick={reload}>{copy.retry}</button>
        </div>
      ) : null}
      {!liveGmail && !liveGmailError ? <p className="chat-note">{copy.liveNeedsEnquiry}</p> : null}

      <section className="chat-stream" aria-label={copy.conversation}>
        <h3 className="visually-hidden">{copy.conversation}</h3>
        {timeline.length === 0 && !actionable ? (
          <EmptyState title={copy.noHistory} hint={liveGmail ? copy.noLiveHistoryHint : copy.noHistoryHint} compact />
        ) : null}
        <EmailTimeline entries={timeline} language={language} clientId={thread.client_id} />
        {thread.enquiry_id && thread.client_id && thread.artist_id ? (
          <GmailPhotoReferences
            target={{ enquiryId: thread.enquiry_id, artistId: thread.artist_id, clientId: thread.client_id }}
            language={language}
          />
        ) : null}
      </section>

      {actionable && (thread.state === 'send_failed' || actionable.created_by_kind === 'human') ? (
        <section className={thread.state === 'send_failed' ? 'card chat-approval failed' : 'card chat-approval'}>
          <h3>{thread.state === 'send_failed' ? copy.failedTitle : copy.draftTitle}</h3>
          {thread.state === 'send_failed' ? (
            <p className="meta">{copy.failedHint}</p>
          ) : (
            <p className="meta">
              {actionable.created_by_kind === 'human' ? copy.draftByPerson : copy.draftByMachine}
            </p>
          )}
          <p className="meta">
            <span className={`msg-flag ${emailStateTone(emailDisplayState(actionable))}`}>
              {emailStateLabel(emailDisplayState(actionable), language, actionable.provider)}
            </span>
          </p>
          <p className="email-subject"><strong>{actionable.subject}</strong></p>
          {actionable.status === 'draft' && actionable.updated_at && mayDraft ? (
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
        </section>
      ) : null}

      {canCompose ? (
        <EmailComposer
          key={thread.key}
          language={language}
          defaultSubject={replySubject(lastSubject)}
          clientId={thread.client_id}
          busy={busy}
          sends={maySend}
          onSubmit={async (subject, body) => {
            setActionError(null);
            setNotice(null);
            setBusy(true);
            let draftId: string | null = null;
            try {
              draftId = await api.createEmailDraft({
                toEmail: thread.to_email,
                subject,
                body,
                clientId: thread.client_id,
                enquiryId: thread.enquiry_id,
                projectId: thread.project_id,
              });
            } catch (cause) {
              setBusy(false);
              setActionError(cause instanceof Error ? cause.message : copy.draftFailed);
              return false;
            }
            if (!maySend) {
              setBusy(false);
              setNotice(copy.draftCreated);
              reload();
              return true;
            }
            // Vladimir's decision (2026-12-04): a letter written here is sent
            // on "Send", with no separate approval step. It still goes only
            // through the database approval and the protected outbox; if that
            // step fails the letter stays as a draft above, never half-sent.
            try {
              if (!/^[0-9a-f-]{36}$/i.test(draftId)) throw new Error(copy.sendFailed);
              await api.approveEmailDraft(draftId);
              setNotice(copy.sent);
            } catch (cause) {
              setActionError(cause instanceof Error && cause.message ? `${copy.sendFailed} ${cause.message}` : copy.sendFailed);
            } finally {
              setBusy(false);
              reload();
            }
            return true;
          }}
        />
      ) : mayDraft && !actionable && !composeTarget ? (
        <p className="chat-note">{copy.composeNeedsEnquiry}</p>
      ) : null}

      <p className="chat-window-note">{maySend ? copy.sendBoundary : copy.draftBoundary}</p>
    </div>
  );
}

function replySubject(subject: string): string {
  const trimmed = subject.trim();
  if (!trimmed) return '';
  return /^re\s*:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

function PersonGlyph() {
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  );
}

function EmailTimeline({ entries, language, clientId }: {
  entries: TimelineEntry[]; language: Language; clientId: string | null;
}) {
  const endRef = useRef<HTMLDivElement | null>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || entries.length === 0) return;
    placed.current = true;
    reveal(endRef.current, { block: 'end' });
  }, [entries.length]);
  let previousDay = '';
  return (
    <>
      <ol className="chat-messages">
        {entries.map((entry) => {
          const day = dayKey(entry.at);
          const separator = day !== previousDay ? dayLabel(entry.at, language) : null;
          previousDay = day;
          return (
            <Fragment key={entry.key}>
              {separator ? <li className="chat-day" role="separator"><span>{separator}</span></li> : null}
              <EmailBubble entry={entry} language={language} clientId={clientId} />
            </Fragment>
          );
        })}
      </ol>
      <div ref={endRef} className="chat-end" />
    </>
  );
}

function EmailBubble({ entry, language, clientId }: { entry: TimelineEntry; language: Language; clientId: string | null }) {
  const api = useApi();
  const copy = COPY[language];
  const { data: translationAvailable } = useAsync<boolean>(() => api.messageTranslationAvailable(), [api]);
  const [expanded, setExpanded] = useState(false);
  const [translation, setTranslation] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateFailed, setTranslateFailed] = useState<false | 'failed' | 'too_long'>(false);
  const outbound = entry.direction === 'outbound';
  const long = isLongEmail(entry.body);
  const state = entry.crm ? emailDisplayState(entry.crm) : null;
  const problem = state ? isEmailDeliveryProblem(state) : false;

  async function translate() {
    if (!entry.body || !clientId) return;
    setTranslating(true);
    setTranslateFailed(false);
    try {
      // The whole letter or nothing: a translation of only its beginning
      // would drop whatever the client wrote at the end.
      const pieces = translationPieces(entry.body);
      if (!pieces) {
        setTranslateFailed('too_long');
        return;
      }
      const parts: string[] = [];
      for (const piece of pieces) parts.push(await api.translateMessage({ clientId }, piece, 'ru'));
      setTranslation(parts.join('\n\n'));
    } catch {
      setTranslateFailed('failed');
    } finally {
      setTranslating(false);
    }
  }

  return (
    <li className={outbound ? 'chat-bubble-row outbound' : 'chat-bubble-row inbound'}>
      <div className={problem ? 'chat-bubble email failed' : 'chat-bubble email'}>
        {entry.subject ? <div className="chat-email-subject">{entry.subject}</div> : null}
        {entry.body ? (
          <div className={long && !expanded ? 'chat-text email-text folded' : 'chat-text email-text'}>{entry.body}</div>
        ) : <div className="chat-text muted">{copy.bodyNotLoaded}</div>}
        {long ? (
          <button type="button" className="link-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? copy.collapse : copy.expand}
          </button>
        ) : null}
        {translation ? (
          <div className="chat-translation">
            <span className="chat-translation-label">{copy.translationLabel}</span>
            <div className="chat-text">{translation}</div>
          </div>
        ) : null}
        <div className="chat-meta">
          <time dateTime={entry.at} title={formatDateTime(entry.at, language)}>{clockTime(entry.at, language)}</time>
          {state ? (
            <span className={`chat-email-state ${emailStateTone(state)}`}>
              {emailStateLabel(state, language, entry.crm?.provider)}
            </span>
          ) : outbound ? <span className="chat-email-state muted">{copy.fromMailbox}</span> : null}
        </div>
      </div>
      {!outbound && entry.body && clientId && translationAvailable ? (
        <div className="chat-bubble-actions">
          {translation ? (
            <button type="button" className="link-button" onClick={() => setTranslation(null)}>{copy.hideTranslation}</button>
          ) : (
            <button type="button" className="link-button" disabled={translating} onClick={() => { void translate(); }}>
              {translating ? copy.translating : copy.translate}
            </button>
          )}
          {translateFailed ? <span className="chat-note warn">{translateFailed === 'too_long' ? copy.translateTooLong : copy.translateFailed}</span> : null}
        </div>
      ) : null}
    </li>
  );
}

function EmailComposer({ language, defaultSubject, clientId, busy, sends, onSubmit }: {
  language: Language;
  defaultSubject: string;
  clientId: string | null;
  busy: boolean;
  /** True when this operator may send: the letter is queued at once. */
  sends: boolean;
  onSubmit: (subject: string, body: string) => Promise<boolean>;
}) {
  const api = useApi();
  const copy = COPY[language];
  const { data: translationAvailable } = useAsync<boolean>(() => api.messageTranslationAvailable(), [api]);
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState('');
  // What the composer holds now, for answers that arrive after an edit.
  const liveBody = useRef(body);
  liveBody.current = body;
  const [original, setOriginal] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateFailed, setTranslateFailed] = useState(false);

  async function toEnglish() {
    if (!clientId || !body.trim()) return;
    setTranslating(true);
    setTranslateFailed(false);
    try {
      const translated = await api.translateMessage({ clientId }, body, 'en');
      // The operator kept typing: their newer text wins.
      if (liveBody.current !== body) return;
      setOriginal(body);
      setBody(translated);
    } catch {
      setTranslateFailed(true);
    } finally {
      setTranslating(false);
    }
  }

  return (
    <form
      className="chat-composer chat-composer-email"
      onSubmit={(event) => {
        event.preventDefault();
        if (!subject.trim() || !body.trim()) return;
        void onSubmit(subject.trim(), body.trim()).then((ok) => {
          if (ok) { setBody(''); setOriginal(null); }
        });
      }}
    >
      <label htmlFor="email-subject" className="visually-hidden">{copy.subject}</label>
      <input
        id="email-subject"
        className="chat-subject-input"
        value={subject}
        maxLength={200}
        placeholder={copy.subject}
        disabled={busy}
        onChange={(event) => setSubject(event.target.value)}
      />
      {original !== null ? (
        <p className="chat-note" role="status">
          {copy.replyTranslated}{' '}
          <button type="button" className="link-button" onClick={() => { setBody(original); setOriginal(null); }}>{copy.restoreOriginal}</button>
        </p>
      ) : null}
      {translateFailed ? <p className="chat-note warn" role="status">{copy.translateFailed}</p> : null}
      {clientId && translationAvailable ? (
        <div className="chat-tools">
          <button type="button" className="chat-tool" aria-label={copy.translateReplyFull}
            disabled={busy || translating || !body.trim()} onClick={() => { void toEnglish(); }}>
            <TranslateIcon /> {translating ? copy.translating : copy.translateReply}
          </button>
        </div>
      ) : null}
      <div className="chat-input-row">
        <label htmlFor="email-reply" className="visually-hidden">{copy.reply}</label>
        <textarea
          id="email-reply"
          rows={2}
          value={body}
          maxLength={10000}
          disabled={busy}
          placeholder={copy.replyPlaceholder}
          onFocus={() => document.documentElement.classList.add('chat-composing')}
          onBlur={() => document.documentElement.classList.remove('chat-composing')}
          onChange={(event) => {
            setBody(event.target.value);
            const node = event.target;
            node.style.height = 'auto';
            node.style.height = `${Math.min(node.scrollHeight, Math.max(140, Math.round(window.innerHeight / 3)))}px`;
          }}
        />
        <div className="chat-compose-actions">
          <button type="submit" className="chat-send primary" disabled={busy || !subject.trim() || !body.trim()}>
            <span>{sends ? copy.send : copy.createDraft}</span>
          </button>
        </div>
      </div>
      {sends ? null : <p className="chat-window-note">{copy.draftHint}</p>}
    </form>
  );
}

function splitKey(key: string): ['enquiry' | 'client' | 'message', string, string?] {
  const scoped = /^client-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-artist-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(key);
  if (scoped) return ['client', scoped[1], scoped[2]];
  if (key.startsWith('enquiry-')) return ['enquiry', key.slice('enquiry-'.length)];
  if (key.startsWith('client-')) return ['client', key.slice('client-'.length)];
  return ['message', key.replace(/^message-/, '')];
}

const COPY = {
  en: {
    email: 'Email',
    conversation: 'Email conversation',
    moreActions: 'More actions',
    expand: 'Show full letter',
    collapse: 'Fold letter',
    bodyNotLoaded: 'Text is not stored for this message.',
    fromMailbox: 'From the mailbox',
    translate: 'Translate to Russian',
    translating: 'Translating…',
    translationLabel: 'Translation',
    hideTranslation: 'Hide translation',
    translateFailed: 'Translation is unavailable right now.',
    translateTooLong: 'This letter is too long to translate here (over 16,000 characters).',
    translateReply: 'To English',
    translateReplyFull: 'Translate my reply to English',
    replyTranslated: 'Translated to English. Check it before saving.',
    restoreOriginal: 'Restore my text',
    subject: 'Subject',
    reply: 'Reply',
    replyPlaceholder: 'Write a letter…',
    createDraft: 'Save draft',
    send: 'Send',
    sent: 'Letter queued for sending.',
    sendFailed: 'The letter was saved as a draft but not sent.',
    cancel: 'Cancel',
    draftHint: 'This saves a draft. It is checked and approved above before anything is sent.',
    draftCreated: 'Draft saved. Check and approve it to send.',
    draftFailed: 'Could not save that draft.',
    composeNeedsEnquiry: 'A new letter can be written once this conversation is linked to an enquiry or project.',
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
    sendBoundary: 'Letters from the mailbox are read-only here. Send queues your letter through the protected CRM outbox.',
    draftBoundary: 'Mailbox letters are read-only here. Sending goes only through draft approval and the protected CRM outbox.',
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
    conversation: 'Переписка по почте',
    moreActions: 'Ещё действия',
    expand: 'Показать письмо целиком',
    collapse: 'Свернуть письмо',
    bodyNotLoaded: 'Текст этого письма не сохранён.',
    fromMailbox: 'Из почтового ящика',
    translate: 'Перевести на русский',
    translating: 'Переводим…',
    translationLabel: 'Перевод',
    hideTranslation: 'Скрыть перевод',
    translateFailed: 'Перевод сейчас недоступен.',
    translateTooLong: 'Письмо слишком длинное для перевода здесь (больше 16 000 символов).',
    translateReply: 'На английский',
    translateReplyFull: 'Перевести мой ответ на английский',
    replyTranslated: 'Переведено на английский. Проверь перед сохранением.',
    restoreOriginal: 'Вернуть мой текст',
    subject: 'Тема',
    reply: 'Ответ',
    replyPlaceholder: 'Напиши письмо…',
    createDraft: 'Сохранить черновик',
    send: 'Отправить',
    sent: 'Письмо поставлено в очередь отправки.',
    sendFailed: 'Письмо сохранено черновиком, но не отправлено.',
    cancel: 'Отмена',
    draftHint: 'Сохраняется черновик. Перед отправкой его нужно проверить и утвердить выше.',
    draftCreated: 'Черновик сохранён. Проверь и утверди его для отправки.',
    draftFailed: 'Не удалось сохранить черновик.',
    composeNeedsEnquiry: 'Новое письмо можно написать, когда переписка связана с заявкой или проектом.',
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
    sendBoundary: 'Письма из почты здесь только читаются. «Отправить» ставит твоё письмо в защищённую очередь CRM.',
    draftBoundary: 'Письма из почты здесь только читаются. Отправка идёт только через утверждение черновика и защищённую очередь CRM.',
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
