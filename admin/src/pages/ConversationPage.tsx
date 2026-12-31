// One conversation: history, reply, and the decisions an operator makes about
// an unknown sender.
//
// The screen is built around a deliberate product rule. An inbound direct
// message is not an enquiry. Instagram traffic is greetings, reactions, spam
// and ordinary chat with existing clients as well as real tattoo enquiries, so
// nothing is promoted automatically. An unknown sender arrives as an unmatched
// conversation and stays that way until someone decides what it is.
//
// Nothing on this screen sends an artist, a provider account or a recipient to
// the server. Every action names the conversation and lets the database
// resolve the rest.

import { InboxSplit } from '../components/InboxSplit';
import { InboxList } from './InboxPage';
import { useBlockingLoad } from '../lib/detail-loading';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { captureEvent } from '../lib/product-analytics';
import './Inbox.css';
import { reveal, scrollWindowTo, scrollWindowToEnd, useChatChrome } from '../lib/use-chat-chrome';
import { useAsync } from '../components/AsyncData';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { Link, useRouter } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import type { OutgoingReviewIssue } from '../lib/outgoing-review-api';
import { ReplyDraftError, type ReplyDraftFailure } from '../lib/reply-draft-api';
import { ClientContextStrip } from '../components/ClientContextStrip';
import { ChatPhotoReference, chatPhotoReferencesEnabled, type ReferenceTarget } from '../components/ChatPhotoReference';
import { ConversationOperatorState } from '../components/ConversationOperatorState';
import { AiReplyHint, aiReplyHintEnabled } from '../components/AiReplyHint';
import { can, canAccess } from '../lib/permissions';
import { useDebouncedValue } from '../lib/use-debounced-value';
import {
  compareMessages,
  participantLabel,
  type ConversationDetail,
  type ConversationMessage,
  type LinkSuggestion,
} from '../lib/communications-api';
import type { Client } from '../lib/types';
import {
  Avatar, ChannelIcon, ChatBackLink, DeliveryIcon, DownIcon, MoreIcon, SendIcon, SparkIcon, TranslateIcon,
} from '../components/MessengerIcons';
import {
  DELIVERY_LABEL,
  EVENT_TYPES,
  attachmentChips,
  attachmentLabel,
  avatarHue,
  avatarInitials,
  clockTime,
  dayKey,
  dayLabel,
  messageDelivery,
} from '../lib/messenger';
import { MessagePhoto } from '../components/MessagePhoto';
import { MessageAudio } from '../components/MessageAudio';
import { TransferProofBadge } from '../components/TransferProofBadge';
import { TransferProofsSection } from '../components/TransferProofsSection';

const COPY = {
  en: {
    back: 'Back to Communications',
    loading: 'Loading conversation…',
    notFound: 'Conversation not found',
    notFoundHint: 'It may belong to another artist, or it may have been removed.',
    unknownSender: 'Unknown sender',
    unmatchedTitle: 'This sender is not linked to a client',
    unmatchedHint:
      'Nothing was created automatically. Link an existing client, create a new one, or turn this into an enquiry when it really is one.',
    linkExisting: 'Link an existing client',
    suggestionPhone: 'Looks like {name}: the same phone number is on their record.',
    suggestionInstagram: 'Looks like {name}: the same Instagram handle is on their record.',
    linkSuggested: 'Link to {name}',
    searchClients: 'Search clients by name',
    noClientMatches: 'No matching clients',
    link: 'Link',
    createClient: 'Create a client',
    createClientHint:
      'A direct message carries no verified email or phone, so only what you enter is stored.',
    fullName: 'Full name',
    email: 'Email',
    phone: 'Phone',
    instagram: 'Instagram handle',
    create: 'Create',
    createEnquiry: 'Create an enquiry',
    submitEnquiry: 'Create the enquiry',
    createEnquiryHint:
      'Creates an enquiry linked to this conversation. Email is optional when phone, Instagram, or the linked client provides a contact route.',
    projectType: 'Project type',
    idea: 'Idea',
    privacy: 'The client acknowledged the current privacy notice',
    linkedTo: 'Linked client',
    openClient: 'Open client',
    openEnquiry: 'Open enquiry',
    history: 'History',
    noMessages: 'No messages in this conversation yet',
    reply: 'Reply',
    replyPlaceholder: 'Write a reply…',
    send: 'Send',
    sending: 'Sending…',
    reviewing: 'Checking…',
    reviewFirst: 'Check before sending',
    reviewClean: 'AI found no obvious contradiction. Confirm the details yourself before sending.',
    reviewWarnings: 'AI found items worth checking. Edit the text or send manually if you are sure.',
    reviewUnavailable: 'AI check is unavailable. Check the details yourself before sending.',
    sendAnyway: 'Send anyway',
    earlierFailed: 'The earlier attempt reached the queue but was not delivered. Check the thread, then send again if you still want to.',
    suggestReply: 'Suggest reply',
    suggesting: 'Writing a draft…',
    draftNotice: 'Draft from your past replies. Read and edit it before sending: nothing is sent until you press Send.',
    draftWindowClosed: 'The WhatsApp 24-hour window is closed, so no draft was written. A reply now would fail.',
    draftNothing: 'There is no client message to answer yet.',
    draftDenied: 'You cannot get drafts for this conversation.',
    draftUnavailable: 'A draft is unavailable right now. Write the reply yourself.',
    archived: 'Archived',
    archive: 'Archive',
    unarchive: 'Move back to the inbox',
    archivedNotice: 'This conversation is archived. Move it back to reply.',
    readOnlyNotice: 'You can read this conversation but not reply to it.',
    windowShort: 'When replies can be delivered',
    windowNotice:
      'A reply is only delivered inside the provider messaging window. If the window has closed, the message is marked failed and no workaround is attempted.',
    queued: 'Queued',
    failed: 'Failed',
    attachment: 'Attachment',
    sentFromApp: 'Sent from the app',
    markRead: 'Mark as read',
    moreActions: 'More actions',
    clientCard: 'Client card',
    loadEarlier: 'Load earlier messages',
    loadingEarlier: 'Loading…',
    newMessages: 'New messages',
    jumpToLatest: 'Jump to the latest message',
    translate: 'Translate',
    translating: 'Translating…',
    translationLabel: 'Machine translation',
    hideTranslation: 'Hide',
    translateFailed: 'Translation is unavailable right now. The original stays above.',
    translateTooLong: 'The English version is longer than 1,000 characters. Shorten the reply and translate again.',
    translateReply: 'To English',
    translateReplyFull: 'Translate my reply to English',
    restoreOriginal: 'Restore my text',
    replyTranslated: 'Translated to English. Read it before sending: nothing is sent until you press Send.',
    reviewFirstShort: 'Check',
    sendShort: 'Send',
    sendAnywayShort: 'Send anyway',
    eventReaction: 'Reaction',
    eventEdit: 'Edited a message',
    eventRevoke: 'Deleted a message',
    mediaNotStored: 'Media is not stored in the CRM. Open it in the provider app.',
    photoAlt: 'Photo from the conversation',
    photoOpen: 'Open the photo',
    photoLoading: 'Loading the photo',
    photoFailed: 'The photo could not be loaded.',
    photoPending: 'Photo is loading…',
    photoClose: 'Close',
    transcriptLabel: 'Transcript',
    audioOpen: 'Open original voice note',
    audioPending: 'Saving voice note…',
    audioFailed: 'Voice note unavailable',
    audioTranscriptPending: 'Transcript pending or unavailable',
    deliveryError: 'Not delivered',
    you: 'You',
  },
  ru: {
    back: 'К списку сообщений',
    loading: 'Загружаем диалог…',
    notFound: 'Диалог не найден',
    notFoundHint: 'Возможно, он принадлежит другому мастеру или был удалён.',
    unknownSender: 'Неизвестный отправитель',
    unmatchedTitle: 'Отправитель не связан с клиентом',
    unmatchedHint:
      'Ничего не создано автоматически. Свяжите с существующим клиентом, создайте нового или оформите заявку, если это действительно заявка.',
    linkExisting: 'Связать с существующим клиентом',
    suggestionPhone: 'Похоже, это {name}: у клиента в карточке тот же номер телефона.',
    suggestionInstagram: 'Похоже, это {name}: у клиента в карточке тот же Instagram.',
    linkSuggested: 'Связать с {name}',
    searchClients: 'Поиск клиента по имени',
    noClientMatches: 'Совпадений нет',
    link: 'Связать',
    createClient: 'Создать клиента',
    createClientHint:
      'В личных сообщениях нет подтверждённого email или телефона, поэтому сохраняется только то, что вы введёте.',
    fullName: 'Имя',
    email: 'Email',
    phone: 'Телефон',
    instagram: 'Instagram',
    create: 'Создать',
    createEnquiry: 'Создать заявку',
    submitEnquiry: 'Создать заявку сейчас',
    createEnquiryHint:
      'Создаёт заявку, привязанную к этому диалогу. Email необязателен, если есть телефон, Instagram или привязанный клиент.',
    projectType: 'Тип работы',
    idea: 'Идея',
    privacy: 'Клиент подтвердил текущую политику конфиденциальности',
    linkedTo: 'Клиент',
    openClient: 'Открыть клиента',
    openEnquiry: 'Открыть заявку',
    history: 'История',
    noMessages: 'Сообщений в этом диалоге пока нет',
    reply: 'Ответ',
    replyPlaceholder: 'Написать ответ…',
    send: 'Отправить',
    sending: 'Отправляем…',
    reviewing: 'Проверяем…',
    reviewFirst: 'Проверить перед отправкой',
    reviewClean: 'AI не нашёл явных противоречий. Проверь детали самостоятельно перед отправкой.',
    reviewWarnings: 'AI нашёл спорные моменты. Исправь текст или отправь вручную, если всё верно.',
    reviewUnavailable: 'Проверка AI недоступна. Проверь детали самостоятельно перед отправкой.',
    sendAnyway: 'Всё равно отправить',
    earlierFailed: 'Предыдущая попытка попала в очередь, но не доставлена. Проверь переписку и отправь ещё раз, если нужно.',
    suggestReply: 'Предложить ответ',
    suggesting: 'Пишем черновик…',
    draftNotice: 'Черновик по твоим прошлым ответам. Прочитай и поправь его: ничего не уйдёт, пока ты не нажмёшь «Отправить».',
    draftWindowClosed: 'Окно WhatsApp 24 часа закрыто, поэтому черновик не написан. Ответ сейчас не дойдёт.',
    draftNothing: 'Пока нет сообщения клиента, на которое нужно ответить.',
    draftDenied: 'Для этого диалога черновики недоступны.',
    draftUnavailable: 'Черновик сейчас недоступен. Напиши ответ сам.',
    archived: 'В архиве',
    archive: 'В архив',
    unarchive: 'Вернуть в список',
    archivedNotice: 'Диалог в архиве. Верните его в список, чтобы ответить.',
    readOnlyNotice: 'Вы можете читать этот диалог, но не отвечать в нём.',
    windowShort: 'Когда ответ можно доставить',
    windowNotice:
      'Ответ доставляется только внутри окна сообщений провайдера. Если окно закрыто, сообщение будет помечено как неудачное — обход правил не выполняется.',
    queued: 'В очереди',
    failed: 'Ошибка',
    attachment: 'Вложение',
    sentFromApp: 'Отправлено из приложения',
    markRead: 'Отметить прочитанным',
    moreActions: 'Ещё',
    clientCard: 'Карточка клиента',
    loadEarlier: 'Показать более ранние сообщения',
    loadingEarlier: 'Загружаем…',
    newMessages: 'Новые сообщения',
    jumpToLatest: 'К последнему сообщению',
    translate: 'Перевести',
    translating: 'Переводим…',
    translationLabel: 'Машинный перевод',
    hideTranslation: 'Скрыть',
    translateFailed: 'Перевод сейчас недоступен. Оригинал остаётся выше.',
    translateTooLong: 'Английский вариант длиннее 1000 символов. Сократи ответ и переведи снова.',
    translateReply: 'На английский',
    translateReplyFull: 'Перевести мой ответ на английский',
    restoreOriginal: 'Вернуть мой текст',
    replyTranslated: 'Переведено на английский. Прочитай перед отправкой: ничего не уйдёт, пока ты не нажмёшь «Отправить».',
    reviewFirstShort: 'Проверить',
    sendShort: 'Отправить',
    sendAnywayShort: 'Всё равно',
    eventReaction: 'Реакция',
    eventEdit: 'Сообщение изменено',
    eventRevoke: 'Сообщение удалено',
    mediaNotStored: 'Медиа не хранится в CRM. Открой его в приложении провайдера.',
    photoAlt: 'Фото из переписки',
    photoOpen: 'Открыть фото',
    photoLoading: 'Фото загружается',
    photoFailed: 'Не получилось загрузить фото.',
    photoPending: 'Фото загружается…',
    photoClose: 'Закрыть',
    transcriptLabel: 'Расшифровка',
    audioOpen: 'Открыть оригинал голосового',
    audioPending: 'Сохраняем голосовое…',
    audioFailed: 'Голосовое недоступно',
    audioTranscriptPending: 'Расшифровка ожидается или недоступна',
    deliveryError: 'Не доставлено',
    you: 'Вы',
  },
} as const;

type Panel = 'none' | 'link' | 'client' | 'enquiry';

export function ConversationPage(props: { conversationId: string }) {
  return <InboxSplit list={<InboxList />}><ConversationView {...props} /></InboxSplit>;
}

function ConversationView({ conversationId }: { conversationId: string }) {
  const api = useApi();
  const { profile, memberships } = useSession();
  const { language } = useLanguage();
  const { navigate } = useRouter();
  const copy = COPY[language];
  const mayReply = can(profile?.role, 'editEnquiry');

  const [panel, setPanel] = useState<Panel>('none');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [body, setBody] = useState('');
  // Request ids of replies the server has not answered, by their exact text.
  // It replays a repeated id instead of queueing a second copy, so a retry of
  // the same words must carry the same one. Edited words are a new reply.
  const unanswered = useRef(new Map<string, string>());
  // What the composer holds now, for answers that arrive after an edit.
  const liveComposer = useRef({ body, conversationId });
  liveComposer.current = { body, conversationId };
  const [review, setReview] = useState<{ target: string; body: string; issues: OutgoingReviewIssue[]; unavailable: boolean } | null>(null);
  // The draft only fills the textarea. Sending stays the existing two-step
  // review-then-send path, so a draft is never sent without the artist.
  const [drafting, setDrafting] = useState(false);
  const [draftState, setDraftState] = useState<{ target: string; outcome: 'filled' | ReplyDraftFailure } | null>(null);
  // A translated reply replaces the composer text; the artist's own words are
  // kept so one tap restores them.
  const [replyOriginal, setReplyOriginal] = useState<string | null>(null);
  const [replyTranslating, setReplyTranslating] = useState(false);
  const [replyTranslateError, setReplyTranslateError] = useState<false | 'failed' | 'too_long'>(false);
  const { data: draftsAvailable } = useAsync<boolean>(
    () => (mayReply ? api.replyDraftsAvailable() : Promise.resolve(false)),
    [api, mayReply],
  );
  const { data: translationAvailable } = useAsync<boolean>(
    () => api.messageTranslationAvailable(),
    [api],
  );
  const { data: attention, reload: reloadAttention } = useAsync(
    () => (draftsAvailable ? api.getConversationAttention(conversationId) : Promise.resolve(null)),
    [api, conversationId, draftsAvailable],
  );

  const {
    data: conversation, loading, error, reload,
  } = useAsync<ConversationDetail | null>(
    () => api.getConversation(conversationId),
    [api, conversationId],
  );

  // Asked only for an unknown sender; a failure simply shows no suggestion.
  const { data: suggestion } = useAsync<LinkSuggestion | null>(
    () => (conversation && conversation.link_state === 'unmatched'
      ? api.getLinkSuggestion(conversationId)
      : Promise.resolve(null)),
    [api, conversationId, conversation?.link_state],
  );

  useChatChrome();
  const history = useMessageHistory(conversationId);
  const messages = history.messages;

  // Opening a conversation is what marks it read. Doing it on render rather
  // than behind a button keeps the unread count honest without an extra tap.
  useEffect(() => {
    if (!conversation || !mayReply) return;
    void api.markRead(conversationId).catch(() => {
      // A failed read mark is cosmetic; the conversation is still readable.
    });
  }, [api, conversation, conversationId, mayReply]);

  // New inbound messages that the operator actually scrolls onto while the
  // conversation is open are read too; ones still below the fold stay unread.
  const markSeen = useCallback(() => {
    if (!mayReply) return;
    void api.markRead(conversationId).catch(() => undefined);
  }, [api, conversationId, mayReply]);

  // The header names the client when one is linked; the read is the same
  // RLS-scoped client read the context strip makes.
  const { data: linkedClient } = useAsync(
    () => (conversation?.client_id ? api.getClient(conversation.client_id).catch(() => null) : Promise.resolve(null)),
    [api, conversation?.client_id],
  );
  const label = useMemo(
    () => (conversation
      ? participantLabel(
        { ...conversation, client_name: linkedClient?.full_name ?? null },
        copy.unknownSender,
      )
      : copy.unknownSender),
    [conversation, copy.unknownSender, linkedClient],
  );

  const run = useCallback(async (action: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await action();
      setPanel('none');
      reload();
      history.refreshLatest();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }, [reload, history]);

  // The read boundary as it was when the conversation opened, before this
  // visit marked it read: everything inbound after it is "new".
  const unreadBoundary = useRef<{ id: string; at: string | null } | null>(null);
  if (conversation && unreadBoundary.current?.id !== conversationId) {
    const unread = conversation.last_inbound_at
      && (!conversation.operator_read_at || conversation.operator_read_at < conversation.last_inbound_at);
    unreadBoundary.current = { id: conversationId, at: unread ? (conversation.operator_read_at ?? '') : null };
  }
  const firstUnreadId = useMemo(() => {
    const boundary = unreadBoundary.current?.at;
    if (boundary === null || boundary === undefined) return null;
    const first = messages.find((message) => message.direction === 'inbound'
      && !EVENT_TYPES.has(message.message_type)
      && (!boundary || message.created_at > boundary));
    return first?.id ?? null;
  }, [messages, conversation]);

  const blockingLoad = useBlockingLoad(loading, conversation != null, conversationId);
  if (blockingLoad) return <LoadingState label={copy.loading} />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!conversation) {
    return <EmptyState title={copy.notFound} hint={copy.notFoundHint} />;
  }

  const archived = conversation.state === 'archived';
  // Read here, where `conversation` is already narrowed, so the reply handler
  // closes over a plain channel value rather than the whole record.
  const replyChannel = conversation.channel;
  const { client_id: hintClientId, artist_id: hintArtistId } = conversation;
  const canSend = mayReply && !archived;
  const linked = conversation.client_id !== null || conversation.enquiry_id !== null;
  // Not offered in personal chats or while the attention read is unknown. The
  // personal mark applies only while nothing is linked, as in the database.
  const canSuggest = canSend && draftsAvailable === true
    && attention != null && (attention.not_crm_at == null || linked);
  const reviewed = review && review.target === conversationId && review.body === body.trim();

  async function suggest() {
    setDrafting(true);
    setActionError(null);
    try {
      const draft = await api.suggestReply(conversationId);
      setBody(draft.slice(0, 1000));
      setReview(null);
      setReplyOriginal(null);
      setDraftState({ target: conversationId, outcome: 'filled' });
    } catch (cause) {
      const reason: ReplyDraftFailure = cause instanceof ReplyDraftError ? cause.reason : 'unavailable';
      setDraftState({ target: conversationId, outcome: reason });
    } finally {
      setDrafting(false);
    }
  }
  const draftMessage = draftState && draftState.target === conversationId
    ? {
      filled: copy.draftNotice,
      window_closed: copy.draftWindowClosed,
      nothing_to_answer: copy.draftNothing,
      access_denied: copy.draftDenied,
      unavailable: copy.draftUnavailable,
    }[draftState.outcome]
    : null;

  async function translateReply() {
    const text = body.trim();
    if (!text) return;
    setReplyTranslating(true);
    setReplyTranslateError(false);
    try {
      const translated = await api.translateMessage({ conversationId }, text, 'en');
      // The operator kept typing or moved on: their newer text wins.
      if (liveComposer.current.body !== body || liveComposer.current.conversationId !== conversationId) return;
      // Never cut a translation to fit: a lost tail can drop a date or price.
      if (translated.length > 1000) {
        setReplyTranslateError('too_long');
        return;
      }
      setReplyOriginal(body);
      setBody(translated);
      setReview(null);
    } catch {
      setReplyTranslateError('failed');
    } finally {
      setReplyTranslating(false);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    const text = body.trim();
    if (!text) return;
    // This first click only asks for a read-only AI review. The second click
    // is the artist's independent action to queue the unchanged message.
    if (!review || review.target !== conversationId || review.body !== text) {
      setBusy(true);
      setActionError(null);
      try {
        const result = await api.reviewOutgoingMessage({ conversationId, body: text });
        setReview({ target: conversationId, body: text, issues: result.issues, unavailable: false });
      } catch {
        // Never call a failed AI check a success. Allow an explicit manual
        // override rather than blocking urgent client replies indefinitely.
        setReview({ target: conversationId, body: text, issues: [], unavailable: true });
      } finally { setBusy(false); }
      return;
    }
    setBusy(true);
    setActionError(null);
    const requestId = unanswered.current.get(text) ?? crypto.randomUUID();
    unanswered.current.set(text, requestId);
    try {
      const result = await api.sendReply(conversationId, text, requestId) as
        { replayed?: boolean; status?: string } | null;
      // The earlier attempt was queued and then failed: sending these words
      // again is the operator's call, and it needs a request of its own.
      if (result?.replayed && result.status === 'failed') {
        unanswered.current.delete(text);
        setActionError(copy.earlierFailed);
        // The thread only, so the composer keeps the words to send again.
        history.refreshLatest({ stickToBottom: true });
        return;
      }
      // Only these words are answered. Another reply may still be waiting.
      unanswered.current.delete(text);
      // Channel and outcome only. The reply text, the conversation id and the
      // recipient are never analytics data.
      captureEvent('crm_conversation_reply_outcome', {
        channel: replyChannel,
        outcome: 'queued',
      });
      setBody('');
      setReview(null);
      setReplyOriginal(null);
      setDraftState(null);
      history.refreshLatest({ stickToBottom: true });
      reload();
    } catch (cause) {
      captureEvent('crm_conversation_reply_outcome', {
        channel: replyChannel,
        outcome: 'failed',
      });
      setActionError(cause instanceof Error ? cause.message : 'That did not work.');
      // It may be queued all the same: show the thread as the server has it.
      // Only the thread; a failed page reload would take the composer away.
      history.refreshLatest({ stickToBottom: true });
    } finally {
      setBusy(false);
    }
  }

  const sendLabel = busy ? (review ? copy.sending : copy.reviewing)
    : reviewed ? (review!.unavailable || review!.issues.length ? copy.sendAnyway : copy.send)
      : copy.reviewFirst;
  const sendShort = busy ? (review ? copy.sending : copy.reviewing)
    : reviewed ? (review!.unavailable || review!.issues.length ? copy.sendAnywayShort : copy.sendShort)
      : copy.reviewFirstShort;

  return (
    <div className="chat">
      <header className="chat-head">
        <ChatBackLink to="/inbox" label={copy.back} />
        <Avatar label={label} hue={avatarHue(label)} initials={avatarInitials(label)} />
        <div className="chat-head-title">
          <h2 className="chat-name">{label}</h2>
          <span className="chat-sub">
            <ChannelIcon channel={conversation.channel} />
            {conversation.channel === 'instagram' ? 'Instagram' : 'WhatsApp'}
            {archived ? <span className="msg-flag muted">{copy.archived}</span> : null}
          </span>
        </div>
        {conversation.client_id ? (
          <Link to={`/clients/${conversation.client_id}`} className="chat-icon-button" ariaLabel={copy.clientCard}>
            <PersonIcon />
          </Link>
        ) : null}
        {mayReply || conversation.enquiry_id ? (
          <details className="chat-menu">
            <summary className="chat-icon-button" aria-label={copy.moreActions}><MoreIcon /></summary>
            <div className="chat-menu-sheet" role="menu">
              {conversation.client_id ? (
                <Link to={`/clients/${conversation.client_id}`} className="chat-menu-item">{copy.openClient}</Link>
              ) : null}
              {conversation.enquiry_id ? (
                <Link to={`/enquiries/${conversation.enquiry_id}`} className="chat-menu-item">{copy.openEnquiry}</Link>
              ) : null}
              {mayReply ? (
                <button
                  type="button"
                  className="chat-menu-item"
                  disabled={busy}
                  onClick={(event) => {
                    (event.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open');
                    void run(() => api.setState(conversationId, archived ? 'open' : 'archived'));
                  }}
                >
                  {archived ? copy.unarchive : copy.archive}
                </button>
              ) : null}
            </div>
          </details>
        ) : null}
      </header>

      {/* Replying without knowing whether they are booked or have paid meant
          leaving the conversation to find out. The same facts the client
          workspace leads with are carried here, in one compact strip. */}
      {conversation.client_id ? (
        <div className="chat-context">
          <ClientContextStrip clientId={conversation.client_id} artistId={conversation.artist_id} />
        </div>
      ) : null}

      <TransferProofsSection
        conversationId={conversation.id}
        mayManage={canAccess(profile?.role, 'manageFinance', memberships.filter((m) => m.artist_id === conversation.artist_id))}
      />

      {actionError ? <p className="notice warn" role="alert">{actionError}</p> : null}

      <ConversationOperatorState
        conversationId={conversationId}
        linked={linked}
        mayAct={mayReply}
        api={api}
        onChange={reloadAttention}
        language={language}
        revision={`${messages.at(-1)?.id}:${messages.at(-1)?.status}`}
        hint={aiReplyHintEnabled() && hintClientId ? (handledOutsideCrm) => (
          <AiReplyHint
            conversationId={conversationId}
            artistId={hintArtistId}
            clientId={hintClientId}
            messages={messages}
            pulse={history.pulse}
            api={api}
            language={language}
            handledOutsideCrm={handledOutsideCrm}
          />
        ) : undefined}
      />

      {conversation.link_state === 'unmatched' && mayReply ? (
        <section className="card chat-decision">
          <h3>{copy.unmatchedTitle}</h3>
          <p className="notice">{copy.unmatchedHint}</p>
          {suggestion?.status === 'suggested' ? (
            <div className="notice conversation-link-suggestion">
              <p>
                {(suggestion.match === 'instagram' ? copy.suggestionInstagram : copy.suggestionPhone)
                  .replace('{name}', suggestion.client_name ?? '')}
              </p>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => run(() => api.linkClient(conversationId, suggestion.client_id))}
              >
                {copy.linkSuggested.replace('{name}', suggestion.client_name ?? '')}
              </button>
            </div>
          ) : null}
          <div className="actions">
            <button type="button" onClick={() => setPanel(panel === 'link' ? 'none' : 'link')}>
              {copy.linkExisting}
            </button>
            <button type="button" onClick={() => setPanel(panel === 'client' ? 'none' : 'client')}>
              {copy.createClient}
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => setPanel(panel === 'enquiry' ? 'none' : 'enquiry')}
            >
              {copy.createEnquiry}
            </button>
          </div>

          {panel === 'link' ? (
            <LinkClientPanel
              copy={copy}
              busy={busy}
              onLink={(clientId) => run(() => api.linkClient(conversationId, clientId))}
            />
          ) : null}

          {panel === 'client' ? (
            <CreateClientPanel
              copy={copy}
              busy={busy}
              defaultInstagram={
                conversation.channel === 'instagram' && conversation.external_username
                  ? `@${conversation.external_username}`
                  : ''
              }
              onCreate={(details) => run(async () => {
                // The card is usable on its own, so the operator lands on it.
                const created = await api.createClient(conversationId, details);
                navigate(`/clients/${created.client_id}`);
                return created;
              })}
            />
          ) : null}

          {panel === 'enquiry' ? (
            <CreateEnquiryPanel
              copy={copy}
              busy={busy}
              channel={conversation.channel}
              defaultName={label === copy.unknownSender ? '' : label}
              defaultInstagram={
                conversation.channel === 'instagram' && conversation.external_username
                  ? `@${conversation.external_username}`
                  : ''
              }
              onCreate={(payload) => run(async () => {
                const created: any = await api.createEnquiry(conversationId, payload);
                if (created?.enquiry_id) navigate(`/enquiries/${created.enquiry_id}`);
                return created;
              })}
            />
          ) : null}
        </section>
      ) : null}

      <section className="chat-stream" aria-label={copy.history}>
        <h3 className="visually-hidden">{copy.history}</h3>
        {history.hasEarlier ? (
          <div className="chat-earlier">
            <button type="button" disabled={history.loadingEarlier} onClick={() => { void history.loadEarlier(); }}>
              {history.loadingEarlier ? copy.loadingEarlier : copy.loadEarlier}
            </button>
          </div>
        ) : null}
        {history.loading && messages.length === 0 ? <LoadingState label={copy.loading} /> : null}
        {!history.loading && messages.length === 0 ? (
          <EmptyState title={copy.noMessages} compact />
        ) : null}
        <MessageStream
          messages={messages}
          firstUnreadId={firstUnreadId}
          copy={copy}
          language={language}
          conversationId={conversationId}
          translationAvailable={translationAvailable === true}
          referenceTarget={chatPhotoReferencesEnabled() && can(profile?.role, 'manageEnquiryFiles')
            && conversation.enquiry_id && conversation.client_id
            ? { enquiryId: conversation.enquiry_id, artistId: conversation.artist_id, clientId: conversation.client_id }
            : null}
          scrollKey={history.scrollKey}
          onLatestSeen={markSeen}
        />
      </section>

      <section className="chat-composer-wrap">
        {!mayReply ? <p className="notice">{copy.readOnlyNotice}</p> : null}
        {archived ? <p className="notice warn">{copy.archivedNotice}</p> : null}
        {canSend ? (
          <form className="chat-composer" onSubmit={(event) => { void send(event); }}>
            {draftMessage ? (
              <p className={draftState?.outcome === 'filled' ? 'chat-note' : 'chat-note warn'} role="status">{draftMessage}</p>
            ) : null}
            {replyOriginal !== null ? (
              <p className="chat-note" role="status">
                {copy.replyTranslated}{' '}
                <button type="button" className="link-button" onClick={() => { setBody(replyOriginal); setReplyOriginal(null); setReview(null); }}>
                  {copy.restoreOriginal}
                </button>
              </p>
            ) : null}
            {replyTranslateError ? <p className="chat-note warn" role="status">{replyTranslateError === 'too_long' ? copy.translateTooLong : copy.translateFailed}</p> : null}
            {reviewed ? (
              <div className={review!.unavailable || review!.issues.length ? 'chat-note warn' : 'chat-note'} role="status">
                <p>{review!.unavailable ? copy.reviewUnavailable
                  : review!.issues.length ? copy.reviewWarnings : copy.reviewClean}</p>
                {review!.issues.length > 0 ? (
                  <ul>{review!.issues.map((issue, index) => <li key={index}>{issue.message}</li>)}</ul>
                ) : null}
              </div>
            ) : null}
            {(canSuggest || translationAvailable) ? (
              <div className="chat-tools">
                {canSuggest ? (
                  <button type="button" className="chat-tool" disabled={busy || drafting} onClick={() => { void suggest(); }}>
                    <SparkIcon /> {drafting ? copy.suggesting : copy.suggestReply}
                  </button>
                ) : null}
                {translationAvailable ? (
                  <button
                    type="button"
                    className="chat-tool"
                    aria-label={copy.translateReplyFull}
                    disabled={busy || drafting || replyTranslating || !body.trim()}
                    onClick={() => { void translateReply(); }}
                  >
                    <TranslateIcon /> {replyTranslating ? copy.translating : copy.translateReply}
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="chat-input-row">
              <label htmlFor="conversation-reply" className="visually-hidden">{copy.reply}</label>
              <textarea
                id="conversation-reply"
                rows={1}
                value={body}
                maxLength={1000}
                disabled={busy || drafting}
                placeholder={copy.replyPlaceholder}
                onFocus={() => document.documentElement.classList.add('chat-composing')}
                onBlur={() => document.documentElement.classList.remove('chat-composing')}
                onChange={(event) => {
                  setBody(event.target.value);
                  setReview(null);
                  autosize(event.target);
                }}
              />
              <button
                type="submit"
                className={reviewed ? 'chat-send primary ready' : 'chat-send primary'}
                aria-label={sendLabel}
                disabled={busy || drafting || !body.trim()}
              >
                {reviewed ? <SendIcon /> : null}
                <span>{sendShort}</span>
              </button>
            </div>
            <details className="chat-window-note">
              <summary>{copy.windowShort}</summary>
              {copy.windowNotice}
            </details>
          </form>
        ) : null}
      </section>
    </div>
  );
}

/** Grow the composer with its text, up to a third of the screen. */
function autosize(node: HTMLTextAreaElement) {
  node.style.height = 'auto';
  const max = Math.max(120, Math.round(window.innerHeight / 3));
  node.style.height = `${Math.min(node.scrollHeight, max)}px`;
}

function PersonIcon() {
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20a7 7 0 0 1 14 0" />
    </svg>
  );
}

const PAGE = 60;
const POLL_MS = 12_000;

/**
 * The conversation's messages: newest page first, older pages on request,
 * and a quiet refresh of the newest page while the screen is visible so new
 * messages and delivery ticks arrive without reopening.
 */
function useMessageHistory(conversationId: string) {
  const api = useApi();
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  // Tells the stream how to place the viewport after a change.
  const [scrollKey, setScrollKey] = useState<ScrollIntent>({ kind: 'initial', n: 0 });
  // Counts the refresh ticks, whether or not the message read succeeds.
  const [pulse, setPulse] = useState(0);
  const current = useRef(conversationId);
  current.current = conversationId;
  const loaded = useRef(messages);
  loaded.current = messages;

  useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setLoading(true);
    setHasEarlier(false);
    api.listMessages(conversationId, PAGE)
      .then((rows) => {
        if (cancelled) return;
        setMessages(rows);
        setHasEarlier(rows.length === PAGE);
        setScrollKey((key) => ({ kind: 'initial', n: key.n + 1 }));
      })
      .catch(() => { if (!cancelled) setMessages([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [api, conversationId]);

  const refreshLatest = useCallback((options: { stickToBottom?: boolean } = {}) => {
    const target = conversationId;
    void api.listMessages(target, PAGE).then((rows) => {
      if (current.current !== target) return;
      const existing = loaded.current;
      const known = new Set(existing.map((message) => message.id));
      // A full newest page that shares nothing with what is on screen means
      // more arrived than one page holds (a hidden tab, failed polls). Joining
      // the two would leave an invisible hole that "earlier" can never fill,
      // so start again from the newest contiguous page.
      if (existing.length > 0 && rows.length === PAGE && !rows.some((row) => known.has(row.id))) {
        setMessages(rows);
        setHasEarlier(true);
      } else {
        // The first load failed and this poll recovered it: paging starts here.
        if (existing.length === 0) setHasEarlier(rows.length === PAGE);
        setMessages((previous) => mergeMessages(previous, rows));
      }
      setScrollKey((key) => ({ kind: options.stickToBottom ? 'bottom' : 'latest', n: key.n + 1 }));
    }).catch(() => undefined);
  }, [api, conversationId]);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      setPulse((n) => n + 1);
      refreshLatest();
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [refreshLatest]);

  const loadEarlier = useCallback(async () => {
    const oldest = messages[0];
    if (!oldest || loadingEarlier) return;
    setLoadingEarlier(true);
    const target = conversationId;
    try {
      const rows = await api.listMessages(target, PAGE, { created_at: oldest.created_at, id: oldest.id });
      // The operator opened another conversation meanwhile: this page is not its history.
      if (current.current !== target) return;
      setMessages((existing) => mergeMessages(rows, existing));
      setHasEarlier(rows.length === PAGE);
      setScrollKey((key) => ({ kind: 'prepend', n: key.n + 1 }));
    } finally {
      setLoadingEarlier(false);
    }
  }, [api, conversationId, loadingEarlier, messages]);

  return { messages, loading, hasEarlier, loadingEarlier, loadEarlier, refreshLatest, scrollKey, pulse };
}

type ScrollIntent = { kind: 'initial' | 'latest' | 'bottom' | 'prepend'; n: number };

/** Merge by id; a newer copy of a message (a fresh delivery state) wins. */
function mergeMessages(first: ConversationMessage[], second: ConversationMessage[]): ConversationMessage[] {
  const byId = new Map<string, ConversationMessage>();
  for (const message of first) byId.set(message.id, message);
  for (const message of second) byId.set(message.id, message);
  return [...byId.values()].sort(compareMessages);
}

function MessageStream({
  messages, firstUnreadId, copy, language, conversationId, translationAvailable, referenceTarget, scrollKey, onLatestSeen,
}: {
  messages: ConversationMessage[];
  firstUnreadId: string | null;
  copy: Copy;
  language: Language;
  conversationId: string;
  translationAvailable: boolean;
  referenceTarget: ReferenceTarget | null;
  scrollKey: ScrollIntent;
  onLatestSeen?: () => void;
}) {
  const unreadRef = useRef<HTMLLIElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const lastHeight = useRef(0);
  const nearBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const seenIds = useRef<Set<string>>(new Set());
  // Inbound messages that arrived below the fold and have not been reached yet.
  const unseenInbound = useRef(false);
  const latestSeen = useRef(onLatestSeen);
  latestSeen.current = onLatestSeen;
  const reachLatest = useCallback(() => {
    if (!unseenInbound.current) return;
    unseenInbound.current = false;
    latestSeen.current?.();
  }, []);

  useEffect(() => {
    const onScroll = () => {
      const distance = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      nearBottom.current = distance < 240;
      if (nearBottom.current) {
        setShowJump(false);
        reachLatest();
      }
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [reachLatest]);

  // The client strip, operator state and new-sender panels load on their own
  // after the messages and push them down. Until the operator touches the
  // screen (or a few seconds pass), keep re-applying the opening position so
  // the conversation still opens on the first unread or the newest message.
  const settle = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const stop = () => { settle.current = null; };
    const observer = new ResizeObserver(() => settle.current?.());
    observer.observe(document.body);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, stop, { passive: true });
    const timer = window.setTimeout(stop, 4000);
    return () => {
      observer.disconnect();
      for (const name of events) window.removeEventListener(name, stop);
      window.clearTimeout(timer);
    };
  }, []);

  // Before a prepend, remember the document height so the viewport can stay
  // on the same message once older ones are inserted above it.
  useLayoutEffect(() => {
    const height = document.documentElement.scrollHeight;
    if (scrollKey.kind === 'prepend' && lastHeight.current) {
      scrollWindowTo(window.scrollY + (height - lastHeight.current));
    } else if (scrollKey.kind === 'initial' && messages.length > 0) {
      // Unread first: open on the first message the operator has not seen,
      // otherwise on the newest one.
      settle.current = () => {
        if (unreadRef.current) reveal(unreadRef.current, { block: 'start' });
        else scrollWindowToEnd();
      };
      settle.current();
    } else if (scrollKey.kind === 'bottom' || scrollKey.kind === 'latest') {
      const fresh = seenIds.current.size > 0
        ? messages.filter((message) => !seenIds.current.has(message.id))
        : [];
      if (fresh.some((message) => message.direction === 'inbound')) unseenInbound.current = true;
      if (scrollKey.kind === 'bottom') {
        scrollWindowToEnd('smooth');
        reachLatest();
      } else if (fresh.length > 0) {
        if (nearBottom.current) {
          scrollWindowToEnd('smooth');
          reachLatest();
        } else {
          setShowJump(true);
        }
      }
    }
    seenIds.current = new Set(messages.map((message) => message.id));
    lastHeight.current = height;
    // Only a new intent repositions the viewport.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);

  let previousDay = '';
  return (
    <>
      <ol className="chat-messages">
        {messages.map((message) => {
          const day = dayKey(message.created_at);
          const separator = day !== previousDay ? dayLabel(message.created_at, language) : null;
          previousDay = day;
          return (
            <Fragment key={message.id}>
              {separator ? <li className="chat-day" role="separator"><span>{separator}</span></li> : null}
              {message.id === firstUnreadId ? (
                <li className="chat-unread-divider" ref={unreadRef} role="separator"><span>{copy.newMessages}</span></li>
              ) : null}
              <MessageBubble
                message={message}
                copy={copy}
                language={language}
                conversationId={conversationId}
                translationAvailable={translationAvailable}
                referenceTarget={referenceTarget}
              />
            </Fragment>
          );
        })}
      </ol>
      <div ref={endRef} className="chat-end" />
      {showJump ? (
        <button
          type="button"
          className="chat-jump"
          aria-label={copy.jumpToLatest}
          onClick={() => { scrollWindowToEnd('smooth'); setShowJump(false); reachLatest(); }}
        >
          <DownIcon />
        </button>
      ) : null}
    </>
  );
}

function MessageBubble({
  message, copy, language, conversationId, translationAvailable, referenceTarget,
}: {
  message: ConversationMessage;
  copy: Copy;
  language: Language;
  conversationId: string;
  translationAvailable: boolean;
  referenceTarget: ReferenceTarget | null;
}) {
  const api = useApi();
  const [translation, setTranslation] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateFailed, setTranslateFailed] = useState(false);
  const outbound = message.direction !== 'inbound';
  const time = clockTime(message.created_at, language);

  if (EVENT_TYPES.has(message.message_type)) {
    const what = message.message_type === 'reaction' ? copy.eventReaction
      : message.message_type === 'edit' ? copy.eventEdit : copy.eventRevoke;
    return (
      <li className={outbound ? 'chat-event outbound' : 'chat-event'}>
        <span>{outbound ? `${copy.you} · ` : ''}{what}{message.body ? `: ${message.body}` : ''} · {time}</span>
      </li>
    );
  }

  const storedPath = message.media_state === 'stored' && message.media_path ? message.media_path : null;
  const photoPath = message.message_type === 'image' ? storedPath : null;
  const audioPath = message.message_type === 'audio' ? storedPath : null;
  const audioPending = !audioPath && message.media_state === 'pending' && message.message_type === 'audio';
  const photoPending = !photoPath && message.media_state === 'pending' && message.message_type === 'image';
  const imageLabel = attachmentLabel('image', language);
  const audioLabel = attachmentLabel('audio', language);
  // A stored or arriving photo replaces its "Photo" chip; other chips stay.
  const chips = attachmentChips(message, language)
    .filter((chip) => !((photoPath || photoPending) && chip.startsWith(imageLabel))
      && !((audioPath || audioPending) && chip.startsWith(audioLabel)));
  const transcript = message.message_type === 'audio' && Boolean(message.body);
  const tone = messageDelivery(message);

  async function translate() {
    if (!message.body) return;
    setTranslating(true);
    setTranslateFailed(false);
    try {
      setTranslation(await api.translateMessage({ conversationId }, message.body, 'ru'));
    } catch {
      setTranslateFailed(true);
    } finally {
      setTranslating(false);
    }
  }

  return (
    <li className={outbound ? 'chat-bubble-row outbound' : 'chat-bubble-row inbound'}>
      <div className={tone === 'failed' ? 'chat-bubble failed' : 'chat-bubble'}>
        {chips.length > 0 ? (
          <div className="chat-attachments" title={copy.mediaNotStored}>
            {chips.map((chip, index) => <span key={index} className="chat-attachment">{chip}</span>)}
          </div>
        ) : null}
        {photoPath ? <MessagePhoto path={photoPath} copy={copy} /> : null}
        {message.transfer_proof ? (
          <TransferProofBadge proof={message.transfer_proof} language={language} />
        ) : null}
        {audioPath ? <MessageAudio path={audioPath} label={copy.audioOpen} loading={copy.audioPending} failedLabel={copy.audioFailed} /> : null}
        {audioPending ? <div className="chat-photo-note" role="status">{copy.audioPending}</div> : null}
        {audioPath && !transcript ? <div className="chat-photo-note">{copy.audioTranscriptPending}</div> : null}
        {photoPending ? <div className="chat-photo chat-photo-placeholder" role="status">{copy.photoPending}</div> : null}
        {transcript ? <span className="chat-transcript-label">{copy.transcriptLabel}</span> : null}
        {message.body ? <div className="chat-text">{message.body}</div> : null}
        {translation ? (
          <div className="chat-translation">
            <span className="chat-translation-label">{copy.translationLabel}</span>
            <div className="chat-text">{translation}</div>
          </div>
        ) : null}
        <div className="chat-meta">
          {message.origin === 'provider_app' ? <span>{copy.sentFromApp} · </span> : null}
          <time dateTime={message.created_at} title={formatDateTime(message.created_at, language)}>{time}</time>
          {tone ? <DeliveryIcon tone={tone} label={DELIVERY_LABEL[language][tone]} /> : null}
        </div>
        {tone === 'failed' ? <div className="chat-error">{copy.deliveryError}</div> : null}
      </div>
      {!outbound && photoPath && referenceTarget
        && message.transfer_proof?.classification !== 'receipt'
        && message.image_category !== 'transfer_proof' ? (
        <ChatPhotoReference
          key={`${referenceTarget.enquiryId}:${message.id}`}
          messageId={message.id}
          path={photoPath}
          target={referenceTarget}
          language={language}
        />
      ) : null}
      {!outbound && message.body && translationAvailable ? (
        <div className="chat-bubble-actions">
          {translation ? (
            <button type="button" className="link-button" onClick={() => setTranslation(null)}>{copy.hideTranslation}</button>
          ) : (
            <button type="button" className="link-button" disabled={translating} onClick={() => { void translate(); }}>
              {translating ? copy.translating : copy.translate}
            </button>
          )}
          {translateFailed ? <span className="chat-note warn">{copy.translateFailed}</span> : null}
        </div>
      ) : null}
    </li>
  );
}

// The dictionaries are `as const` for key safety, so the shared prop type has
// to widen the literal values back to plain strings.
type Copy = { readonly [K in keyof (typeof COPY)['en']]: string };

function LinkClientPanel({
  copy, busy, onLink,
}: {
  copy: Copy;
  busy: boolean;
  onLink: (clientId: string) => void;
}) {
  const api = useApi();
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search.trim());
  const { data, loading } = useAsync<Client[]>(
    () => (debounced ? api.listClients(debounced) : Promise.resolve([])),
    [api, debounced],
  );

  return (
    <div className="conversation-panel">
      <label htmlFor="conversation-client-search">{copy.searchClients}</label>
      <input
        id="conversation-client-search"
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {loading ? <LoadingState /> : null}
      {!loading && debounced && (data ?? []).length === 0 ? (
        <p className="notice">{copy.noClientMatches}</p>
      ) : null}
      <div className="list">
        {(data ?? []).map((client) => (
          <div key={client.id} className="row">
            <div className="title">{client.full_name}</div>
            <div className="meta">{client.email ?? client.phone ?? ''}</div>
            <div className="actions">
              <button type="button" disabled={busy} onClick={() => onLink(client.id)}>
                {copy.link}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CreateClientPanel({
  copy, busy, defaultInstagram, onCreate,
}: {
  copy: Copy;
  busy: boolean;
  defaultInstagram: string;
  onCreate: (details: {
    fullName: string; email?: string; phone?: string; instagram?: string;
    privacyAcknowledged: boolean;
  }) => void;
}) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [instagram, setInstagram] = useState(defaultInstagram);
  const [privacy, setPrivacy] = useState(false);

  return (
    <form
      className="conversation-panel"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({ fullName, email, phone, instagram, privacyAcknowledged: privacy });
      }}
    >
      <p className="notice">{copy.createClientHint}</p>
      <div className="form-grid">
        <label>
          <span>{copy.fullName}</span>
          <input value={fullName} maxLength={160} required onChange={(event) => setFullName(event.target.value)} />
        </label>
        <label>
          <span>{copy.email}</span>
          <input type="email" value={email} maxLength={320} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label>
          <span>{copy.phone}</span>
          <input type="tel" value={phone} maxLength={80} onChange={(event) => setPhone(event.target.value)} />
        </label>
        <label>
          <span>{copy.instagram}</span>
          <input value={instagram} maxLength={80} onChange={(event) => setInstagram(event.target.value)} />
        </label>
      </div>
      <label className="field-row">
        <input type="checkbox" checked={privacy} onChange={(event) => setPrivacy(event.target.checked)} />
        <span>{copy.privacy}</span>
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || !fullName.trim()}>
          {copy.create}
        </button>
      </div>
    </form>
  );
}

function CreateEnquiryPanel({
  copy, busy, channel, defaultName, defaultInstagram, onCreate,
}: {
  copy: Copy;
  busy: boolean;
  channel: string;
  defaultName: string;
  defaultInstagram: string;
  onCreate: (payload: {
    idempotencyKey: string;
    client: Record<string, unknown>;
    enquiry: Record<string, unknown>;
    privacyAcknowledged: boolean;
  }) => void;
}) {
  const [fullName, setFullName] = useState(defaultName);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [instagram, setInstagram] = useState(defaultInstagram);
  const [projectType, setProjectType] = useState('');
  const [idea, setIdea] = useState('');
  // A stable key means a double submit replays the same intake instead of
  // creating a second enquiry.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const preferredContact = channel === 'whatsapp'
    ? 'WhatsApp'
    : channel === 'instagram'
      ? 'Instagram'
      : null;

  return (
    <form
      className="conversation-panel"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({
          idempotencyKey,
          client: {
            full_name: fullName,
            email: email.trim() || null,
            phone: phone || null,
            instagram: instagram || null,
            preferred_contact: preferredContact,
          },
          enquiry: { project_type: projectType || null, idea: idea || null },
          privacyAcknowledged: false,
        });
      }}
    >
      <p className="notice">{copy.createEnquiryHint}</p>
      <div className="form-grid">
        <label>
          <span>{copy.fullName}</span>
          <input value={fullName} maxLength={160} required onChange={(event) => setFullName(event.target.value)} />
        </label>
        <label>
          <span>{copy.email}</span>
          <input type="email" value={email} maxLength={320} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label>
          <span>{copy.phone}</span>
          <input type="tel" value={phone} maxLength={80} onChange={(event) => setPhone(event.target.value)} />
        </label>
        <label>
          <span>{copy.instagram}</span>
          <input value={instagram} maxLength={80} onChange={(event) => setInstagram(event.target.value)} />
        </label>
        <label>
          <span>{copy.projectType}</span>
          <input value={projectType} maxLength={100} onChange={(event) => setProjectType(event.target.value)} />
        </label>
      </div>
      <label>
        <span>{copy.idea}</span>
        <textarea value={idea} maxLength={4000} onChange={(event) => setIdea(event.target.value)} />
      </label>
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={busy || !fullName.trim()}
        >
          {copy.submitEnquiry}
        </button>
      </div>
    </form>
  );
}
