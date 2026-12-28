// A failed availability read must not look like a free calendar. Day overrides
// are applied only by this search; the database does not refuse a booking
// outside them.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { CLIENT_ID, renderWithSession } from './fixtures';

const failed = { data: null, error: { code: 'PGRST000', message: 'boom' } };

async function open(rpcHandlers: NonNullable<Parameters<typeof renderWithSession>[1]['rpcHandlers']>) {
  renderWithSession(<App />, { role: 'owner', path: `/clients/${CLIENT_ID}`, rpcHandlers });
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  fireEvent.change(await screen.findByLabelText('Search from'), { target: { value: tomorrow } });
}

describe('booking when an availability read fails', () => {
  it('offers no times when day overrides could not be read, and a retry finds them', async () => {
    let down = true;
    await open({ list_artist_schedule_overrides: () => (down ? failed : { data: [], error: null }) });
    fireEvent.click(screen.getByRole('button', { name: 'Find free times' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/schedule overrides/i);
    expect(screen.queryByRole('button', { name: /free here/ })).not.toBeInTheDocument();

    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Find free times' }));
    expect(await screen.findAllByRole('button', { name: /free here/ })).not.toHaveLength(0);
  });

  it('says a manual time was not checked, and drops that once the check works', async () => {
    let down = true;
    await open({ list_booking_conflicts: () => (down ? failed : { data: [], error: null }) });
    // Opening manual entry fills in the next start by itself.
    fireEvent.click(screen.getByRole('button', { name: 'Enter a time myself' }));
    const check = await screen.findByRole('button', { name: 'Check this time' });
    fireEvent.click(check);
    const warning = await screen.findByText(/Overlaps could not be checked/);

    down = false;
    fireEvent.click(check);
    await waitFor(() => expect(warning).not.toBeInTheDocument());
  });
});
