import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClientEmailFact } from '../components/ClientEmailFact';
import { CLIENT_ID, KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    artist_id: VLADIMIR_ARTIST_ID, client_id: CLIENT_ID,
    subject: 'Test reply', last_message_at: '2026-12-01T10:00:00Z',
    direction: 'inbound', refreshed_at: '2026-12-01T10:05:00Z', ...overrides,
  };
}

function Fact({ onOpenMessages = () => {} }: { onOpenMessages?: () => void }) {
  return <dl><ClientEmailFact artistId={VLADIMIR_ARTIST_ID}
    clientId={CLIENT_ID} onOpenMessages={onOpenMessages} /></dl>;
}

describe('client email fact', () => {
  it('shows scoped incoming activity and snapshot freshness without contacting Gmail', async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError('network disabled'); });
    vi.stubGlobal('fetch', fetchMock);
    const open = vi.fn();
    try {
      renderWithSession(<Fact onOpenMessages={open} />, {
        role: 'owner', gmailMetadataSnapshots: [
          snapshot(),
          snapshot({ artist_id: KRISTINA_ARTIST_ID, direction: 'outbound', last_message_at: '2026-12-02T10:00:00Z' }),
          snapshot({ client_id: 'another-client', direction: 'outbound', last_message_at: '2026-12-02T11:00:00Z' }),
        ],
      });
      expect(await screen.findByText(/Incoming/)).toBeVisible();
      expect(screen.getByText(/Mailbox snapshot:/)).toBeVisible();
      expect(screen.queryByText(/Outgoing/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Waiting for your reply/)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Open messages' }));
      expect(open).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps known email activity when the other source fails', async () => {
    renderWithSession(<Fact />, { role: 'owner', failTable: 'email_messages',
      gmailMetadataSnapshots: [snapshot()] });
    expect(await screen.findByText(/Incoming/)).toBeVisible();
    expect(screen.getByText('Incomplete email evidence')).toBeVisible();
  });

  it('does not claim the mailbox is empty when data is missing', async () => {
    renderWithSession(<Fact />, { role: 'owner', failTable: 'gmail_client_metadata_snapshots' });
    expect(await screen.findByText('No known email activity')).toBeVisible();
    expect(screen.getByText('Mailbox freshness unknown')).toBeVisible();
    expect(screen.getByText('Incomplete email evidence')).toBeVisible();
  });

  it('hides email evidence from read-only accounts', async () => {
    renderWithSession(<Fact />, { role: 'read_only', gmailMetadataSnapshots: [snapshot()] });
    await waitFor(() => expect(screen.queryByText('Last known email')).not.toBeInTheDocument());
  });
});
