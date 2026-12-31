// Messages: one list for every channel, built like a phone messenger.
//
// The operator opens this screen to answer clients, so the list is compact
// rows (avatar, name, channel glyph, the newest line and who wrote it, time,
// unread dot, delivery ticks) under one search field and one row of filters.
//
// Product rules this screen keeps:
//
// - Client conversations and unknown senders never mix. The main list asks
//   the server for linked conversations only; unknown senders come from a
//   separate needs-reply read and appear only under "New senders", where the
//   existing link / create / personal / handled-outside actions live.
// - Email keeps its own semantics: drafts waiting for approval, delivery
//   problems reported by the provider, and client mail discovered by the
//   CRM-owned Gmail metadata snapshot. Opening the list never scans Gmail.
// - The independent sources load in parallel; switching between views of the
//   same data never triggers a network request.
// - Filters and search live in the URL and the last page in memory, so
//   returning from a conversation restores the same position without a
//   spinner. Delivery ticks appear only when the provider reported them.

import { reveal, scrollWindowTo } from '../lib/use-chat-chrome';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './Inbox.css';
import { PagedInboundReviewPanel } from '../components/InboundReviewPanel';
import { NewEmailSenders } from '../components/NewEmailSenders';
import { EmptyState, ErrorState, LoadingState } from '../components/StateViews';
import { Avatar, ChannelIcon, DeliveryIcon, SearchIcon } from '../components/MessengerIcons';
import { InboxSplit, useInboxSplit } from '../components/InboxSplit';
import { formatDateTime } from '../lib/format';
import { useLanguage, type Language } from '../lib/i18n';
import { Link, useQueryState, useRouter } from '../lib/router';
import { useApi, useSession } from '../lib/session';
import { useArtistScope } from '../lib/artist-scope';
import { useDebouncedValue } from '../lib/use-debounced-value';
import {
  participantLabel,
  type CommunicationLinkState,
  type ConversationSummary,
} from '../lib/communications-api';
import { groupEmailThreads } from '../lib/email-threads';
import {
  conversationItem,
  emailItem,
  gmailDiscoveryItem,
  hasPendingDraft,
  isActionableConversation,
  isWaiting,
  mergeInbox,
  type InboxChannel,
  type InboxItem,
} from '../lib/inbox-items';
import {
  DELIVERY_LABEL,
  attachmentLabel,
  avatarHue,
  avatarInitials,
  emailStateLabel,
  matchesSearch,
  shortActivityTime,
  statusTone,
} from '../lib/messenger';
import {
  readInboxCache,
  recallInboxScroll,
  rememberInboxScroll,
  writeInboxCache,
} from '../lib/inbox-session';
import type { Client, EmailMessage } from '../lib/types';

const PAGE_SIZE = 50;
const REFRESH_MS = 30_000;

const COPY = {
  en: {
    title: 'Messages',
    search: 'Search name, phone, email or text',
    clearSearch: 'Clear search',
    allChannels: 'All channels',
    instagram: 'Instagram',
    whatsapp: 'WhatsApp',
    email: 'Email',
    viewAll: 'All',
    needsReply: 'Needs reply',
    unread: 'Unread',
    newSenders: 'New senders',
    potentialEnquiry: 'Potential enquiry',
    drafts: 'Drafts',
    loading: 'Loading conversations…',
    empty: 'No conversations yet',
    emptyHint: 'Messages appear here as soon as a connected channel receives one.',
    emptyFiltered: 'Nothing matches',
    emptyFilteredHint: 'Try another filter or clear the search.',
    nobodyWaiting: 'Nobody is waiting on you',
    nobodyWaitingHint: 'No unanswered client message and no email draft waiting.',
    noUnread: 'Everything is read',
    noDrafts: 'No email draft is waiting for approval',
    unknownSender: 'Unknown sender',
    you: 'You',
    noPreview: 'No message yet',
    noSubject: 'No subject',
    awaitingReply: 'Needs reply',
    unreadMark: 'Unread',
    draftWaiting: 'Draft to approve',
    sendFailed: 'Send failed',
    archived: 'Archived',
    emailUnavailable: 'Email conversations could not be loaded.',
    unknownUnavailable: 'New senders could not be loaded, so this queue may be incomplete.',
    retry: 'Try again',
    unmatchedHint: 'Not clients yet, and not counted as enquiries. Open one to link it to a client, create a client or enquiry, mark it personal, or mark it handled outside the CRM.',
    unmatchedNone: 'No unknown sender is waiting on you',
    loadMore: 'Show older conversations',
    loadingMore: 'Loading…',
    clientsFound: 'Clients',
    clientsFoundHint: 'Matching client cards',
    searchScope: 'Text search covers the conversations loaded on this screen.',
    channelGroup: 'Channel',
    viewGroup: 'Show',
    pick: 'Choose a conversation',
    pickHint: 'It opens here and the list stays where it is.',
  },
  ru: {
    title: 'Сообщения',
    search: 'Имя, телефон, email или текст',
    clearSearch: 'Очистить поиск',
    allChannels: 'Все каналы',
    instagram: 'Instagram',
    whatsapp: 'WhatsApp',
    email: 'Почта',
    viewAll: 'Все',
    needsReply: 'Ждут ответа',
    unread: 'Непрочитанные',
    newSenders: 'Новые отправители',
    potentialEnquiry: 'Потенциальная заявка',
    drafts: 'Черновики',
    loading: 'Загружаем диалоги…',
    empty: 'Диалогов пока нет',
    emptyHint: 'Сообщения появятся здесь, как только подключённый канал что-то получит.',
    emptyFiltered: 'Ничего не найдено',
    emptyFilteredHint: 'Попробуй другой фильтр или очисти поиск.',
    nobodyWaiting: 'Тебя никто не ждёт',
    nobodyWaitingHint: 'Нет неотвеченных сообщений клиентов и писем на утверждение.',
    noUnread: 'Всё прочитано',
    noDrafts: 'Нет писем, ожидающих подтверждения',
    unknownSender: 'Неизвестный отправитель',
    you: 'Вы',
    noPreview: 'Сообщений пока нет',
    noSubject: 'Без темы',
    awaitingReply: 'Ждёт ответа',
    unreadMark: 'Не прочитано',
    draftWaiting: 'Письмо на утверждение',
    sendFailed: 'Письмо не отправлено',
    archived: 'В архиве',
    emailUnavailable: 'Не удалось загрузить переписку по почте.',
    unknownUnavailable: 'Не удалось загрузить новых отправителей, список может быть неполным.',
    retry: 'Повторить',
    unmatchedHint: 'Это ещё не клиенты и не заявки. Открой диалог, чтобы связать с клиентом, создать клиента или заявку, отметить как личное или как обработанное вне CRM.',
    unmatchedNone: 'Неизвестных отправителей, ждущих решения, нет',
    loadMore: 'Показать более старые',
    loadingMore: 'Загружаем…',
    clientsFound: 'Клиенты',
    clientsFoundHint: 'Подходящие карточки клиентов',
    searchScope: 'Поиск по тексту охватывает загруженные на экране диалоги.',
    channelGroup: 'Канал',
    viewGroup: 'Показать',
    pick: 'Выбери диалог',
    pickHint: 'Он откроется здесь, а список останется на месте.',
  },
} as const;

type Copy = { readonly [K in keyof (typeof COPY)['en']]: string };
type ChannelFilter = '' | InboxChannel;
/**
 * Views of the same loaded data. `unmatched` is the one exception: it shows
 * the separate unknown-sender read and nothing else.
 */
type ViewFilter = '' | 'needs_reply' | 'unread' | 'unmatched' | 'drafts';
const VIEWS: ViewFilter[] = ['', 'needs_reply', 'unread', 'unmatched', 'drafts'];

interface InboxData {
  conversations: ConversationSummary[];
  /** Linked conversation pages loaded so far, for "show older". */
  pages: number;
  hasMore: boolean;
  items: InboxItem[];
  unknown: InboxItem[];
  /** The unknown-sender rows behind `unknown`, kept for a failed refresh. */
  unknownRows?: ConversationSummary[];
  /** The unknown-sender read failed: never shown as an empty queue. */
  unknownFailed?: boolean;
  emailFailed: boolean;
}

// Where the list pane was, per scope. The pane scrolls on its own, so the
// window position the phone layout remembers says nothing about it.
const paneScroll = new Map<string, number>();

export function InboxPage() {
  const { language } = useLanguage();
  const copy = COPY[language];
  const wide = useInboxSplit();
  return (
    // Narrow: the list is the page. Wide: it is the pane, and the page asks
    // for a conversation.
    <InboxSplit list={<InboxList />}>
      {wide ? (
        <div className="inbox-split-empty">
          <p><strong>{copy.pick}</strong>{copy.pickHint}</p>
        </div>
      ) : <InboxList />}
    </InboxSplit>
  );
}

export function InboxList() {
  const api = useApi();
  const { profile } = useSession();
  const { language } = useLanguage();
  const copy = COPY[language];
  const { selectedArtistId } = useArtistScope();
  const [channelParam] = useQueryState('channel');
  const [viewParam, setView] = useQueryState('view');
  const { replaceQuery, path, search: query } = useRouter();
  const wide = useInboxSplit();
  const rootRef = useRef<HTMLDivElement | null>(null);
  // The open conversation keeps the list's filters in its address, so moving
  // to the next person does not reset "Needs reply" to everything.
  const rowQuery = wide && query.toString() ? `?${query.toString()}` : '';
  const [searchParam, setSearchParam] = useQueryState('q');
  const channel = (['', 'whatsapp', 'instagram', 'email'].includes(channelParam) ? channelParam : '') as ChannelFilter;
  const view = (VIEWS.includes(viewParam as ViewFilter) ? viewParam : '') as ViewFilter;

  // The text box updates instantly; the URL follows after a pause so typing
  // does not rewrite the address on every key.
  const [searchText, setSearchText] = useState(searchParam);
  const debouncedSearch = useDebouncedValue(searchText.trim());
  useEffect(() => {
    if (debouncedSearch !== searchParam) setSearchParam(debouncedSearch);
    // Only the typed value drives the URL; the URL never re-drives the box.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);
  const search = searchParam;

  // Linked is always asked of the server for the main list: the database
  // indexes link state, and a page partly spent on strangers would push real
  // conversations off the end before any browser-side filter could see them.
  const linkState: CommunicationLinkState = 'linked';
  // The signed-in profile is part of the key, so nothing cached for one
  // operator is ever shown to another in the same tab.
  const scopeKey = `${profile?.id ?? 'anon'}|${selectedArtistId ?? 'all'}|${channel || 'all'}`;

  const [data, setData] = useState<InboxData | null>(() => readInboxCache<InboxData>(scopeKey));
  const [loading, setLoading] = useState(data === null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const loadPages = useCallback(async (pages: number): Promise<InboxData> => {
    const messagingChannel = channel === 'whatsapp' || channel === 'instagram' ? channel : undefined;
    const wantsMessaging = channel !== 'email';
    const wantsEmail = channel === '' || channel === 'email';

    // Independent sources in parallel. Email and Gmail metadata are additive:
    // their failure degrades to a notice and never empties the list.
    const conversationsTask = wantsMessaging
      ? (async () => {
        const rows: ConversationSummary[] = [];
        const seen = new Set<string>();
        let before: string | undefined;
        let more = false;
        for (let page = 0; page < pages; page += 1) {
          const batch = await api.listConversations({ channel: messagingChannel, linkState, limit: PAGE_SIZE, before });
          const fresh = batch.filter((row) => !seen.has(row.id));
          for (const row of fresh) seen.add(row.id);
          rows.push(...fresh);
          more = batch.length === PAGE_SIZE;
          const last = batch.at(-1)?.last_message_at;
          // The RPC pages with "last_message_at < before" only. Asking for
          // "< last + 1µs" re-reads the boundary timestamp, so conversations
          // sharing it are not skipped; repeats are dropped by id above. A
          // page with nothing new means the boundary holds a full page: stop.
          if (!more || !last || fresh.length === 0) break;
          before = nextMicrosecond(last) ?? last;
        }
        return { rows, more };
      })()
      : Promise.resolve({ rows: [] as ConversationSummary[], more: false });
    // Unknown senders: a separate read, needs-reply only, never merged into
    // the client rows.
    const unknownTask = wantsMessaging
      ? api.listConversations({ channel: messagingChannel, linkState: 'unmatched', needsReply: true, limit: 100 })
        .catch(() => null)
      : Promise.resolve([] as ConversationSummary[]);
    const emailTask: Promise<EmailMessage[] | null> = wantsEmail
      ? api.listEmailMessages({ artistId: selectedArtistId ?? undefined, limit: 200 }).catch(() => null)
      : Promise.resolve([]);
    const snapshotTask = wantsEmail
      ? api.listGmailMetadataSnapshots(selectedArtistId ?? undefined).catch(() => null)
      : Promise.resolve([]);

    const [conversationResult, unknownResult, emails, snapshots] = await Promise.all([
      conversationsTask, unknownTask, emailTask, snapshotTask,
    ]);
    const unknownFailed = unknownResult === null;
    const unknownRows = unknownResult ?? [];
    const emailFailed = emails === null || snapshots === null;
    const threads = groupEmailThreads(emails ?? []);
    const discovered = (snapshots ?? []).map((entry) => gmailDiscoveryItem({
      client_id: entry.client_id,
      client_name: null,
      subject: entry.subject,
      last_message_at: entry.last_message_at,
      direction: entry.direction,
      untrusted_content: true,
    }, entry.artist_id));

    // Asked per artist, only for Instagram unknown senders. Never fails the list.
    const byArtist = new Map<string, string[]>();
    for (const row of unknownRows) {
      if (row.channel === 'instagram') byArtist.set(row.artist_id, [...(byArtist.get(row.artist_id) ?? []), row.id]);
    }
    const potential = new Set((await Promise.all([...byArtist].map(([artistId, ids]) =>
      api.listPotentialEnquiries(artistId, ids).catch(() => new Set<string>())))).flatMap((ids) => [...ids]));

    const clientIds = [...new Set([
      ...threads.map((thread) => thread.client_id),
      ...discovered.map((item) => item.client_id),
    ].filter((id): id is string => Boolean(id)))];
    const outboundIds = conversationResult.rows
      .filter((conversation) => conversation.latest_direction === 'outbound')
      .map((conversation) => conversation.id);

    // Names for email rows and ticks for messaging rows, again in parallel.
    const [clients, statuses] = await Promise.all([
      clientIds.length > 0 ? api.listClientsByIds(clientIds).catch(() => [] as Client[]) : Promise.resolve([] as Client[]),
      api.listLatestOutboundStatuses(outboundIds).catch(() => new Map()),
    ]);
    const clientById = new Map(clients.map((client) => [client.id, client]));

    const items = mergeInbox([
      ...conversationResult.rows.map((conversation) => ({
        ...conversationItem(conversation, participantLabel(conversation, copy.unknownSender)),
        delivery: conversation.latest_direction === 'outbound' ? statusTone(statuses.get(conversation.id)) : null,
      })),
      ...threads.map((thread) => {
        const client = thread.client_id ? clientById.get(thread.client_id) : undefined;
        const item = emailItem(thread, client?.full_name ?? thread.to_email);
        return { ...item, search_text: [...(item.search_text ?? []), client?.email ?? null, client?.phone ?? null] };
      }),
      // The client's CRM name wins over whatever the mailbox called them.
      ...discovered.map((item) => {
        const client = item.client_id ? clientById.get(item.client_id) : undefined;
        return {
          ...item,
          title: client?.full_name ?? item.title,
          search_text: [...(item.search_text ?? []), client?.email ?? null, client?.phone ?? null],
        };
      }),
    ]);

    return {
      conversations: [...conversationResult.rows, ...unknownRows],
      pages,
      hasMore: conversationResult.more,
      items,
      unknown: unknownRows.map((conversation) => ({
        ...conversationItem(conversation, participantLabel(conversation, copy.unknownSender)),
        potential_enquiry: potential.has(conversation.id),
      })),
      unknownRows,
      unknownFailed,
      emailFailed,
    };
  }, [api, channel, copy.unknownSender, linkState, selectedArtistId]);

  const refresh = useCallback(async (pages: number, quiet: boolean) => {
    const request = ++requestRef.current;
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const next = await loadPages(pages);
      if (request !== requestRef.current) return;
      setData((previous) => {
        // A failed unknown-sender read keeps the last good queue on screen
        // (flagged as unavailable) instead of replacing it with nothing.
        const merged = next.unknownFailed && previous
          ? {
            ...next,
            unknown: previous.unknown,
            unknownRows: previous.unknownRows ?? [],
            conversations: [...next.conversations, ...(previous.unknownRows ?? [])],
          }
          : next;
        writeInboxCache(scopeKey, merged);
        return merged;
      });
    } catch (cause) {
      if (request !== requestRef.current) return;
      // A failed background refresh keeps what is already on screen.
      setError(cause instanceof Error ? cause.message : 'Could not load the inbox.');
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, [loadPages, scopeKey]);

  // Scope change: show the cached page at once (if any) and revalidate.
  const restore = useRef(recallInboxScroll(scopeKey));
  const pagesRef = useRef(1);
  pagesRef.current = data?.pages ?? 1;
  useEffect(() => {
    const cached = readInboxCache<InboxData>(scopeKey);
    setData(cached);
    const pages = Math.max(cached?.pages ?? 1, restore.current?.pages ?? 1);
    void refresh(pages, cached !== null);
  }, [scopeKey, refresh]);

  // Fresh while visible: a quiet refresh every 30 s and on return to the tab.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void refresh(pagesRef.current, true);
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [refresh]);

  // Restore the scroll position once the remembered page is on screen, then
  // keep remembering it as the operator scrolls.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || !data) return;
    restoredRef.current = true;
    if (wide) {
      const pane = rootRef.current?.parentElement;
      if (pane) pane.scrollTop = paneScroll.get(scopeKey) ?? 0;
      return;
    }
    const memory = restore.current;
    if (memory && memory.y > 0) {
      window.requestAnimationFrame(() => scrollWindowTo(memory.y));
    }
  }, [data]);
  useEffect(() => {
    if (wide) {
      const pane = rootRef.current?.parentElement;
      if (!pane) return undefined;
      const onPaneScroll = () => { paneScroll.set(scopeKey, pane.scrollTop); };
      pane.addEventListener('scroll', onPaneScroll, { passive: true });
      return () => pane.removeEventListener('scroll', onPaneScroll);
    }
    let frame = 0;
    const onScroll = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => rememberInboxScroll(scopeKey, window.scrollY, pagesRef.current));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
  }, [scopeKey, wide]);

  const loadMore = useCallback(async () => {
    if (!data?.hasMore || loadingMore) return;
    setLoadingMore(true);
    try {
      await refresh(data.pages + 1, true);
    } finally {
      setLoadingMore(false);
    }
  }, [data, loadingMore, refresh]);

  // Older pages load as the end of the list scrolls into view; the button
  // stays as the accessible fallback.
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined' || !data?.hasMore) return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    }, { rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [data?.hasMore, loadMore]);

  // Search: names, handles, addresses and loaded previews locally; phone and
  // email through the client directory, so a client is found by number even
  // when their conversation row carries only a name.
  const matchedClients = useClientSearch(search);
  const matchedClientIds = useMemo(() => new Set((matchedClients ?? []).map((client) => client.id)), [matchedClients]);

  const scoped = useMemo(() => {
    const inScope = (item: InboxItem) => (!selectedArtistId || item.artist_id === selectedArtistId)
      && (channel === '' || item.channel === channel);
    // The same boundary the server was asked for, re-applied: email rows are
    // assembled here, so an unlinked email row must not slip into the queue.
    const linked = (data?.items ?? []).filter((item) => inScope(item) && isActionableConversation(item));
    const unknown = (data?.unknown ?? []).filter(inScope);
    return { linked, unknown };
  }, [data, selectedArtistId, channel]);

  const counts = useMemo(() => ({
    needs_reply: scoped.linked.filter(isWaiting).length,
    unread: scoped.linked.filter((item) => item.unread).length,
    unmatched: scoped.unknown.length,
    drafts: scoped.linked.filter(hasPendingDraft).length,
  }), [scoped]);

  const visible = useMemo(() => {
    const source = view === 'unmatched' ? scoped.unknown : scoped.linked;
    return source.filter((item) => {
      if (view === 'needs_reply' && !isWaiting(item)) return false;
      if (view === 'unread' && !item.unread) return false;
      if (view === 'drafts' && !hasPendingDraft(item)) return false;
      if (!search) return true;
      return matchesSearch(search, [item.title, ...(item.search_text ?? [])])
        || (item.client_id !== null && matchedClientIds.has(item.client_id));
    });
  }, [scoped, view, search, matchedClientIds]);

  // Clients matched by the directory whose conversations are not on screen.
  const extraClients = useMemo(() => {
    if (!search || view === 'unmatched') return [];
    const shown = new Set(visible.map((item) => item.client_id).filter(Boolean));
    return (matchedClients ?? []).filter((client) => !shown.has(client.id)).slice(0, 5);
  }, [matchedClients, search, view, visible]);

  const conversationById = useMemo(
    () => new Map((data?.conversations ?? []).map((conversation) => [conversation.id, conversation])),
    [data],
  );

  // A chip chosen from the URL or off the edge of the row is brought into view.
  const chipsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    reveal(chipsRef.current?.querySelector('.msg-chip.selected') ?? null, { inline: 'nearest', block: 'nearest' });
  }, [view]);

  return (
    <div className="messenger-list" ref={rootRef}>
      <div className="msg-toolbar">
        <div className="msg-search">
          <SearchIcon />
          <input
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label={copy.search}
            placeholder={copy.search}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
          {searchText ? (
            <button
              type="button"
              className="msg-search-clear"
              aria-label={copy.clearSearch}
              onClick={() => { setSearchText(''); setSearchParam(''); }}
            >
              ×
            </button>
          ) : null}
        </div>

        <div className="msg-chips" role="group" aria-label={copy.viewGroup} ref={chipsRef}>
          {([
            ['', copy.viewAll, 0],
            ['needs_reply', copy.needsReply, counts.needs_reply],
            ['unread', copy.unread, counts.unread],
            ['unmatched', copy.newSenders, counts.unmatched],
            ['drafts', copy.drafts, counts.drafts],
          ] as [ViewFilter, string, number][])
            .filter(([value]) => !(value === 'drafts' && (channel === 'whatsapp' || channel === 'instagram')))
            .filter(([value]) => !(value === 'unmatched' && channel === 'email'))
            .map(([value, label, count]) => (
              <button
                key={value || 'all'}
                type="button"
                aria-pressed={view === value}
                className={view === value ? 'msg-chip selected' : 'msg-chip'}
                onClick={() => setView(value)}
              >
                {label}
                {count > 0 ? <span className="msg-chip-count"> {count}</span> : null}
              </button>
            ))}
        </div>

        <div className="msg-segment" role="tablist" aria-label={copy.channelGroup}>
          {([
            ['', copy.allChannels],
            ['whatsapp', copy.whatsapp],
            ['instagram', copy.instagram],
            ['email', copy.email],
          ] as [ChannelFilter, string][]).map(([value, label]) => (
            <button
              key={value || 'all'}
              type="button"
              role="tab"
              aria-selected={channel === value}
              aria-label={label}
              title={label}
              className={channel === value ? 'msg-segment-item selected' : 'msg-segment-item'}
              onClick={() => {
                // One URL update: two setters in a row would each start from
                // the URL of the last render and the second would undo the first.
                const clearView = (value === 'email' && view === 'unmatched')
                  || ((value === 'whatsapp' || value === 'instagram') && view === 'drafts');
                replaceQuery(clearView ? { channel: value || null, view: null } : { channel: value || null });
              }}
            >
              {value ? <ChannelIcon channel={value} size={16} /> : null}
              <span className="msg-segment-label">{label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* #1554: inside the list pane, so the split layout keeps its two columns. */}
      {channel === '' || channel === 'email' ? <NewEmailSenders /> : null}

      {import.meta.env.VITE_MUSE_INBOUND_REVIEW_ENABLED === 'true' && selectedArtistId && profile?.id ? (
        <PagedInboundReviewPanel key={profile.id+'|'+selectedArtistId} artistId={selectedArtistId}
          operatorId={profile.id} language={language} readPage={api.getInboundReviewPage} />
      ) : null}
      {loading && !data ? <LoadingState label={copy.loading} /> : null}
      {error && !data ? <ErrorState message={error} onRetry={() => { void refresh(1, false); }} /> : null}
      {data?.emailFailed && channel !== 'whatsapp' && channel !== 'instagram' ? (
        <p className="notice warn msg-notice" role="status">{copy.emailUnavailable}</p>
      ) : null}
      {view === 'unmatched' && data ? <p className="meta msg-notice">{copy.unmatchedHint}</p> : null}
      {view === 'unmatched' && data?.unknownFailed ? (
        <p className="notice warn msg-notice" role="status">
          {copy.unknownUnavailable}{' '}
          <button type="button" className="link-button" onClick={() => { void refresh(data.pages, false); }}>{copy.retry}</button>
        </p>
      ) : null}

      {data && visible.length === 0 && extraClients.length === 0 && !(view === 'unmatched' && data.unknownFailed) ? (
        <EmptyState {...emptyCopy(copy, view, Boolean(search) || channel !== '')} />
      ) : null}

      {data && visible.length > 0 ? (
        <ul className="msg-rows" aria-label={copy.title}>
          {visible.map((item) => (
            <li key={item.key}>
              <InboxRow
                item={item}
                conversation={item.channel === 'email' ? undefined : conversationById.get(item.key.replace('conversation-', ''))}
                copy={copy}
                language={language}
                query={rowQuery}
                active={item.href.replace(/^#/, '') === path}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {extraClients.length > 0 ? (
        <section className="msg-found" aria-label={copy.clientsFoundHint}>
          <h3 className="msg-section-title">{copy.clientsFound}</h3>
          <ul className="msg-rows">
            {extraClients.map((client) => (
              <li key={client.id}>
                <Link to={`/clients/${client.id}`} className="msg-row">
                  <Avatar label={client.full_name} hue={avatarHue(client.full_name)} initials={avatarInitials(client.full_name)} />
                  <span className="msg-row-body">
                    <span className="msg-row-top"><span className="msg-name">{client.full_name}</span></span>
                    <span className="msg-row-bottom"><span className="msg-preview">{client.phone ?? client.email ?? client.instagram ?? ''}</span></span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {search && data && view !== 'unmatched' ? <p className="meta msg-notice">{copy.searchScope}</p> : null}

      {data?.hasMore && view !== 'unmatched' && channel !== 'email' ? (
        <div ref={sentinelRef} className="msg-more">
          <button type="button" disabled={loadingMore} onClick={() => { void loadMore(); }}>
            {loadingMore ? copy.loadingMore : copy.loadMore}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function emptyCopy(copy: Copy, view: ViewFilter, filtered: boolean): { title: string; hint?: string } {
  if (view === 'needs_reply') return { title: copy.nobodyWaiting, hint: copy.nobodyWaitingHint };
  if (view === 'unread') return { title: copy.noUnread };
  if (view === 'drafts') return { title: copy.noDrafts };
  if (view === 'unmatched') return { title: copy.unmatchedNone };
  return filtered ? { title: copy.emptyFiltered, hint: copy.emptyFilteredHint } : { title: copy.empty, hint: copy.emptyHint };
}

function InboxRow({
  item, conversation, copy, language, query, active,
}: {
  item: InboxItem;
  conversation: ConversationSummary | undefined;
  copy: Copy;
  language: Language;
  query: string;
  /** The conversation open beside the list. */
  active: boolean;
}) {
  // Selection is not a read: a read-only person marks nothing, and the call can
  // fail. Only the server's answer takes the mark away.
  const { unread } = item;
  const preview = item.channel === 'email'
    ? (item.preview ?? copy.noSubject)
    : item.preview
      ?? (conversation?.latest_message_type
        ? attachmentLabel(conversation.latest_message_type, language)
        : copy.noPreview);
  const fromStudio = item.latest_from === 'studio' && item.channel !== 'email';
  const waiting = item.reason === 'client_replied';
  const flag = item.reason !== 'send_failed' && hasPendingDraft(item)
    ? { tone: 'warn', label: copy.draftWaiting }
    : item.reason === 'send_failed'
      ? { tone: 'danger', label: copy.sendFailed }
      : item.delivery_problem
        ? { tone: 'danger', label: emailStateLabel(item.delivery_problem, language) }
        : null;
  const channelName = item.channel === 'instagram' ? copy.instagram : item.channel === 'whatsapp' ? copy.whatsapp : copy.email;

  return (
    <Link
      to={`${item.href.replace(/^#/, '')}${query}`}
      ariaCurrent={active ? 'page' : undefined}
      className={['msg-row', unread ? 'is-unread' : '', waiting ? 'is-waiting' : ''].filter(Boolean).join(' ')}
    >
      <Avatar label={item.title} hue={avatarHue(item.title)} initials={avatarInitials(item.title)} />
      <span className="msg-row-body">
        <span className="msg-row-top">
          <span className="msg-name">{item.title}</span>
          <span className="msg-channel" title={channelName}>
            <ChannelIcon channel={item.channel} />
            <span className="visually-hidden">{channelName}</span>
          </span>
          <time
            className="msg-time"
            dateTime={item.timestamp ?? undefined}
            title={item.timestamp ? formatDateTime(item.timestamp, language) : undefined}
          >
            {shortActivityTime(item.timestamp, language)}
          </time>
        </span>
        <span className="msg-row-bottom">
          {fromStudio && item.delivery ? (
            <DeliveryIcon tone={item.delivery} label={DELIVERY_LABEL[language][item.delivery]} />
          ) : null}
          <span className="msg-preview">
            {fromStudio ? <span className="msg-preview-author">{copy.you}: </span> : null}
            {preview}
          </span>
          {flag ? <span className={`msg-flag ${flag.tone}`}>{flag.label}</span> : null}
          {item.potential_enquiry ? <span className="msg-flag warn">{copy.potentialEnquiry}</span> : null}
          {conversation?.state === 'archived' ? <span className="msg-flag muted">{copy.archived}</span> : null}
          {/* In words: a hollow ring next to a filled dot had to be learned. */}
          {waiting && !flag ? (
            <span className="msg-waiting" role="img" aria-label={copy.awaitingReply}>{copy.awaitingReply}</span>
          ) : null}
          {unread ? (
            <span className="msg-dot" role="img" aria-label={copy.unreadMark} title={copy.unreadMark} />
          ) : null}
        </span>
      </span>
    </Link>
  );
}

/** Client directory search for phone and email; at least two characters. */
function useClientSearch(term: string): Client[] | null {
  const api = useApi();
  const [rows, setRows] = useState<Client[] | null>(null);
  useEffect(() => {
    if (term.trim().length < 2) {
      setRows(null);
      return undefined;
    }
    let cancelled = false;
    api.listClients(term)
      .then((result) => { if (!cancelled) setRows(result.slice(0, 50)); })
      .catch(() => { if (!cancelled) setRows(null); });
    return () => { cancelled = true; };
  }, [api, term]);
  return rows;
}

/**
 * The instant one microsecond after a Postgres timestamp, as text the RPC
 * accepts. Null when the value is not in the expected shape.
 */
export function nextMicrosecond(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(value);
  if (!match) return null;
  const micros = Number((match[2] ?? '').padEnd(6, '0')) + 1;
  if (micros < 1_000_000) return `${match[1]}.${String(micros).padStart(6, '0')}${match[3] ?? ''}`;
  const zone = match[3] ?? 'Z';
  const next = new Date(Date.parse(`${match[1].replace(' ', 'T')}${zone.length === 3 ? `${zone}:00` : zone}`) + 1000);
  if (Number.isNaN(next.getTime())) return null;
  return `${next.toISOString().slice(0, 19)}.000000Z`;
}
