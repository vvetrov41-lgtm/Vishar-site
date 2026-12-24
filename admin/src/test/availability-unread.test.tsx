import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { App } from '../App';
import { KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

const soon = new Date(Date.now() + 7 * 86_400_000);
const block = (artistId: string, note: string) => ({
  block_id: `block-${artistId}`, artist_id: artistId, block_kind: 'holiday', note, is_all_day: false,
  start_at: soon.toISOString(), end_at: new Date(soon.getTime() + 3_600_000).toISOString(),
});
const ok = (data: unknown) => ({ data, error: null });
const refused = { data: null, error: { code: 'PGRST000', message: 'boom' } };
const preferences = (artistId: string, latest: string) => ({
  artist_id: artistId, tattoo_earliest_start: '10:00', tattoo_latest_finish: latest,
  tattoo_preferred_starts: ['10:00'], consultation_earliest_start: '10:00', consultation_latest_finish: '18:00',
  consultation_during_tattoo: false, max_concurrent_consultations: 1,
});

async function choose(artistId: string) {
  await waitFor(() => expect(document.querySelector(`#artist-scope option[value="${artistId}"]`)).not.toBeNull());
  fireEvent.change(document.querySelector('#artist-scope')!, { target: { value: artistId } });
}

function open(handlers: Parameters<typeof renderWithSession>[1]['rpcHandlers']) {
  renderWithSession(<App />, { role: 'owner', path: '/availability', rpcHandlers: handlers });
}

describe('time off that could not be read', () => {
  it('is not reported as no time off, and a retry reads it', async () => {
    let fail = true;
    open({ list_artist_availability_blocks: () => (fail ? refused : ok([])) });
    await choose(VLADIMIR_ARTIST_ID);

    await screen.findByRole('alert');
    await waitFor(() => expect(screen.queryByText('Loading availability...')).not.toBeInTheDocument());
    expect(screen.queryByText('No upcoming availability blocks.')).not.toBeInTheDocument();
    expect(screen.getByText('Time off could not be read.')).toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No upcoming availability blocks.')).toBeInTheDocument();
    expect(screen.queryByText('Time off could not be read.')).not.toBeInTheDocument();
  });

  it("never shows one artist's time off under another", async () => {
    let answerKristina!: (value: typeof refused) => void;
    open({
      list_artist_availability_blocks: (args) => (args?.p_artist_id === VLADIMIR_ARTIST_ID
        ? ok([block(VLADIMIR_ARTIST_ID, 'Vladimir holiday')])
        : new Promise((resolve) => { answerKristina = resolve; })),
    });
    await choose(VLADIMIR_ARTIST_ID);
    await screen.findByText('Vladimir holiday');

    await choose(KRISTINA_ARTIST_ID);
    await waitFor(() => expect(answerKristina).toBeTypeOf('function'));
    expect(screen.queryByText('Vladimir holiday')).not.toBeInTheDocument();
    expect(screen.queryByText('No upcoming availability blocks.')).not.toBeInTheDocument();

    answerKristina(refused);
    await screen.findByText('Time off could not be read.');
    expect(screen.queryByText('Vladimir holiday')).not.toBeInTheDocument();
  });

  it("drops one artist's unsaved booking boundaries when the artist changes", async () => {
    open({
      list_artist_availability_blocks: () => ok([]),
      get_artist_scheduling_preferences: (args) => ok(preferences(
        String(args?.p_artist_id), args?.p_artist_id === VLADIMIR_ARTIST_ID ? '20:00' : '18:30')),
    });
    await choose(VLADIMIR_ARTIST_ID);
    fireEvent.change(await screen.findByDisplayValue('20:00'), { target: { value: '21:15' } });

    await choose(KRISTINA_ARTIST_ID);
    expect(await screen.findByDisplayValue('18:30')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('21:15')).not.toBeInTheDocument();
  });
});
