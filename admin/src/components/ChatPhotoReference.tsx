// Copies a stored client photo from the chat into the references of the enquiry
// the conversation is linked to (#1586).
//
// It only does what the operator could already do by saving the photo and
// uploading it on the enquiry page: the same signed read of the private photo
// and the same prepare / upload / finalize of an enquiry reference. No new
// storage permission is involved, and the chat original is left alone.
//
// Off until a build sets VITE_CHAT_PHOTO_REFERENCES_ENABLED=true.

import { useState } from 'react';
import { useApi } from '../lib/session';
import type { Language } from '../lib/i18n';
import { copyPhotoToReferences, type ReferenceTarget } from '../lib/photo-reference';

export type { ReferenceTarget };

export function chatPhotoReferencesEnabled(): boolean {
  return import.meta.env.VITE_CHAT_PHOTO_REFERENCES_ENABLED === 'true';
}

const COPY = {
  en: {
    add: 'Add to enquiry references',
    adding: 'Adding…',
    added: 'In the enquiry references.',
    tooBig: 'Over 4 MB, so it cannot be a reference. The photo stays in the chat.',
    wrongEnquiry: 'The linked enquiry does not match this client. Add the photo on the enquiry page.',
    failed: 'Could not add the photo.',
  },
  ru: {
    add: 'В референсы заявки',
    adding: 'Добавляю…',
    added: 'В референсах заявки.',
    tooBig: 'Больше 4 МБ, поэтому в референсы не берётся. Фото остаётся в чате.',
    wrongEnquiry: 'Связанная заявка не совпадает с этим клиентом. Добавь фото на странице заявки.',
    failed: 'Не получилось добавить фото.',
  },
} as const;

export function ChatPhotoReference({ messageId, path, target, language }: {
  messageId: string;
  path: string;
  target: ReferenceTarget;
  language: Language;
}) {
  const api = useApi();
  const copy = COPY[language];
  const [state, setState] = useState<'idle' | 'busy' | 'added'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function loadPhoto(): Promise<Uint8Array | null> {
    const url = await api.messageMediaUrl(path, true);
    const response = url ? await fetch(url) : null;
    return response?.ok ? new Uint8Array(await response.arrayBuffer()) : null;
  }

  async function add() {
    setState('busy');
    setError(null);
    try {
      const result = await copyPhotoToReferences(api, target, `chat-${messageId}`, loadPhoto);
      setError(result === 'added' ? null
        : result === 'wrong_enquiry' ? copy.wrongEnquiry
          : result === 'too_big' ? copy.tooBig : copy.failed);
      setState(result === 'added' ? 'added' : 'idle');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.failed);
      setState('idle');
    }
  }

  if (state === 'added') return <span className="chat-note" role="status">{copy.added}</span>;

  return (
    <div className="chat-bubble-actions">
      <button type="button" className="link-button" disabled={state === 'busy'} onClick={() => { void add(); }}>
        {state === 'busy' ? copy.adding : copy.add}
      </button>
      {error ? <span className="chat-note warn" role="alert">{error}</span> : null}
    </div>
  );
}
