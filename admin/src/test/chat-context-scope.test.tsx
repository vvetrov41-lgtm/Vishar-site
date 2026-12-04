import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ClientContextStrip } from '../components/ClientContextStrip';
import { CLIENT_ID, PROJECT, KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

describe('conversation client context artist boundary', () => {
  it('queries each record set for the conversation artist and excludes a different artist’s project', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<ClientContextStrip clientId={CLIENT_ID} artistId={VLADIMIR_ARTIST_ID} />, {
      role: 'owner', queryCalls,
      tableRows: { projects: [
        { ...PROJECT, artist_id: KRISTINA_ARTIST_ID, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', title: 'Other artist project', updated_at: '2026-11-30T10:00:00Z' },
        { ...PROJECT, title: 'Conversation artist project' },
      ] },
    });
    expect(await screen.findByText('Conversation artist project')).toBeInTheDocument();
    expect(screen.queryByText('Other artist project')).not.toBeInTheDocument();
    for (const table of ['enquiries', 'projects', 'sessions', 'follow_ups']) {
      expect(queryCalls).toContainEqual({ table, method: 'eq', args: ['artist_id', VLADIMIR_ARTIST_ID] });
    }
  });
});
