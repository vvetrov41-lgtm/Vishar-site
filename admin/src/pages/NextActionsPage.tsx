// Route body for the dormant queue. It reads no client record: a row links to
// the page that already shows that client or conversation.
import { NextActionQueue } from '../components/NextActionQueue';
import { useArtistScope } from '../lib/artist-scope';
import { useLanguage } from '../lib/i18n';
import type { UnitRef } from '../lib/next-action-queue';
import { useSession } from '../lib/session';

const COPY = {
  en: { choose: 'Choose one artist to see the queue.', client: 'Open client', conversation: 'Open conversation' },
  ru: { choose: 'Выберите одного артиста, чтобы увидеть очередь.', client: 'Открыть клиента', conversation: 'Открыть переписку' },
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
  return <NextActionQueue artistId={artistId} language={language} read={api.readNextActionQueuePage} labelFor={link} />;
}
