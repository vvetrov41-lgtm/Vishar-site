// What Today remembers between visits, in memory only.
//
// Opening another CRM section unmounts Today. Coming back shows the last answer
// at once and refreshes it behind the screen when it is no longer fresh or when
// something was written in between. Nothing is persisted or shared across tabs.
//
// Ownership: every key starts with the owner, which names the signed-in user and
// the generation of their confirmed access (see lib/session). Callers add the
// artist scope. A new owner discards everything, requests in flight included.
//
// An old answer outlives a failed refresh only when the failure was the network
// or a timeout. After a refusal, or anything unrecognised, it is dropped.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { isTransientFailure, noteFailure } from './session-recheck';
import { TODAY_TIMING_STAGES, todayTiming, type TodayTimingStage } from './today-performance';

interface Snapshot<T> { data: T | null; error: string | null; loading: boolean; updatedAt: number }
interface Entry<T> {
  snapshot: Snapshot<T>; updatedAt: number; failedAt: number; pending: Promise<void> | null;
  /** The write counter when the newest request started: older means out of date. */
  epoch: number;
  listeners: Set<() => void>; version: number;
}
interface Read { value: Promise<unknown>; startedAt: number; epoch: number }
interface Store { entries: Map<string, Entry<unknown>>; reads: Map<string, Read>; views: Map<string, unknown>; epoch: number }

let owner: string | null = null;
let stores = new WeakMap<object, Store>();
// A same-API auth/cache refresh must not conceal an unresolved write. Only
// the opt-in action guard uses this separate, non-PII invocation counter.
const pendingWrites = new WeakMap<object, number>();
const RETIRED_READ = Symbol('retired read');
const EMPTY: Snapshot<never> = { data: null, error: null, loading: true, updatedAt: 0 };
export const TODAY_FRESH_MS = 30_000;
/** Older than this is not worth showing, even for the moment a refresh takes. */
const MAX_STALE_MS = 30 * 60_000;
/** A read that has just failed is not repeated by itself; "Try again" still is. */
const FAILURE_PAUSE_MS = 5_000;

function storeFor(api: object): Store {
  let store = stores.get(api);
  if (!store) {
    store = { entries: new Map(), reads: new Map(), views: new Map(), epoch: 0 };
    stores.set(api, store);
  }
  return store;
}

/** Blocks added since have no telemetry stage of their own. */
function timing(stage: string, ms: number) {
  if ((TODAY_TIMING_STAGES as readonly string[]).includes(stage)) todayTiming(stage as TodayTimingStage, ms);
}

function bound(map: Map<string, unknown>, limit: number) {
  if (map.size > limit) map.delete(map.keys().next().value!);
}

export function clearTodayCache() { stores = new WeakMap(); }

/** Names whose access the snapshots were read under. Any other value discards them all. */
export function setTodayCacheOwner(next: string | null) {
  if (next === owner) return;
  owner = next;
  clearTodayCache();
}

/** After a write: snapshots stay on screen, but the next open or return re-reads them. */
export function invalidateToday(api: object) { storeFor(api).epoch += 1; }

// Names of methods that only read. Anything else counts as a write: guessing
// wrong costs one extra refresh, never an outdated screen.
const READS = /^(get|list|load|read|find|preview|check|signed|current)[A-Z]|^(accountOverview|artistControlPlaneContext|artistOnboardingState|controlPlaneAccess|instagramConnectionStatus|messageMediaUrl|messageTranslationAvailable|replyDraftsAvailable|selfServiceSignupPolicy|tenantInvitePolicy|translateMessage|suggestReply|setMyUiLanguage)$/;

/** Makes every write through this API object mark Today as out of date. */
export function trackTodayWrites<T extends object>(api: T): T {
  const methods = api as Record<string, unknown>;
  for (const [name, method] of Object.entries(methods)) {
    if (typeof method !== 'function' || READS.test(name)) continue;
    methods[name] = (...args: unknown[]) => {
      // Only the opt-in action fence reads this counter. Today still retains
      // its existing display/invalidation semantics when a write settles.
      pendingWrites.set(api, (pendingWrites.get(api) ?? 0) + 1);
      const release = () => {
        const count = pendingWrites.get(api) ?? 0;
        if (count <= 1) pendingWrites.delete(api);
        else pendingWrites.set(api, count - 1);
      };
      let result: unknown;
      try { result = method.apply(api, args); }
      catch (cause) { release(); throw cause; }
      if (!(result instanceof Promise)) { release(); return result; }
      // A failed write may still have landed, so it counts too.
      return result.finally(() => { release(); invalidateToday(api); });
    };
  }
  return api;
}

export function useTodayResource<T>(
  api: object, scope: string | null, resource: string, loader: () => Promise<T>,
  freshMs = TODAY_FRESH_MS,
  /** An answer with gaps is read again on the next occasion, not after freshMs. */
  incomplete: (data: T) => boolean = () => false,
  /** A page's required idempotent preparation may itself be a tracked write.
   * Its response must settle before the authoritative read starts. */
  options?: { beforeRead?: () => Promise<unknown>; revalidateOnOpen?: boolean },
) {
  const store = storeFor(api);
  const key = `${owner}:${scope}:${resource}`;
  let entry = store.entries.get(key) as Entry<T> | undefined;
  if (!entry) {
    entry = { snapshot: EMPTY, updatedAt: 0, failedAt: 0, pending: null, epoch: 0, listeners: new Set(), version: 0 };
    store.entries.set(key, entry as Entry<unknown>);
    // Keep the small number of currently visible scopes; never an unbounded archive.
    bound(store.entries, 60);
  }
  const current = entry;
  // Expiry is an entry/navigation policy. A mounted page must not erase its
  // content merely because an unrelated React update happens much later.
  const openedAt = useMemo(() => Date.now(), [current]);
  const openedVersion = useMemo(() => current.pending ? current.version - 1 : current.version, [current]);
  const isCurrentScope = () => scope !== null && stores.get(api) === store && store.entries.get(key) === current;
  const notify = () => current.listeners.forEach((listener) => listener());
  const load = (force = false, revalidate = false): Promise<void> => {
    if (scope === null) return Promise.resolve();
    // A retry during the opt-in preparation/read sequence joins the very
    // same promise, even when forced. Replaying its preparation could write.
    if (options?.beforeRead && current.pending) return current.pending;
    const written = current.epoch !== store.epoch;
    // Calendar focus and route-open can coincide. Join the same read unless
    // a completed write has made it obsolete.
    if (options?.revalidateOnOpen && current.pending && !written) return current.pending;
    if (!force) {
      if (current.pending && !written) return current.pending;
      if (!current.pending && current.failedAt && Date.now() - current.failedAt < FAILURE_PAUSE_MS) return Promise.resolve();
      if (!revalidate && !current.failedAt && !written && current.updatedAt && Date.now() - current.updatedAt < (current.snapshot.data !== null && incomplete(current.snapshot.data) ? FAILURE_PAUSE_MS : freshMs)) return Promise.resolve();
    }
    const version = ++current.version;
    current.epoch = store.epoch;
    // The last error stays until this request answers, so a screen that is
    // incomplete never claims to be complete while it is trying again.
    current.snapshot = { ...current.snapshot, loading: true };
    const start = performance.now();
    timing(`${resource}_start`, 0);
    const prepare = options?.beforeRead;
    const execute: () => Promise<T | typeof RETIRED_READ> = prepare ? () => {
      if (version !== current.version || !isCurrentScope()) return Promise.resolve(RETIRED_READ);
      return prepare().then<T | typeof RETIRED_READ>(() => {
        if (version !== current.version || !isCurrentScope()) return RETIRED_READ;
        // A read started after the preparation has settled covers that write.
        // A different write during this read still invalidates its result.
        current.epoch = store.epoch;
        return loader();
      });
    } : loader;
    const pending = Promise.resolve().then(execute).then((data) => {
      if (data === RETIRED_READ || version !== current.version) return;
      current.updatedAt = Date.now();
      current.failedAt = 0;
      current.snapshot = { data, error: null, loading: false, updatedAt: current.updatedAt };
    }).catch((cause: unknown) => {
      if (version !== current.version) return;
      noteFailure(cause);
      current.failedAt = Date.now();
      const kept = isTransientFailure(cause) ? current.snapshot : EMPTY;
      if (kept === EMPTY) current.updatedAt = 0;
      current.snapshot = { ...kept, error: cause instanceof Error ? cause.message : 'Could not load that.', loading: false };
    }).finally(() => {
      timing(resource === 'navigation' ? 'navigation_data' : resource, performance.now() - start);
      if (version !== current.version) return;
      current.pending = null;
      notify();
    });
    current.pending = pending;
    notify();
    return pending;
  };
  const snapshot = useSyncExternalStore(
    (listener) => { current.listeners.add(listener); return () => { current.listeners.delete(listener); }; },
    () => scope === null || current.updatedAt && openedAt - current.updatedAt > MAX_STALE_MS ? EMPTY : current.snapshot,
  );
  useEffect(() => {
    if (current.updatedAt && Date.now() - current.updatedAt > MAX_STALE_MS) {
      current.snapshot = EMPTY; current.updatedAt = 0;
      notify();
    }
    void load(false, options?.revalidateOnOpen === true);
    // Scope and API identity are the ownership boundary, not the inline loader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, scope, resource, current]);
  return {
    ...snapshot,
    /** Opt-in action guard for other routes using this store. A visible cached
     * snapshot is not authority while a revalidation or a write is unresolved.
     * Also rejects closures from a retired actor/store or evicted entry. */
    isCurrentScope,
    isCurrentForAction: () => isCurrentScope()
      && (!options?.revalidateOnOpen || current.version > openedVersion)
      && current.epoch === store.epoch && (pendingWrites.get(api) ?? 0) === 0
      && current.pending === null && current.snapshot.error === null
      && current.snapshot.data !== null && current.snapshot.data === snapshot.data && current.updatedAt > 0
      && Date.now() - current.updatedAt < freshMs,
    /** Read again now, whatever is known: after a change made on this screen. */
    reload: () => load(true),
    /** Read again only if out of date, sharing a request already on its way. */
    refresh: () => load(false),
  };
}

/** One shared answer for identical reads made by several rows at once. */
export function sharedTodayRead<T>(api: object, name: string, loader: () => Promise<T>): Promise<T> {
  const store = storeFor(api);
  const key = `${owner}:${name}`;
  const known = store.reads.get(key);
  if (known && known.epoch === store.epoch && Date.now() - known.startedAt < TODAY_FRESH_MS) return known.value as Promise<T>;
  const read: Read = { value: loader(), startedAt: Date.now(), epoch: store.epoch };
  store.reads.delete(key);
  store.reads.set(key, read);
  bound(store.reads, 60);
  read.value.catch((cause: unknown) => {
    noteFailure(cause);
    if (store.reads.get(key) === read) store.reads.delete(key);
  });
  return read.value as Promise<T>;
}

/** useState that survives leaving Today: which filter is on, what is unfolded. */
export function useTodayView<T>(api: object, scope: string, name: string, initial: T): [T, (next: T | ((value: T) => T)) => void] {
  const views = storeFor(api).views;
  const key = `${owner}:${scope}:${name}`;
  const [, redraw] = useState(0);
  const value = views.has(key) ? views.get(key) as T : initial;
  const set = useCallback((next: T | ((value: T) => T)) => {
    const before = views.has(key) ? views.get(key) as T : initial;
    const after = typeof next === 'function' ? (next as (value: T) => T)(before) : next;
    if (Object.is(before, after)) return;
    views.delete(key);
    views.set(key, after);
    bound(views, 100);
    redraw((count) => count + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views, key]);
  return [value, set];
}
