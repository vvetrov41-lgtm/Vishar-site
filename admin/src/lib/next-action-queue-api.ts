// The one call of the dormant queue screen. The function it names exists only in
// specs/next-action-authority/draft, so it must not run before a migration does.
import type { CrmClient } from './api';
import type { ReadQueuePage } from './next-action-queue';

export function createNextActionQueueApi(client: CrmClient) {
  const readNextActionQueuePage: ReadQueuePage = async (artistId, after) => {
    const result = await client.rpc('read_next_action_queue', {
      p_artist_id: artistId,
      p_after_kind: after?.kind ?? null,
      p_after_id: after?.id ?? null,
    });
    if (result.error) {
      // The screen words its own failure; the database message is not shown.
      throw new Error('next action queue read failed');
    }
    return result.data;
  };
  return { readNextActionQueuePage };
}

export type NextActionQueueApi = ReturnType<typeof createNextActionQueueApi>;
