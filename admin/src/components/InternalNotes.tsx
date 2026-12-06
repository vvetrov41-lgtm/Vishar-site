import { useRef, useState } from 'react';
import { EmptyState } from './StateViews';
import { formatDateTime } from '../lib/format';
import { useLanguage } from '../lib/i18n';
import type { InternalNote } from '../lib/types';

export function InternalNoteComposer({
  id, onSave, disabled = false, failureKey = 'enquiry.actionFailed',
}: {
  id: string;
  onSave: (body: string) => Promise<void>;
  disabled?: boolean;
  failureKey?: string;
}) {
  const { t } = useLanguage();
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const inFlight = useRef(false);

  async function save() {
    const value = body.trim();
    if (!value || disabled || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await onSave(value);
      setBody('');
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t(failureKey));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="client-note-composer">
      <label htmlFor={id}>{t('enquiry.addNote')}</label>
      <textarea id={id} value={body} disabled={busy || disabled}
        onChange={(event) => setBody(event.target.value)}
        placeholder={t('enquiry.notePlaceholder')} />
      {failure ? <p className="notice warn" role="alert">{failure}</p> : null}
      <div className="actions">
        <button type="button" disabled={disabled || busy || !body.trim()}
          onClick={() => { void save(); }}>
          {t('enquiry.saveNote')}
        </button>
      </div>
    </div>
  );
}

export function InternalNotesList({ notes, emptyTitle }: {
  notes: InternalNote[];
  emptyTitle: string;
}) {
  const { language } = useLanguage();
  if (notes.length === 0) return <EmptyState compact title={emptyTitle} />;
  return (
    <ul className="timeline" style={{ marginTop: 12 }}>
      {notes.map(note => (
        <li key={note.id}>
          <div style={{ whiteSpace: 'pre-wrap' }}>{note.body}</div>
          <div className="when">{formatDateTime(note.created_at, language)}</div>
        </li>
      ))}
    </ul>
  );
}
