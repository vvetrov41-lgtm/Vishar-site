// The suggested price is pre-filled into the booking form, so it must never
// come from another artist or project, from a half-read set of rates, or from
// a rate that was just changed.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clearSessionPricingCache, useSessionPriceSuggestion } from '../components/SessionPriceSuggestion';

const api = { getArtistSessionPricing: vi.fn(), getProjectFinance: vi.fn() };
vi.mock('../lib/session', () => ({ useApi: () => api }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}

const rates = (artistId: string) => ({
  artist_id: artistId, configured: true, currency: 'GBP', hourly_rate: 100,
  full_day_rate: 600, full_day_hours: 7, session_deposit_amount: null, updated_at: null,
});

describe('suggested price across switches, failures and saves', () => {
  beforeEach(() => clearSessionPricingCache());

  it('offers only a price read for the current artist and project', async () => {
    const artistReads: ReturnType<typeof deferred<unknown>>[] = [];
    const projectReads: ReturnType<typeof deferred<unknown>>[] = [];
    api.getArtistSessionPricing.mockImplementation(() => (artistReads[artistReads.length] = deferred()).promise);
    api.getProjectFinance.mockImplementation(() => (projectReads[projectReads.length] = deferred()).promise);

    const view = renderHook(
      ({ artistId, projectId }) => useSessionPriceSuggestion({ artistId, projectId, durationMinutes: 420, enabled: true }),
      { initialProps: { artistId: 'a', projectId: 'p' } },
    );
    const price = () => view.result.current?.price ?? null;
    const settle = (act_: () => void) => act(async () => { act_(); });

    // Project rate alone is not enough: the artist's day price may apply.
    await settle(() => projectReads[0].resolve({ hourly_rate: 100, currency: 'GBP' }));
    expect(price()).toBeNull();
    await settle(() => artistReads[0].reject(new Error('offline')));
    expect(price()).toBeNull();

    // Switch away and back: the failed read is asked again.
    view.rerender({ artistId: 'b', projectId: 'q' });
    view.rerender({ artistId: 'a', projectId: 'p' });
    await settle(() => artistReads[2].resolve(rates('a')));
    expect(price()).toBe(600);

    // Nothing of artist a survives the switch, and late answers are ignored.
    view.rerender({ artistId: 'b', projectId: 'q' });
    expect(price()).toBeNull();
    await settle(() => { artistReads[1].resolve(rates('b')); });
    expect(price()).toBeNull();
    await settle(() => projectReads[1].resolve({ hourly_rate: 140, currency: 'GBP' }));
    expect(price()).toBe(980);

    // A saved rate reaches a form that is already open.
    await settle(() => clearSessionPricingCache());
    expect(price()).toBeNull();
    await settle(() => artistReads[3].resolve(rates('b')));
    await settle(() => projectReads[2].resolve({ hourly_rate: 150, currency: 'GBP' }));
    expect(price()).toBe(1050);
  });

  it('keeps the newer read when an invalidated one fails late', async () => {
    const reads: ReturnType<typeof deferred<unknown>>[] = [];
    api.getArtistSessionPricing.mockReset().mockImplementation(() => (reads[reads.length] = deferred()).promise);
    api.getProjectFinance.mockReset();
    const open = () => renderHook(() => useSessionPriceSuggestion({
      artistId: 'a', projectHourlyRate: 100, durationMinutes: 420, enabled: true,
    }));

    open();
    await act(async () => { clearSessionPricingCache(); });
    await act(async () => { reads[0].reject(new Error('offline')); });
    open();
    expect(reads).toHaveLength(2);
  });
});
