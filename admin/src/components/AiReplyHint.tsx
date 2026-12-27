import { useEffect, useState } from 'react';
import type { ClientAiState } from '../lib/ai-intake-api';
import type { ConversationAttention } from '../lib/communications-api';

/** Off unless a build turns it on. */
export function aiReplyHintEnabled(): boolean {
  return import.meta.env.VITE_CRM_AI_REPLY_HINT_ENABLED === 'true';
}

export type AiReplyVerdict = 'no_reply' | 'attention' | 'review' | 'unrated';

/**
 * Reads the recommendation the assistant already stored; it never calls a model.
 * The server marks it stale as soon as any message, email or booking of this
 * client changes, and a stale answer is never shown as an answer.
 */
export function aiReplyVerdict(state: ClientAiState): { verdict: AiReplyVerdict; reason: string } | null {
  if (!state.enabled) return null;
  if (state.status !== 'ready' || state.is_stale || !state.next_action || state.next_action.is_stale) {
    return { verdict: 'unrated', reason: '' };
  }
  const { action_type: action, reason } = state.next_action;
  if (action === 'await_client' || action === 'no_action') return { verdict: 'no_reply', reason };
  // Anything else, including an action added later, keeps asking for a look.
  return { verdict: action === 'artist_review' ? 'review' : 'attention', reason };
}

/** Two polls of the conversation screen plus a margin. */
const MAX_AGE_MS = 30_000;

const COPY = {
  en: {
    no_reply: 'AI view of this client: no reply needed.',
    attention: 'AI view of this client: needs your action.',
    review: 'AI view of this client: please check it yourself.',
    unrated: 'AI has not assessed the latest messages yet.',
    note: 'A suggestion only. It changes no status and no reminder.',
    message_reply_required: 'AI opinion on the latest message here, from the recent client context: it needs a reply.',
    message_no_reply_needed: 'AI opinion on the latest message here, from the recent client context: no reply needed.',
  },
  ru: {
    no_reply: 'Мнение AI по клиенту: отвечать не нужно.',
    attention: 'Мнение AI по клиенту: нужно ваше действие.',
    review: 'Мнение AI по клиенту: проверьте сами.',
    unrated: 'AI ещё не оценил последние сообщения.',
    note: 'Только подсказка: статус и напоминания она не меняет.',
    message_reply_required: 'Мнение AI по последнему сообщению с учётом переписки: нужен ответ.',
    message_no_reply_needed: 'Мнение AI по последнему сообщению с учётом переписки: ответ не нужен.',
  },
} as const;

type MessageEvidence = Pick<ConversationAttention, 'ai_reply_state' | 'ai_reply_message_id' | 'ai_reply_message_body'>;

type ShownMessage = { id: string; direction: string; message_type: string; body: string | null };

/** These ask nothing of the studio, so they are never "the latest client message". */
const NOT_ACTIONABLE = ['reaction', 'unsupported', 'edit', 'revoke'];

/** The server's verdict, only if it is about the message the screen shows last. */
export function messageVerdict(evidence: MessageEvidence | null, messages: ReadonlyArray<ShownMessage>) {
  const latest = [...messages].reverse()
    .find((message) => message.direction === 'inbound' && !NOT_ACTIONABLE.includes(message.message_type));
  return evidence && latest && evidence.ai_reply_message_id === latest.id
    && evidence.ai_reply_message_body === latest.body
    ? evidence.ai_reply_state ?? null : null;
}

export function AiReplyHint({
  conversationId,
  artistId,
  clientId,
  messages,
  pulse,
  api,
  language,
  handledOutsideCrm = false,
}: {
  conversationId: string;
  artistId: string;
  clientId: string;
  /** The messages on screen: a new or edited one drops the old answer at once. */
  messages: ReadonlyArray<ShownMessage>;
  /** The screen's own refresh tick: asks again, so other channels are seen too. */
  pulse: number;
  api: {
    getClientAiState(artistId: string, clientId: string): Promise<ClientAiState>;
    getConversationAttention(conversationId: string): Promise<MessageEvidence | null>;
  };
  language: 'en' | 'ru';
  /** The screen already shows the latest message as handled. */
  handledOutsideCrm?: boolean;
}) {
  const key = JSON.stringify([conversationId, artistId, clientId, messages.map(({ id, direction, body }) => [id, direction, body])]);
  const [loaded, setLoaded] = useState<
    { key: string; state: ClientAiState; evidence: MessageEvidence | null; at: number } | null
  >(null);

  // Other messages, client or artist: forget the answer for good, so returning
  // to an earlier text cannot bring it back without a new read.
  const [cachedKey, setCachedKey] = useState(key);
  if (cachedKey !== key) {
    setCachedKey(key);
    setLoaded(null);
  }

  useEffect(() => {
    let live = true;
    Promise.all([api.getClientAiState(artistId, clientId), api.getConversationAttention(conversationId)])
      .then(([state, attention]) => {
        if (live) setLoaded({ key, state, evidence: attention, at: Date.now() });
      })
      // Unavailable means no hint; the CRM's own answer stays on screen.
      .catch(() => { if (live) setLoaded(null); });
    return () => { live = false; };
  }, [api, conversationId, artistId, clientId, key, pulse]);

  // Not shown: an answer fetched for other messages, or one that could not be
  // re-checked lately (a hanging read, a tab coming back from the background).
  const fresh = loaded?.key === key && Date.now() - loaded.at <= MAX_AGE_MS;
  const hint = fresh ? aiReplyVerdict(loaded.state) : null;
  if (!hint) return null;
  const copy = COPY[language];
  // The two reads are not one snapshot: a stale or missing assessment, or an
  // acknowledgement already on screen, outranks an earlier message verdict.
  const message = handledOutsideCrm || hint.verdict === 'unrated'
    ? null : messageVerdict(loaded!.evidence, messages);
  return (
    <div className="notice ai-reply-hint" data-verdict={hint.verdict}>
      {message ? <p data-message-verdict={message}>{copy[`message_${message}`]}</p> : null}
      <p>{copy[hint.verdict]}</p>
      {hint.reason ? <p>{hint.reason}</p> : null}
      <p><small>{copy.note}</small></p>
    </div>
  );
}
