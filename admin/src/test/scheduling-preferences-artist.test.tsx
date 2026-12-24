// Working hours belong to one artist. An edit left unsaved for one must not be
// on screen, or saveable, after switching to the other.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

describe('scheduling preferences across artists', () => {
  it('drops an unsaved edit when the artist changes', async () => {
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];
    renderWithSession(<App />, { role: 'owner', path: '/availability', rpcCalls });
    const scope = await screen.findByLabelText('Artist');
    await waitFor(() => expect(scope).toBeEnabled());
    fireEvent.change(scope, { target: { value: VLADIMIR_ARTIST_ID } });
    const earliest = () => screen.getByLabelText('Tattoo sessions start no earlier than');
    await waitFor(() => expect(earliest()).toBeInTheDocument());
    const usual = (earliest() as HTMLInputElement).value;
    fireEvent.change(earliest(), { target: { value: '13:30' } });
    const save = () => screen.getByRole('button', { name: 'Save' });
    expect(save()).toBeEnabled();

    fireEvent.change(scope, { target: { value: KRISTINA_ARTIST_ID } });
    await waitFor(() => expect(rpcCalls.some((call) => call.name === 'get_artist_scheduling_preferences'
      && call.args?.p_artist_id === KRISTINA_ARTIST_ID)).toBe(true));
    await waitFor(() => expect(earliest()).toHaveValue(usual));
    expect(save()).toBeDisabled();
    expect(rpcCalls.filter((call) => call.name === 'set_artist_scheduling_preferences')).toHaveLength(0);
  });
});
