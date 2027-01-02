import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useSession } from '../lib/session';
import { InstagramConnectionsPage } from '../pages/InstagramConnectionsPage';
import type { ManualReelReading } from '../lib/instagram-connections-api';

vi.mock('../lib/session', () => ({ useSession: vi.fn() }));
vi.mock('../lib/i18n', () => ({
  useLanguage: () => ({ language: 'en', t: (key: string) => key }),
}));

it('does not render a pending old artist Reel observation after access scope changes', async () => {
  const artist = { id: 'artist-1', slug: 'artist-one', display_name: 'Artist One', is_active: true };
  const membership = { artist_id: artist.id, is_active: true, can_manage_integrations: true };
  const profile = { id: 'profile-1', role: 'booking_manager', is_active: true };
  let resolveReading!: (rows: ManualReelReading[]) => void;
  const pendingReading = new Promise<ManualReelReading[]>(resolve => { resolveReading = resolve; });
  const api = {
    instagramConnectorConfigured: true,
    listAccessibleArtists: vi.fn(async () => [artist]),
    listInstagramIntegrations: vi.fn(async () => []),
    instagramConnectionStatus: vi.fn(async () => ({
      artist_id: artist.id, is_enabled: true, connected: true, insights_granted: true,
      manual_observation_available: true, token_expires_at: '2027-03-01T00:00:00Z',
    })),
    listManualReelObservations: vi.fn(() => pendingReading),
  };
  const session = (accessKey: string, memberships = [membership]) => {
    vi.mocked(useSession).mockReturnValue({ api, profile, accessKey, memberships } as any);
  };
  session('scope-1');
  const { rerender } = render(<InstagramConnectionsPage />);
  const listButton = await screen.findByRole('button', { name: 'Read scheduled Reel observations' });
  fireEvent.click(listButton);
  expect(api.listManualReelObservations).toHaveBeenCalledWith(artist.id);

  // Same profile and artist, new access generation: no pending old request
  // may populate the new view, even if both generations allow the artist.
  session('scope-2');
  rerender(<InstagramConnectionsPage />);
  await screen.findByRole('button', { name: 'Read scheduled Reel observations' });
  await act(async () => resolveReading([{
    mediaId: '18000000000000123', publishedAt: '2027-01-01T00:00:00Z',
    ageHours: 24, status: 'pending', snapshot: null,
  }]));
  expect(screen.queryByText(/18000000000000123/)).not.toBeInTheDocument();

  // Current membership is decisive even before an async reload returns.
  session('scope-2', []);
  rerender(<InstagramConnectionsPage />);
  expect(screen.queryByText('Artist One')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Read scheduled Reel observations' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Check one published Reel' })).not.toBeInTheDocument();
});
