import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { App } from '../App';
import { RouterProvider } from '../lib/router';
import { SessionProvider } from '../lib/session';
import { SurfaceProvider } from '../lib/surface';
import { SESSION, createFakeClient } from './fixtures';

const booking = (id: string, start: string, status: string) => ({
  ...SESSION, id, status, start_at: start, end_at: new Date(Date.parse(start) + 3_600_000).toISOString(),
});
const lastYear = Array.from({ length: 300 }, (_, index) => booking(
  `old-${index}`, new Date(Date.parse('2025-09-01T09:00:00Z') + index * 3_600_000).toISOString(), 'completed'));

describe('the month calendar with a long history', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-10-14T08:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads the 42 days on screen, so 300 old bookings cannot hide one today', async () => {
    const queryCalls: { table: string; method: string; args: unknown[] }[] = [];
    const client = createFakeClient({
      role: 'owner', rpcCalls: [], queryCalls,
      extraSessions: [...lastYear, booking('today', '2026-10-14T13:00:00Z', 'confirmed')],
    });
    // The shared fake ignores `order` and `limit`; the database does not, and
    // that is the whole defect: oldest first, then cut.
    const from = client.from.bind(client) as (table: string) => any;
    (client as any).from = (table: string) => {
      const chain = from(table);
      if (table !== 'sessions') return chain;
      let cap: number | null = null;
      const then = chain.then.bind(chain);
      chain.limit = (count: number) => { cap = count; return chain; };
      chain.then = (done: (value: any) => unknown, failed?: (cause: unknown) => unknown) => then((value: any) => done(
        Array.isArray(value.data) && cap !== null
          ? { ...value, data: [...value.data].sort((a, b) => a.start_at.localeCompare(b.start_at)).slice(0, cap) }
          : value), failed);
      return chain;
    };

    render(
      <SurfaceProvider surface="internal">
        <SessionProvider client={client}>
          <RouterProvider initialPath="/appointments"><App /></RouterProvider>
        </SessionProvider>
      </SurfaceProvider>,
    );

    expect(await screen.findByRole('button', { name: /^More actions: .*14 Oct 2026/ })).toBeInTheDocument();

    // The grid runs 28 September to 8 November, in the diary's zone (London).
    const bound = (method: string, column: string) => Date.parse(String(queryCalls.find(
      (call) => call.table === 'sessions' && call.method === method && call.args[0] === column)?.args[1]));
    expect(bound('gt', 'end_at')).toBeLessThanOrEqual(Date.parse('2026-09-27T23:00:00Z'));
    expect(bound('lt', 'start_at')).toBeGreaterThanOrEqual(Date.parse('2026-11-09T00:00:00Z'));
  });
});
