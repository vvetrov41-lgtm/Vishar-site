// On-request translation for the Messages screens.
//
// Two directions only: a client's message into Russian for the artist to
// read, and the artist's own Russian reply into English for the composer.
// Nothing is stored, queued or sent here. The original always stays on
// screen; a translated reply only fills the composer, and sending still goes
// through the existing review-then-send path.
//
// The Worker checks the operator's session against the named conversation or
// client under row level security before any text reaches a model.

import type { CrmClient } from './api';

const ORIGIN = 'https://api.vishartattoo.com';
const PATH = '/crm/message-translate';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const MAX_TRANSLATE_CHARS = 4000;

export type TranslateTarget = 'ru' | 'en';
export type TranslateScope = { conversationId: string } | { clientId: string };

export type TranslateFailure = 'too_long' | 'nothing_to_translate' | 'access_denied' | 'unavailable';

export class TranslateError extends Error {
  constructor(readonly reason: TranslateFailure) { super(reason); }
}

const FAILURES: Record<string, TranslateFailure> = {
  text_too_long: 'too_long',
  nothing_to_translate: 'nothing_to_translate',
  access_denied: 'access_denied',
};

export function createMessageTranslateApi(
  client: CrmClient,
  fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  let availability: Promise<boolean> | null = null;
  return {
    /**
     * Whether the Worker serves translations. The route answers 404 without
     * CORS headers while MESSAGE_TRANSLATION_ENABLED is off, so the browser
     * rejects the probe and the buttons stay hidden. Asked once per session.
     */
    messageTranslationAvailable(): Promise<boolean> {
      availability ??= fetcher(ORIGIN + PATH, { method: 'OPTIONS', cache: 'no-store' })
        .then((response) => response.ok)
        .catch(() => false);
      return availability;
    },

    async translateMessage(scope: TranslateScope, text: string, target: TranslateTarget): Promise<string> {
      const trimmed = text.trim();
      if (!trimmed) throw new TranslateError('nothing_to_translate');
      if (trimmed.length > MAX_TRANSLATE_CHARS) throw new TranslateError('too_long');
      const scopeBody = 'conversationId' in scope
        ? { conversation_id: scope.conversationId }
        : { client_id: scope.clientId };
      const id = Object.values(scopeBody)[0];
      if (!UUID.test(id)) throw new TranslateError('unavailable');
      const session = await client.auth.getSession();
      const jwt = session.data?.session?.access_token;
      if (session.error || !jwt) throw new TranslateError('access_denied');
      let response: Response;
      try {
        response = await fetcher(ORIGIN + PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + jwt },
          body: JSON.stringify({ ...scopeBody, target, text: trimmed }),
          cache: 'no-store',
        });
      } catch {
        throw new TranslateError('unavailable');
      }
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        const code = json && typeof json.error === 'string' ? json.error : '';
        throw new TranslateError(FAILURES[code] ?? 'unavailable');
      }
      if (!json || json.ok !== true || typeof json.translation !== 'string' || !json.translation.trim()) {
        throw new TranslateError('unavailable');
      }
      return json.translation.trim();
    },
  };
}

export type MessageTranslateApi = ReturnType<typeof createMessageTranslateApi>;

/**
 * Split a long letter into pieces the translation route accepts, at paragraph,
 * then line, then word boundaries, so a whole letter can be translated instead
 * of only its beginning. Returns null when it would take more than `maxPieces`
 * requests: the caller then says the letter is too long rather than
 * translating part of it.
 */
export function translationPieces(text: string, max = MAX_TRANSLATE_CHARS, maxPieces = 4): string[] | null {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = window.lastIndexOf('\n\n');
    if (cut < max / 2) cut = window.lastIndexOf('\n');
    if (cut < max / 2) cut = window.lastIndexOf(' ');
    if (cut < max / 2) cut = max;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
    if (pieces.length >= maxPieces) return null;
  }
  if (rest) pieces.push(rest);
  return pieces;
}
