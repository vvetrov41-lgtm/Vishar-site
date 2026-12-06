import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { App } from '../App';
import { ARTIST_SCOPE_STORAGE_KEY } from '../lib/artist-scope';
import { ENQUIRY_ID, VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID, renderWithSession } from './fixtures';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-20T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('follow-up workspace', () => {
  it('hides the previous artist actions while a new scope is loading', async () => {
    window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    const tableBarrier: Record<string, Promise<void>> = {};
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    renderWithSession(<App />, {
      role: 'owner', path: '/follow-ups', tableBarrier, queryCalls,
      accessibleArtistIds: [VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID],
    });
    const selector = await screen.findByLabelText('Artist');
    await screen.findByRole('option', { name: 'Kristina Vishar' });
    expect(await screen.findByRole('button', { name: 'Done' })).toBeEnabled();
    let finish!: () => void;
    tableBarrier.follow_ups = new Promise<void>(resolve => { finish = resolve; });
    try {
      fireEvent.change(selector, { target: { value: KRISTINA_ARTIST_ID } });
      expect(screen.queryByText('Chase references')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
      await waitFor(() => expect(queryCalls).toContainEqual({
        table: 'follow_ups', method: 'eq', args: ['artist_id', KRISTINA_ARTIST_ID],
      }));
    } finally {
      delete tableBarrier.follow_ups;
      await act(async () => finish());
      window.localStorage.removeItem(ARTIST_SCOPE_STORAGE_KEY);
    }
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument());
  });

  it('reads bounded status buckets and completes work through the existing RPC', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const rpcCalls: { name: string; args: Record<string, unknown> | undefined }[] = [];

    renderWithSession(<App />, {
      role: 'owner',
      path: '/follow-ups',
      queryCalls,
      rpcCalls,
    });

    expect(await screen.findByText('Overdue · 1')).toBeInTheDocument();
    expect(screen.getByText('Fixture Client')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Fixture Client/ })).toHaveAttribute(
      'href',
      `#/enquiries/${ENQUIRY_ID}`,
    );

    const rowLink = screen.getByRole('link', { name: /Fixture Client/ });
    expect(rowLink).toHaveClass('row', 'crm-record-row');
    expect(within(rowLink).getByLabelText('Artist: Vladimir Vishar')).toBeInTheDocument();
    expect(within(rowLink).queryByRole('button')).not.toBeInTheDocument();
    expect(rowLink.parentElement).toBe(screen.getByRole('button', { name: 'Done' }).parentElement);

    const statusReads = queryCalls
      .filter((call) => call.table === 'follow_ups' && call.method === 'in' && call.args[0] === 'status')
      .map((call) => call.args[1]);
    expect(statusReads).toContainEqual(['open']);
    expect(statusReads).toContainEqual(['done', 'cancelled']);

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(rpcCalls.find((call) => call.name === 'complete_follow_up')?.args).toEqual({
        p_follow_up_id: 'fu-1',
      });
    });
  });

  it('keeps the workspace readable for read-only staff without a completion control', async () => {
    renderWithSession(<App />, { role: 'read_only', path: '/follow-ups' });

    expect(await screen.findByText('Overdue · 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Done' })).not.toBeInTheDocument();
  });
});
