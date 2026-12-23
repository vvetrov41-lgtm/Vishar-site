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

export interface ReferenceTarget {
  enquiryId: string;
  artistId: string;
  clientId: string;
}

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

/** The type the bytes really are; the stored name and headers are not trusted. */
function imageType(bytes: Uint8Array): { mime: string; extension: string } | null {
  const head = bytes.subarray(0, 12);
  const text = String.fromCharCode(...head);
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { mime: 'image/jpeg', extension: 'jpg' };
  if (text.startsWith('\x89PNG')) return { mime: 'image/png', extension: 'png' };
  if (text.startsWith('RIFF') && text.slice(8) === 'WEBP') return { mime: 'image/webp', extension: 'webp' };
  return null;
}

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

  async function copyToEnquiry(): Promise<string | null> {
    const enquiry = await api.getEnquiry(target.enquiryId);
    if (!enquiry || enquiry.artist_id !== target.artistId || enquiry.client_id !== target.clientId) {
      return copy.wrongEnquiry;
    }

    // The message id in the file name is what stops a second press, or a
    // press after a lost response, from creating the same reference twice.
    const files = await api.listEnquiryFiles(target.enquiryId);
    const earlier = files.filter((file) => file.original_filename?.startsWith(`chat-${messageId}.`));
    if (earlier.some((file) => file.upload_state === 'ready')) return null;

    const url = await api.messageMediaUrl(path, true);
    const response = url ? await fetch(url) : null;
    if (!response?.ok) return copy.failed;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > 4 * 1024 * 1024) return copy.tooBig;
    const type = imageType(bytes);
    if (!type) return copy.failed;
    const file = new File([bytes], `chat-${messageId}.${type.extension}`, { type: type.mime });
    // A row left pending may or may not have its object: fill the same row.
    if (earlier[0]) await api.resumeEnquiryReference(earlier[0], file);
    else await api.addEnquiryReference(target.enquiryId, file);
    return null;
  }

  async function add() {
    setState('busy');
    setError(null);
    try {
      const problem = await copyToEnquiry();
      setError(problem);
      setState(problem ? 'idle' : 'added');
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
