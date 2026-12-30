import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTodayCache, useTodayResource } from '../lib/today-resource';

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => { clearTodayCache(); vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-09-01') }); });
afterEach(() => vi.useRealTimers());

describe('Today snapshots', () => {
  it('deduplicates StrictMode and concurrent consumers', async () => {
    const api = {}; const response = deferred<string>(); const loader = vi.fn(() => response.promise);
    const first = renderHook(() => useTodayResource(api, 'owner:artist-a', 'pulse', loader), { wrapper: StrictMode });
    const second = renderHook(() => useTodayResource(api, 'owner:artist-a', 'pulse', loader));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await act(async () => response.resolve('authorized snapshot'));
    expect(first.result.current.data).toBe('authorized snapshot');
    expect(second.result.current.data).toBe('authorized snapshot');
  });

  it('keeps a stale snapshot visible during refresh and after refresh failure', async () => {
    const api = {}; const loader = vi.fn().mockResolvedValueOnce('previous').mockRejectedValueOnce(Object.assign(new Error('unavailable'), { cause: { code: '57014' } }));
    const first = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader, 1000));
    await waitFor(() => expect(first.result.current.data).toBe('previous'));
    first.unmount(); vi.setSystemTime(new Date('2026-09-01T00:00:02Z'));
    const next = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader, 1000));
    expect(next.result.current.data).toBe('previous');
    await waitFor(() => expect(next.result.current.error).toBe('unavailable'));
    expect(next.result.current.data).toBe('previous');
  });

  it.each([
    ['a refusal', { code: '42501' }], ['an expired token', { code: 'PGRST301' }], ['HTTP 403', { status: 403 }],
    ['HTTP 403 worded as an outage', { status: 403, message: 'service unavailable' }], ['HTTP 401 worded as a lost connection', { status: 401, message: 'Failed to fetch' }],
    ['HTTP 403 with a timeout code', { status: 403, code: '57014' }], ['an unrecognised failure', undefined],
  ])('drops the snapshot after %s, on screen and for the next open', async (_name, cause) => {
    const api = {}; const loader = vi.fn().mockResolvedValueOnce('private').mockRejectedValue(Object.assign(new Error('no'), { cause }));
    const hook = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader));
    await waitFor(() => expect(hook.result.current.data).toBe('private'));
    await act(async () => { await hook.result.current.reload(); });
    expect(hook.result.current).toMatchObject({ data: null, error: 'no', loading: false });
    hook.unmount();
    expect(renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader)).result.current.data).toBeNull();
  });

  it('does not reuse another scope or an old authenticated API snapshot', async () => {
    const api = {}; const pending = deferred<string>();
    const loader = vi.fn().mockResolvedValueOnce('artist-a').mockImplementationOnce(() => pending.promise);
    const hook = renderHook(({ scope }) => useTodayResource(api, scope, 'pulse', loader), { initialProps: { scope: 'owner:a' } });
    await waitFor(() => expect(hook.result.current.data).toBe('artist-a'));
    hook.rerender({ scope: 'owner:b' });
    expect(hook.result.current.data).toBeNull();
    await act(async () => pending.resolve('artist-b'));
    expect(hook.result.current.data).toBe('artist-b');
    hook.unmount(); clearTodayCache();
    const newAuth = deferred<string>();
    const next = renderHook(() => useTodayResource(api, 'owner:b', 'pulse', () => newAuth.promise));
    expect(next.result.current.data).toBeNull();
    await act(async () => newAuth.resolve('new auth'));
  });

  it('reloads after an auth reset even when API identity and scope stay the same', async () => {
    const api = {}; const response = deferred<string>();
    const loader = vi.fn().mockResolvedValueOnce('old auth').mockImplementationOnce(() => response.promise);
    const hook = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader));
    await waitFor(() => expect(hook.result.current.data).toBe('old auth'));
    clearTodayCache(); hook.rerender();
    expect(hook.result.current.data).toBeNull();
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(2));
    await act(async () => response.resolve('new auth'));
    expect(hook.result.current.data).toBe('new auth');
  });

  it('expires snapshots on a later open, without erasing a continuously mounted page', async () => {
    const api = {}; const response = deferred<string>(); const loader = vi.fn().mockResolvedValueOnce('previous').mockImplementationOnce(() => response.promise);
    const first = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader));
    await waitFor(() => expect(first.result.current.data).toBe('previous'));
    vi.setSystemTime(new Date('2026-09-01T00:31:00Z'));
    first.rerender(); expect(first.result.current.data).toBe('previous');
    first.unmount();
    const next = renderHook(() => useTodayResource(api, 'owner:a', 'pulse', loader));
    expect(next.result.current.data).toBeNull();
    await act(async () => response.resolve('fresh'));
    expect(next.result.current.data).toBe('fresh');
  });
});
