import { useEffect, useState } from 'react';
import type { ClientAiState } from '../lib/ai-intake-api';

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

const COPY = {
  en: {
    no_reply: 'AI view of this client: no reply needed.',
    attention: 'AI view of this client: needs your action.',
    review: 'AI view of this client: please check it yourself.',
    unrated: 'AI has not assessed the latest messages yet.',
    note: 'A suggestion only. It changes no status and no reminder.',
  },
  ru: {
    no_reply: 'Мнение AI по клиенту: отвечать не нужно.',
    attention: 'Мнение AI по клиенту: нужно ваше действие.',
    review: 'Мнение AI по клиенту: проверьте сами.',
    unrated: 'AI ещё не оценил последние сообщения.',
    note: 'Только подсказка: статус и напоминания она не меняет.',
  },
} as const;

export function AiReplyHint({
  artistId,
  clientId,
  revision,
  api,
  language,
}: {
  artistId: string;
  clientId: string;
  revision: string;
  api: { getClientAiState(artistId: string, clientId: string): Promise<ClientAiState> };
  language: 'en' | 'ru';
}) {
  const key = `${artistId}:${clientId}:${revision}`;
  const [loaded, setLoaded] = useState<{ key: string; state: ClientAiState } | null>(null);

  useEffect(() => {
    let live = true;
    api.getClientAiState(artistId, clientId)
      .then((state) => { if (live) setLoaded({ key, state }); })
      // Unavailable means no hint; the CRM's own answer stays on screen.
      .catch(() => { if (live) setLoaded(null); });
    return () => { live = false; };
  }, [api, artistId, clientId, key]);

  // An answer fetched for an earlier set of messages is not shown.
  const hint = loaded?.key === key ? aiReplyVerdict(loaded.state) : null;
  if (!hint) return null;
  const copy = COPY[language];
  return (
    <div className="notice ai-reply-hint" data-verdict={hint.verdict}>
      <p>{copy[hint.verdict]}</p>
      {hint.reason ? <p>{hint.reason}</p> : null}
      <p><small>{copy.note}</small></p>
    </div>
  );
}
