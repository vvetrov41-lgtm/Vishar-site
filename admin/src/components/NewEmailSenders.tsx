import { useState, type FormEvent } from 'react';
import { useArtistScope } from '../lib/artist-scope';
import type { GmailNewSender, GmailNewSenders } from '../lib/email-api';
import { formatDate } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import type { ManualEnquiryRequest, ManualEnquiryResult } from '../lib/manual-intake-api';
import { can } from '../lib/permissions';
import { useApi, useSession } from '../lib/session';

const copy = {
  en: {
    title: 'Email from new people', chooseArtist: 'Choose an artist to check new email senders.',
    loading: 'Checking Gmail…', failed: 'Gmail could not be checked, so this list is unknown.',
    off: 'Checking new senders is switched off.', noRoute: 'This mailbox has no verified studio address, so the CRM does not scan it.',
    reconnect: 'Gmail needs to be reconnected for this artist.', forbidden: 'Your account cannot read this mailbox.',
    retry: 'Retry', older: 'Check older mail', empty: 'No unknown senders in the mail checked so far.',
    hint: 'Only Inbox mail from the last 30 days with the studio address in To or Cc. Blind copies, other forwards, archived and older mail are not shown. Nothing is saved until you create an enquiry. The CRM does not copy the email text or attachments: read the original and write the request yourself.',
    original: 'Open the email in Gmail', hidden: 'bulk messages hidden; they are still in Gmail.',
    unread: 'messages could not be read; the list is incomplete.',
    start: 'Create enquiry', name: 'Name', idea: 'Request', confirm: 'Confirm enquiry', cancel: 'Cancel',
    saving: 'Creating…', created: 'Enquiry created:', messages: 'messages',
  },
  ru: {
    title: 'Письма от новых людей', chooseArtist: 'Выбери мастера, чтобы проверить новых отправителей.',
    loading: 'Проверяю Gmail…', failed: 'Gmail проверить не удалось, список неизвестен.',
    off: 'Проверка новых отправителей пока выключена.', noRoute: 'У этого ящика нет подтверждённого студийного адреса, поэтому CRM его не просматривает.',
    reconnect: 'Для этого мастера нужно переподключить Gmail.', forbidden: 'У твоего аккаунта нет доступа к этой почте.',
    retry: 'Повторить', older: 'Проверить письма раньше', empty: 'В проверенных письмах новых отправителей нет.',
    hint: 'Только письма из «Входящих» за 30 дней, где студийный адрес стоит в «Кому» или «Копия». Скрытые копии, другие пересылки, архив и старые письма сюда не попадают. Ничего не сохраняется, пока не создашь заявку. Текст и вложения CRM не переносит: открой оригинал и впиши запрос сам.',
    original: 'Открыть письмо в Gmail', hidden: 'писем из рассылок скрыто, в Gmail они на месте.',
    unread: 'писем прочитать не удалось, список неполный.',
    start: 'Создать заявку', name: 'Имя', idea: 'Запрос', confirm: 'Подтвердить заявку', cancel: 'Отмена',
    saving: 'Создаю…', created: 'Заявка создана:', messages: 'писем',
  },
} as const;

type PanelProps = {
  artistId: string;
  language: Language;
  canCreate: boolean;
  read: (artistId: string, pageToken: string | null) => Promise<GmailNewSenders>;
  create: (request: ManualEnquiryRequest) => Promise<ManualEnquiryResult>;
};

type Draft = { email: string; key: string; name: string; idea: string };

// Mount with key={artistId}: nothing loaded for one artist survives a switch.
export function NewEmailSendersPanel({ artistId, language, canCreate, read, create }: PanelProps) {
  const text = copy[language];
  const [senders, setSenders] = useState<GmailNewSender[]>([]);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const [hidden, setHidden] = useState(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  async function load(pageToken: string | null) {
    setStatus('loading');
    setError(null);
    try {
      const page = await read(artistId, pageToken);
      setSenders((current) => [
        ...current,
        ...page.senders.filter((row) => !current.some((seen) => seen.email === row.email)),
      ]);
      setNext(page.next_page_token);
      setUnread((current) => current + page.unread);
      setHidden((current) => current + page.automated_hidden);
      setStatus('ready');
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      setError(code === 'not_found' ? text.off : code === 'studio_route_unverified' ? text.noRoute
        : code === 'gmail_reconnect_required' ? text.reconnect
        : code === 'artist_scope_denied' ? text.forbidden : text.failed);
      setStatus('idle');
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || saving || !draft.name.trim()) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await create({
        idempotencyKey: draft.key,
        artistId,
        fullName: draft.name,
        email: draft.email,
        preferredContact: 'Email',
        idea: draft.idea,
        privacyAcknowledged: false,
      });
      setSenders((current) => current.filter((row) => row.email !== draft.email));
      setCreated(result.reference_number);
      setDraft(null);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : text.failed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className="card" onToggle={(event) => {
      if (event.currentTarget.open && status === 'idle' && !error) void load(null);
    }}>
      <summary className="title">{text.title}</summary>
      <p className="meta">{text.hint}</p>
      {created ? <p className="notice" role="status">{text.created} {created}</p> : null}
      {unread > 0 ? <p className="notice warn">{unread} {text.unread}</p> : null}
      {hidden > 0 ? <p className="meta">{hidden} {text.hidden}</p> : null}
      <ul className="list">
        {senders.map((sender) => (
          <li className="card" key={sender.email}>
            <p className="title">{sender.name ?? sender.email}</p>
            <p className="meta">
              {sender.email}
              {sender.received_at ? ` · ${formatDate(sender.received_at, language)}` : ''}
              {sender.message_count > 1 ? ` · ${sender.message_count} ${text.messages}` : ''}
            </p>
            <p>{sender.subject}</p>
            {sender.original_url.startsWith('https://mail.google.com/') ? (
              <p><a href={sender.original_url} target="_blank" rel="noopener noreferrer">{text.original}</a></p>
            ) : null}
            {draft?.email === sender.email ? (
              <form onSubmit={(event) => void submit(event)}>
                <label>{text.name}
                  <input value={draft.name} required
                    onChange={(event) => setDraft({ ...draft, name: event.target.value, key: crypto.randomUUID() })} />
                </label>
                <label>{text.idea}
                  <textarea value={draft.idea}
                    onChange={(event) => setDraft({ ...draft, idea: event.target.value, key: crypto.randomUUID() })} />
                </label>
                {saveError ? <p className="notice warn" role="alert">{saveError}</p> : null}
                <button type="submit" disabled={saving}>{saving ? text.saving : text.confirm}</button>
                <button type="button" className="link-button" disabled={saving}
                  onClick={() => setDraft(null)}>{text.cancel}</button>
              </form>
            ) : canCreate ? (
              <button type="button" disabled={saving} onClick={() => {
                setSaveError(null);
                setDraft({ email: sender.email, key: crypto.randomUUID(), name: sender.name ?? '', idea: sender.subject });
              }}>{text.start}</button>
            ) : null}
          </li>
        ))}
      </ul>
      {status === 'loading' ? <p role="status" className="meta">{text.loading}</p> : null}
      {error ? (
        <p className="notice warn" role="alert">
          {error} <button type="button" className="link-button" onClick={() => void load(next)}>{text.retry}</button>
        </p>
      ) : null}
      {status === 'ready' && senders.length === 0 && unread === 0 ? <p>{text.empty}</p> : null}
      {status === 'ready' && next ? (
        <button type="button" className="link-button" onClick={() => void load(next)}>{text.older}</button>
      ) : null}
    </details>
  );
}

export function NewEmailSenders() {
  const api = useApi();
  const { profile } = useSession();
  const { language } = useLanguage();
  const { selectedArtistId } = useArtistScope();
  if (!selectedArtistId) return <p className="meta">{copy[language].chooseArtist}</p>;
  return (
    <NewEmailSendersPanel
      key={selectedArtistId}
      artistId={selectedArtistId}
      language={language}
      canCreate={can(profile?.role, 'createEnquiry')}
      read={api.listGmailNewSenders}
      create={api.createManualEnquiry}
    />
  );
}
