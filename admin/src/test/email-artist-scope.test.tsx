import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { CLIENT_ID, ENQUIRY_ID, KRISTINA_ARTIST_ID, VLADIMIR_ARTIST_ID, renderWithSession } from './fixtures';

const path = '/inbox/email/client-' + CLIENT_ID + '-artist-' + VLADIMIR_ARTIST_ID;
function message(artistId: string, id: string, subject: string) {
  return {
    id, artist_id: artistId, client_id: CLIENT_ID, enquiry_id: null,
    project_id: null, status: 'sent', to_email: 'fixture@example.test',
    subject, body: subject, created_by_kind: 'human',
    created_at: '2026-10-01T08:00:00Z', sent_at: '2026-10-01T08:00:01Z',
    approved_at: null, failed_at: null, error_code: null,
  };
}
describe('artist-qualified email navigation', () => {
  it.each([false, true])('reads only the requested mailbox (stored letters: %s)', async (stored) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => Response.json({
      client_id: CLIENT_ID, threads: [{ subject: 'Scoped mailbox', message_count: 1,
        messages: [{ from: 'fixture@example.test', to: 'studio@example.test',
          subject: 'Scoped mailbox', timestamp: '2026-10-02T08:00:00Z',
          body: 'Correct mailbox reply', direction: 'inbound', untrusted_content: true }],
        untrusted_content: true }], untrusted_content: true,
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
      renderWithSession(<App />, { role: 'owner', path, queryCalls,
        emailMessages: stored ? [
          message(KRISTINA_ARTIST_ID, 'd1111111-1111-4111-8111-111111111111', 'Other artist letter'),
          message(VLADIMIR_ARTIST_ID, 'd2222222-2222-4222-8222-222222222222', 'Owning artist letter'),
        ] : [] });
      expect(await screen.findByText('Correct mailbox reply')).toBeInTheDocument();
      expect(screen.queryByText('Other artist letter')).not.toBeInTheDocument();
      expect(queryCalls).toContainEqual({ table: 'email_messages', method: 'eq', args: ['artist_id', VLADIMIR_ARTIST_ID] });
      const calls = fetchMock.mock.calls.filter(call => String(call[0]).includes('gmail.vishartattoo.com'));
      expect(calls).toHaveLength(1);
      const url = new URL(String(calls[0][0]));
      expect(url.pathname).toBe('/v1/operator/clients/' + CLIENT_ID + '/gmail/history');
      expect(url.searchParams.get('artist_id')).toBe(VLADIMIR_ARTIST_ID);
    } finally { vi.unstubAllGlobals(); }
  });
  it('uses the owning artist in the enquiry fallback link', async () => {
    renderWithSession(<App />, { role: 'owner', path: '/enquiries/' + ENQUIRY_ID, emailMessages: [] });
    expect(await screen.findByRole('link', { name: 'Open email conversation' })).toHaveAttribute('href', '#' + path);
  });
});
