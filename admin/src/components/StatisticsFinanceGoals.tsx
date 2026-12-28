// The goal rings on Statistics. Reads the private configuration and renders
// nothing without a complete one, so for everyone else the page is unchanged.
//
// An answer belongs to the viewer and scope it was read for. Another viewer or
// scope hides it in the same render; a failed or refused read replaces it.

import { useRef, useState } from 'react';
import { useAsync } from './AsyncData';
import { FinanceGoals } from './FinanceGoals';
import { ErrorState } from './StateViews';
import { useArtistScope } from '../lib/artist-scope';
import { parseGoalVersions } from '../lib/finance-goals';
import type { FinanceGoalsAnswer } from '../lib/finance-goals-api';
import { financeGoalsCopy } from '../lib/finance-goals-copy';
import { useLanguage } from '../lib/i18n';
import { useApi, useSession } from '../lib/session';

interface ScopedAnswer {
  viewer: string | null;
  answer: FinanceGoalsAnswer | null;
  /** The read failed after this same viewer had seen the card. */
  lost?: boolean;
}

export function StatisticsFinanceGoals() {
  const api = useApi();
  const { language } = useLanguage();
  const { state, profile, email, memberships } = useSession();
  const { artists, selectedArtistId, loading, error } = useArtistScope();
  // Two artists are needed, so a solo viewer costs no request.
  const viewer = state === 'active' && profile?.is_active && !loading && !error && artists.length > 1
    ? JSON.stringify([profile.id, profile.role, email, memberships.map((one) => JSON.stringify(one)).sort(), artists.map((one) => one.id)])
    : null;
  const seenBy = useRef<string | null>(null);
  // Read again after each record. Unlike reload, this keeps keyboard focus.
  const [reads, setReads] = useState(0);
  const readAgain = () => setReads((count) => count + 1);
  const { data } = useAsync<ScopedAnswer>(
    async () => {
      if (!viewer) return { viewer, answer: null };
      try {
        const answer = await api.loadFinanceGoals();
        seenBy.current = answer ? viewer : null;
        return { viewer, answer };
      } catch {
        return { viewer, answer: null, lost: seenBy.current === viewer };
      }
    },
    // The session hands out a new profile each time it is checked, so a check
    // reads again even when nothing about the viewer changed.
    [api, viewer, profile, reads],
  );
  if (!viewer || data?.viewer !== viewer) return null;
  if (data.lost) {
    const copy = financeGoalsCopy[language];
    return (
      <section className="card finance-goals" aria-label={copy.title}>
        <ErrorState message={copy.unavailable} onRetry={readAgain} />
      </section>
    );
  }
  const { answer } = data;
  const people = parseGoalVersions(answer?.versions)?.[0].participants;
  // Choosing an artist outside the pair hides a card that is not about them.
  if (!answer || !people || (selectedArtistId && !people.some((one) => one.artistId === selectedArtistId))) return null;

  return (
    <FinanceGoals
      // Month, open ring, figures and a half-typed amount never cross a scope.
      key={JSON.stringify([viewer, answer.workspaceId, people.map((one) => one.artistId)])}
      versions={answer.versions}
      scope={artists.map((artist) => ({ id: artist.id, name: artist.display_name }))}
      load={async (window, artistIds) => ({ statistics: await api.loadStatistics({ window, artistIds }) })}
      reservePlan={answer.plan}
      onReserveEvent={answer.mayRecord
        ? (event) => api.recordRentReserveEvent(answer.workspaceId, event).finally(readAgain)
        : undefined}
    />
  );
}
