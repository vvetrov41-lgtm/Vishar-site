// A client photo stored from WhatsApp or Instagram (specs/messages-media).
//
// The thumbnail comes from a short-lived signed URL of the private
// `communication-media` bucket; storage RLS decides who may read it. A tap
// mints a fresh URL and opens the full-screen viewer inside the CRM, so it
// also works in in-app browsers where a new tab cannot be relied on.

import { useEffect, useRef, useState } from 'react';
import { useApi } from '../lib/session';
import { ReferenceViewer } from './SignedImage';

export interface MessagePhotoCopy {
  photoAlt: string;
  photoOpen: string;
  photoLoading: string;
  photoFailed: string;
  photoClose: string;
}

export function MessagePhoto({ path, copy }: { path: string; copy: MessagePhotoCopy }) {
  const api = useApi();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [viewerUrl, setViewerUrl] = useState<string | null>(null);
  // A lazy image far up the chat may first load after its URL expired: sign
  // once more before calling the photo unavailable.
  const resigned = useRef(false);

  useEffect(() => {
    let cancelled = false;
    resigned.current = false;
    setUrl(null);
    setFailed(false);
    api.messageMediaUrl(path)
      .then((signed) => { if (!cancelled) { if (signed) setUrl(signed); else setFailed(true); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [api, path]);

  async function reload() {
    if (resigned.current) { setFailed(true); return; }
    resigned.current = true;
    try {
      const fresh = await api.messageMediaUrl(path, true);
      if (fresh) setUrl(fresh); else setFailed(true);
    } catch {
      setFailed(true);
    }
  }

  async function open() {
    try {
      const fresh = await api.messageMediaUrl(path, true);
      if (!fresh) { setFailed(true); return; }
      setUrl(fresh);
      setViewerUrl(fresh);
    } catch {
      setFailed(true);
    }
  }

  if (failed) return <div className="chat-photo-note">{copy.photoFailed}</div>;
  if (!url) return <div className="chat-photo chat-photo-placeholder" role="status" aria-label={copy.photoLoading} />;

  return (
    <>
      <button
        type="button"
        className="chat-photo"
        aria-label={copy.photoOpen}
        title={copy.photoOpen}
        onClick={() => { void open(); }}
      >
        <img src={url} alt={copy.photoAlt} loading="lazy" decoding="async" onError={() => { void reload(); }} />
      </button>
      {viewerUrl ? (
        <ReferenceViewer url={viewerUrl} alt={copy.photoAlt} closeLabel={copy.photoClose} onClose={() => setViewerUrl(null)} />
      ) : null}
    </>
  );
}
