// Route body for the dormant queue. It reads no client record: a row links to
// the page that already shows that client or conversation.
import { NextActionQueue } from '../components/NextActionQueue';
import { useArtistScope } from '../lib/artist-scope';
import { useLanguage } from '../lib/i18n';
import type { UnitRef } from '../lib/next-action-queue';
import { useSession } from '../lib/session';

const COPY = {
  en: { choose: 'Choose one artist to see the queue.', client: 'Open client', conversation: 'Open conversation',
    pilot: 'Read-only pilot. Check account identity, message freshness and bank matches manually when evidence is incomplete.' },
  ru: { choose: 'Выберите одного артиста, чтобы увидеть очередь.', client: 'Открыть клиента', conversation: 'Открыть переписку',
    pilot: 'Пилот только для чтения. При недостатке данных проверьте аккаунт, актуальность сообщений и банковские операции вручную.' },
} as const;

export function NextActionsPage() {
  const { api } = useSession();
  const { artists, selectedArtistId } = useArtistScope();
  const { language } = useLanguage();
  const copy = COPY[language];
  const artistId = selectedArtistId ?? (artists.length === 1 ? artists[0]!.id : null);
  if (!api || !artistId) return <p>{copy.choose}</p>;
  const link = (unit: UnitRef) => unit.kind === 'client'
    ? <a href={`#/clients/${unit.id}`}>{copy.client}</a>
    : <a href={`#/inbox/${unit.id}`}>{copy.conversation}</a>;
  return <>
    <p className="muted">{copy.pilot}</p>
    <NextActionQueue artistId={artistId} language={language} read={api.readNextActionQueuePage} labelFor={link} />
  </>;
}
