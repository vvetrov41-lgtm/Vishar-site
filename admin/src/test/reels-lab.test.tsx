import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { compareReels, readReelPackage, type ReelItem, type ReelReading } from '../lib/reel-lab';
import { useSession } from '../lib/session';
import { ReelsLabPage } from '../pages/ReelsLabPage';

vi.mock('../lib/session', () => ({ useSession: vi.fn() }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en', t: (key: string) => key }) }));

const item = (position: number, change: Partial<ReelItem> = {}): ReelItem => ({
  id: `item-${position}`, position, variant_id: 'a'.repeat(64), render_sha256: 'b'.repeat(64), duration_ms: 9000, style: 'reveal_first',
  tempo_bpm: 80, caption: 'Caption', cover_ms: 0, audio: { source: 'none' }, scheduled_at: null, state: 'draft', uploaded: true,
  has_file: true, media_id: null, published_at: null, error_code: null, placement: null, graduated_at: null, ...change,
});
const reading = (media_id: string, age_hours: 24 | 72, reach: number, skip: number, saved: number, change: Partial<ReelReading> = {}): ReelReading => ({
  media_id, age_hours, status: 'captured', audience: 'non_followers', ...change,
  bundle: { insights: { data: Object.entries({ views: reach, reach, shares: 0, saved, reels_skip_rate: skip }).map(([name, value]) => ({ name, values: [{ value }] })) } },
});

it('compares only the same age and audience and never names a cause for several changes', () => {
  const items = [item(1, { media_id: '10001', style: 'reveal_first' }), item(2, { media_id: '10002', style: 'detail_first', tempo_bpm: 120 }),
    item(3, { media_id: '10003' })];
  const groups = compareReels(items, [reading('10001', 72, 2000, 30, 40), reading('10002', 72, 2000, 60, 38), reading('10003', 72, 50, 1, 50),
    reading('10002', 24, 2000, 10, 0), reading('10003', 72, 5000, 1, 0, { audience: 'regular' })]);
  const main = groups.find((group) => group.age === 72 && group.audience === 'non_followers')!;
  expect(main.rows.map((row) => row.kept)).toEqual([70, 40, 99]);
  expect(main.tooSmall).toBe(1);
  // 2.0% against 1.9% saves is noise; 70% against 40% is not.
  expect(main.leads.map(({ signal, leader, differs }) => [signal, leader.position, differs])).toEqual([['kept', 1, ['style', 'tempo']]]);
  expect(groups.filter((group) => group.leads.length)).toHaveLength(1);
});

it('refuses a package of another artist before anything is sent', async () => {
  const text = JSON.stringify({ format: 'vishar-reels-package/1', profile: 'kristina', items: [1, 2, 3, 4, 5] });
  const manifest = Object.assign(new File([text], 'manifest.json'), { text: async () => text }); // jsdom has no File.text
  await expect(readReelPackage([manifest], 'vladimir')).rejects.toMatchObject({ reason: 'profile' });
});

it('keeps artists apart, saves the whole review and blocks approval without the publishing permission', async () => {
  const artists = [{ id: 'artist-1', slug: 'vladimir', display_name: 'Vladimir', is_active: true }, { id: 'artist-2', slug: 'kristina', display_name: 'Kristina', is_active: true }];
  const state = (status: string, position: number) => ({ publishing: { status, expires_at: null }, readings: null,
    batches: [{ id: 'batch', package_id: 'c'.repeat(64), revision: 3, created_at: '2027-01-01T00:00:00Z', items: [item(position)] }] });
  const api = {
    listAccessibleArtists: vi.fn(async () => artists),
    readReelsLab: vi.fn(async (id: string) => (id === 'artist-1' ? state('app_not_configured', 1) : state('consented', 2))),
    reelsLab: vi.fn(async () => ({})),
  };
  vi.mocked(useSession).mockReturnValue({ api, profile: { id: 'p', role: 'booking_manager', is_active: true }, accessKey: 'scope',
    memberships: artists.map(({ id }) => ({ artist_id: id, is_active: true, can_manage_integrations: true })) } as any);
  render(<ReelsLabPage />);
  const approve = () => screen.getByRole('button', { name: 'Approve and schedule as Trial Reels' });

  const card = await screen.findByRole('article', { name: 'Video 1' });
  expect(screen.getByText(/no Facebook Login app is configured/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Trending' })).not.toBeInTheDocument();
  expect(within(card).getByText('Published by hand?')).toBeInTheDocument();
  expect(approve()).toBeDisabled();

  fireEvent.click(screen.getByRole('button', { name: 'Kristina' }));
  const other = await screen.findByRole('article', { name: 'Video 2' });
  expect(screen.queryByRole('article', { name: 'Video 1' })).not.toBeInTheDocument();
  fireEvent.change(within(other).getByLabelText('Caption'), { target: { value: 'New caption' } });
  expect(approve()).toBeDisabled(); // unsaved and without a time
  fireEvent.click(screen.getByRole('button', { name: 'Save all' }));
  await waitFor(() => expect(api.reelsLab).toHaveBeenCalledWith('artist-2', 'save', { batch_id: 'batch', revision: 3,
    items: [{ id: 'item-2', caption: 'New caption', cover_ms: 0, audio: { source: 'none' }, scheduled_at: null }] }));
});
