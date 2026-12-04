import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { ARTIST_SCOPE_STORAGE_KEY } from '../lib/artist-scope';
import { KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

describe('list artist scope', () => {
  it.each([
    ['/enquiries?view=board', 'enquiries'],
    ['/projects', 'projects'],
  ])('hides previous artist records on %s during a delayed read', async (path, table) => {
    window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    const tableBarrier: Record<string, Promise<void>> = {};
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path, tableBarrier, queryCalls,
      accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
    });
    const selector = await screen.findByLabelText('Artist');
    await screen.findByRole('option', { name: 'Kristina Vishar' });
    expect(await screen.findByText('Fixture Client')).toBeInTheDocument();
    let finish!: () => void;
    tableBarrier[table] = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.change(selector, { target: { value: KRISTINA_ARTIST_ID } });
      expect(screen.queryByText('Fixture Client')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: /Move Fixture Client/ })).not.toBeInTheDocument();
      await waitFor(() => expect(queryCalls).toContainEqual({
        table, method: 'eq', args: ['artist_id', KRISTINA_ARTIST_ID],
      }));
    } finally {
      delete tableBarrier[table];
      await act(async () => finish());
      window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    }
    await waitFor(() => expect(screen.queryByText('Fixture Client')).not.toBeInTheDocument());
  });
});
