// The goal rings on Statistics. Reads the private configuration and renders
// nothing without a complete one, so for everyone else the page is unchanged.

import { useState } from 'react';
import { useAsync } from './AsyncData';
import { FinanceGoals } from './FinanceGoals';
import { useArtistScope } from '../lib/artist-scope';
import { parseGoalVersions } from '../lib/finance-goals';
import type { FinanceGoalsAnswer } from '../lib/finance-goals-api';
import { useApi } from '../lib/session';

export function StatisticsFinanceGoals() {
  const api = useApi();
  const { artists, selectedArtistId } = useArtistScope();
  // Two artists are needed, so a solo viewer costs no request.
  const possible = artists.length > 1;
  // Read again after each record. Unlike reload, this keeps keyboard focus.
  const [records, setRecords] = useState(0);
  const { data } = useAsync<FinanceGoalsAnswer | null>(
    () => (possible ? api.loadFinanceGoals() : Promise.resolve(null)),
    [api, possible, records],
  );
  const people = parseGoalVersions(data?.versions)?.[0].participants;
  // Choosing an artist outside the pair hides a card that is not about them.
  if (!data || !people || (selectedArtistId && !people.some((one) => one.artistId === selectedArtistId))) return null;

  return (
    <FinanceGoals
      versions={data.versions}
      scope={artists.map((artist) => ({ id: artist.id, name: artist.display_name }))}
      load={async (window, artistIds) => ({ statistics: await api.loadStatistics({ window, artistIds }) })}
      reservePlan={data.plan}
      onReserveEvent={data.mayRecord
        ? (event) => api.recordRentReserveEvent(data.workspaceId, event).finally(() => setRecords((count) => count + 1))
        : undefined}
    />
  );
}
