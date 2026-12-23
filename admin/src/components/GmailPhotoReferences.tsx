// Photos from the client's incoming letters, added to an enquiry's references
// one at a time on request (#1586). The letters are only read: nothing is
// imported until the operator presses a button, and the mail stays as it is.
//
// Off until a build sets VITE_GMAIL_PHOTO_REFERENCES_ENABLED=true, and the
// Gmail Worker has its own switch.

import { useEffect, useRef, useState } from 'react';
import { ReferenceViewer } from './SignedImage';
import { useApi, useSession } from '../lib/session';
import { can } from '../lib/permissions';
import type { GmailClientImage } from '../lib/email-api';
import type { Language } from '../lib/i18n';
import { copyPhotoToReferences, type ReferenceTarget } from '../lib/photo-reference';

const COPY = {
  en: {
    show: 'Photos from their emails',
    loading: 'Reading their letters…',
    none: 'No photos in their recent letters.',
    view: 'View',
    close: 'Close',
    add: 'Add to enquiry references',
    adding: 'Adding…',
    added: 'In the enquiry references.',
    tooBig: 'Over 4 MB, so it cannot be a reference. The photo stays in the email.',
    wrongEnquiry: 'This enquiry does not match the client.',
    reconnect: 'Gmail needs to be reconnected in Integrations.',
    failed: 'Could not get the photo from Gmail.',
  },
  ru: {
    show: 'Фото из писем клиента',
    loading: 'Читаю письма…',
    none: 'В последних письмах клиента фото нет.',
    view: 'Посмотреть',
    close: 'Закрыть',
    add: 'В референсы заявки',
    adding: 'Добавляю…',
    added: 'В референсах заявки.',
    tooBig: 'Больше 4 МБ, поэтому в референсы не берётся. Фото остаётся в письме.',
    wrongEnquiry: 'Эта заявка не совпадает с клиентом.',
    reconnect: 'Gmail нужно переподключить в «Интеграциях».',
    failed: 'Не получилось получить фото из Gmail.',
  },
} as const;

export function gmailPhotoReferencesEnabled(): boolean {
  return import.meta.env.VITE_GMAIL_PHOTO_REFERENCES_ENABLED === 'true';
}

type Copy = { readonly [K in keyof (typeof COPY)['en']]: string };

function failure(cause: unknown, copy: Copy): string {
  const code = cause instanceof Error ? cause.message : '';
  if (code === 'gmail_reconnect_required') return copy.reconnect;
  if (code === 'gmail_image_too_large') return copy.tooBig;
  if (code.startsWith('gmail_')) return copy.failed;
  return code || copy.failed;
}

/** False once unmounted, so a download that lands afterwards is dropped. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return alive;
}

function GmailPhoto({ image, target, copy, onAdded }: {
  image: GmailClientImage;
  target: ReferenceTarget;
  copy: Copy;
  onAdded?: () => void;
}) {
  const api = useApi();
  const [state, setState] = useState<'idle' | 'busy' | 'added'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [viewer, setViewer] = useState<string | null>(null);
  const alive = useAlive();

  // The preview lives in memory only and is released with the viewer.
  useEffect(() => () => { if (viewer) URL.revokeObjectURL(viewer); }, [viewer]);

  async function view() {
    setError(null);
    try {
      const bytes = await api.readGmailImage(target.enquiryId, image.ref);
      if (alive.current) setViewer(URL.createObjectURL(new Blob([bytes as BlobPart])));
    } catch (cause) {
      setError(failure(cause, copy));
    }
  }

  async function add() {
    setState('busy');
    setError(null);
    try {
      const result = await copyPhotoToReferences(api, target, `gmail-${image.ref}`, async () => {
        const bytes = await api.readGmailImage(target.enquiryId, image.ref);
        return alive.current ? bytes : null; // never upload for a scope that is gone
      });
      if (!alive.current) return;
      if (result === 'added') {
        setState('added');
        onAdded?.();
        return;
      }
      setError(result === 'wrong_enquiry' ? copy.wrongEnquiry : result === 'too_big' ? copy.tooBig : copy.failed);
    } catch (cause) {
      setError(failure(cause, copy));
    }
    setState('idle');
  }

  return (
    <div className="row">
      <div className="title">{image.filename}</div>
      <div className="meta">
        <span>{[image.sent_at?.slice(0, 10), `${Math.max(1, Math.round(image.byte_size / 1024))} KB`, image.subject]
          .filter(Boolean).join(' · ')}</span>
        {image.too_large ? <span className="chat-note warn">{copy.tooBig}</span> : (
          <>
            <button type="button" className="link-button" onClick={() => { void view(); }}>{copy.view}</button>
            {state === 'added' ? <span className="chat-note" role="status">{copy.added}</span> : (
              <button type="button" disabled={state === 'busy'} onClick={() => { void add(); }}>
                {state === 'busy' ? copy.adding : copy.add}
              </button>
            )}
          </>
        )}
        {error ? <span className="chat-note warn" role="alert">{error}</span> : null}
      </div>
      {viewer ? (
        <ReferenceViewer url={viewer} alt={image.filename} closeLabel={copy.close} onClose={() => setViewer(null)} />
      ) : null}
    </div>
  );
}

interface Props {
  target: ReferenceTarget;
  language: Language;
  onAdded?: () => void;
}

export function GmailPhotoReferences(props: Props) {
  const { profile } = useSession();
  if (!gmailPhotoReferencesEnabled() || !profile || !can(profile.role, 'manageEnquiryFiles')) return null;
  // Everything fetched belongs to one operator, enquiry, artist and client. A
  // change to any of them (a re-linked enquiry) remounts, dropping the list,
  // the previews and whatever is still on its way.
  const { enquiryId, artistId, clientId } = props.target;
  return <ScopedPhotos key={[profile.id, profile.role, enquiryId, artistId, clientId].join(':')} {...props} />;
}

function ScopedPhotos({ target, language, onAdded }: Props) {
  const api = useApi();
  const copy = COPY[language];
  const [images, setImages] = useState<GmailClientImage[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setImages(await api.listGmailImages(target.enquiryId));
    } catch (cause) {
      setError(failure(cause, copy));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ marginTop: 12 }}>
      {images === null ? (
        <button type="button" disabled={loading} onClick={() => { void load(); }}>
          {loading ? copy.loading : copy.show}
        </button>
      ) : images.length === 0 ? <p className="chat-note">{copy.none}</p> : (
        <div className="list">
          {images.map((image) => (
            <GmailPhoto key={`${target.enquiryId}:${image.ref}`} image={image} target={target} copy={copy} onAdded={onAdded} />
          ))}
        </div>
      )}
      {error ? <p className="chat-note warn" role="alert">{error}</p> : null}
    </div>
  );
}
