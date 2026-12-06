import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityFeed } from '../components/ActivityFeed';
import type { ActivityEntry } from '../lib/types';

const { api } = vi.hoisted(() => ({ api: { listActivity: vi.fn() } }));
vi.mock('../lib/session', () => ({ useApi: () => api }));

function entry(id: string, artist_id: string, event_type: string): ActivityEntry {
  return {
    id, artist_id, occurred_at: '2026-10-01T09:00:00Z', event_type,
    actor_kind: 'profile', actor_profile_id: null, client_id: null,
    enquiry_id: null, project_id: null, session_id: null, metadata: {},
  };
}

describe('activity history scope', () => {
  beforeEach(() => vi.resetAllMocks());

  it('ignores a late page from the previous artist after a filter change', async () => {
    let finish!: (rows: ActivityEntry[]) => void;
    api.listActivity.mockImplementation(({ artistId, before }) => {
      if (artistId === 'artist-a' && before?.id === 'a1') return new Promise(resolve => { finish = resolve; });
      return Promise.resolve(artistId === 'artist-a'
        ? [entry('a1', 'artist-a', 'enquiry.created')]
        : [entry('b1', 'artist-b', 'note.created')]);
    });
    const { rerender } = render(<ActivityFeed filter={{ artistId: 'artist-a' }} pageSize={1} />);
    expect(await screen.findByTitle('enquiry.created')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(api.listActivity).toHaveBeenCalledWith({ artistId: 'artist-a', limit: 1, before: { occurredAt: '2026-10-01T09:00:00Z', id: 'a1' } });
    rerender(<ActivityFeed filter={{ artistId: 'artist-b' }} pageSize={1} />);
    expect(screen.queryByTitle('enquiry.created')).not.toBeInTheDocument();
    expect(await screen.findByTitle('note.created')).toBeInTheDocument();
    await act(async () => finish([entry('a2', 'artist-a', 'enquiry.reference_uploaded')]));
    expect(screen.queryByTitle('enquiry.reference_uploaded')).not.toBeInTheDocument();
    expect(screen.getByTitle('note.created')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeEnabled();
  });

  it('retries a failed next page without losing current history', async () => {
    api.listActivity.mockResolvedValueOnce([entry('a1', 'artist-a', 'enquiry.created')])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([entry('a2', 'artist-a', 'note.created')]);
    render(<ActivityFeed filter={{ artistId: 'artist-a' }} pageSize={1} />);
    expect(await screen.findByTitle('enquiry.created')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    const error = await screen.findByRole('alert');
    expect(screen.getByTitle('enquiry.created')).toBeInTheDocument();
    fireEvent.click(error.querySelector('button')!);
    expect(await screen.findByTitle('note.created')).toBeInTheDocument();
    expect(api.listActivity.mock.calls.map(([options]) => options.before)).toEqual([
      undefined,
      { occurredAt: '2026-10-01T09:00:00Z', id: 'a1' },
      { occurredAt: '2026-10-01T09:00:00Z', id: 'a1' },
    ]);
  });
});
