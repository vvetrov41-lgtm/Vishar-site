import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createEnquiryActionFence } from '../lib/enquiry-board';
import { clearTodayCache, setTodayCacheOwner, trackTodayWrites, useTodayResource } from '../lib/today-resource';

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
afterEach(() => { clearTodayCache(); setTodayCacheOwner(null); vi.useRealTimers(); });

it('reuses the same list scope on return, never acts on a stale or retired scope, and refreshes after writes', async () => {
  setTodayCacheOwner('owner-a#1');
  const unresolved = deferred<void>();
  const api = trackTodayWrites({ updateRecord: () => unresolved.promise });
  const first = { rows: ['scope-a'] }, changed = { rows: ['scope-a refreshed'] };
  const held = deferred<typeof first>();
  const loader = vi.fn().mockResolvedValueOnce(first).mockImplementationOnce(() => held.promise).mockResolvedValue({ rows: ['other'] });
  const open = (scope: string, resource: string) => renderHook(() => useTodayResource(api, scope, resource, loader, 15_000));
  const a = open('artist-a|board|active', 'enquiries-list');
  await waitFor(() => expect(a.result.current.data).toBe(first));
  expect(a.result.current.isCurrentForAction()).toBe(true);
  a.unmount();
  const warm = open('artist-a|board|active', 'enquiries-list');
  expect(warm.result.current.data).toBe(first);
  expect(loader).toHaveBeenCalledTimes(1);
  const oldAction = warm.result.current.isCurrentForAction;
  const inFlightWrite = api.updateRecord();
  expect(oldAction()).toBe(false); // before promise.finally can invalidate
  await act(async () => { unresolved.resolve(); await inFlightWrite; });
  expect(oldAction()).toBe(false);
  warm.unmount();
  const stale = open('artist-a|board|active', 'enquiries-list');
  expect(stale.result.current.data).toBe(first);
  expect(stale.result.current.isCurrentForAction()).toBe(false);
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
  const staleAction = stale.result.current.isCurrentForAction;
  await act(async () => { held.resolve(changed); });
  expect(stale.result.current.data).toBe(changed);
  expect(stale.result.current.isCurrentForAction()).toBe(true);
  expect(staleAction()).toBe(false);
  const liveAction = stale.result.current.isCurrentForAction;
  const originalNow = Date.now;
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 15_001);
  try { expect(liveAction()).toBe(false); } // even while continuously mounted
  finally { clock.mockRestore(); }
  expect(Date.now).toBe(originalNow);
  stale.unmount();
  const different = open('artist-b|board|active', 'enquiries-list');
  expect(different.result.current.data).toBeNull();
  await waitFor(() => expect(different.result.current.data).not.toBeNull());
  different.unmount();
  const clients = open('artist-a|search', 'clients-list');
  await waitFor(() => expect(clients.result.current.data).not.toBeNull());
  clients.unmount();
  const warmClients = open('artist-a|search', 'clients-list');
  expect(warmClients.result.current.data).not.toBeNull();
  expect(loader).toHaveBeenCalledTimes(4);
  warmClients.unmount();
  setTodayCacheOwner('owner-b#2');
  expect(oldAction()).toBe(false);
  const newActor = open('artist-a|board|active', 'enquiries-list');
  expect(newActor.result.current.data).toBeNull();
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(5));
  newActor.unmount();

  // USER_UPDATED or another same-API cache clear may happen during a write.
  // The newly read snapshot must not authorize a second mutation until the
  // older invocation settles and its final invalidation is refreshed.
  const writeAcrossClear = deferred<void>();
  const sameApi = trackTodayWrites({ updateRecord: () => writeAcrossClear.promise });
  const clearLoader = vi.fn().mockResolvedValue({ rows: ['same API'] });
  const acrossClear = renderHook(() => useTodayResource(sameApi, 'same actor', 'enquiries-list', clearLoader, 15_000));
  await waitFor(() => expect(acrossClear.result.current.isCurrentForAction()).toBe(true));
  const pendingAcrossClear = sameApi.updateRecord();
  clearTodayCache(); acrossClear.rerender();
  await waitFor(() => expect(acrossClear.result.current.data).not.toBeNull());
  expect(acrossClear.result.current.isCurrentForAction()).toBe(false);
  await act(async () => { writeAcrossClear.resolve(); await pendingAcrossClear; });
  expect(acrossClear.result.current.isCurrentForAction()).toBe(false);
  await act(async () => { await acrossClear.result.current.reload(); });
  expect(acrossClear.result.current.isCurrentForAction()).toBe(true);
  acrossClear.unmount();

  const fence = createEnquiryActionFence();
  fence.enter('artist-a');
  const firstEpoch = fence.generation();
  const confirming = fence.claim('artist-a');
  expect(confirming).not.toBeNull();
  expect(fence.claim('artist-a')).toBeNull(); // a concurrent confirmation loses
  expect(fence.current(confirming!)).toBe(true);
  fence.enter('artist-b'); fence.enter('artist-a');
  expect(fence.matches('artist-a', firstEpoch)).toBe(false);
  expect(fence.current(confirming!)).toBe(false); // old confirmation cannot execute
  expect(fence.claim('artist-a')).toBeNull(); // one in-flight claim until settled
  fence.release(confirming!);
  const nextClaim = fence.claim('artist-a');
  expect(nextClaim).not.toBeNull();
  fence.release(confirming!); // stale release can't unlock new work
  expect(fence.current(nextClaim!)).toBe(true);
  fence.release(nextClaim!);
});
