// Dormant Next Action queue: off by default, not mounted, and never "all clear"
// on a failed, partial or foreign answer. Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextActionQueue } from '../components/NextActionQueue';
import { createNextActionQueueApi } from '../lib/next-action-queue-api';
import { nextActionQueueEnabled, withNextActionQueueNav } from '../lib/next-action-queue-flag';
import { isPathAvailableOnSurface } from '../lib/surface';
import type { NavItem } from '../lib/permissions';
import { parseQueuePage, readQueue, QueueContractError } from '../lib/next-action-queue';

const uuid = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, '0')}`;
const row = (n: string, over: Record<string, unknown> = {}) => ({
  unit: { kind: 'client', id: uuid(n) }, rule: 'reply_required', rank: 20, block: 'act', review: false, also: [],
  unplaced: 0, target: null, conversation_id: null, evidence: null, missing: null, ...over,
});
const page = (rows: unknown[], next: unknown = null, over: Record<string, unknown> = {}) => ({
  version: 'next-action-queue.v1', artist_id: 'artist-a', rows, complete: next === null, next_after: next, ...over,
});
const cursor = (n: string) => ({ kind: 'client', id: uuid(n) });
const clear = { rule: 'nothing_open', rank: 98, block: 'clear' };
const show = (read: () => Promise<unknown>) => render(
  <NextActionQueue artistId="artist-a" read={read} language="en" labelFor={(unit) => `Synthetic ${Number(unit.id.slice(-12))}`} />,
);

afterEach(() => vi.unstubAllEnvs());

describe('next action queue', () => {
  it('is off by default and reached only through the flagged lazy route', () => {
    vi.stubEnv('VITE_CRM_SURFACE', 'internal');
    vi.stubEnv('VITE_CRM_NEXT_ACTION_QUEUE_ENABLED', 'false');
    expect(nextActionQueueEnabled()).toBe(false);
    const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../test/**'],
      { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const importers = (name: string) => Object.keys(sources)
      .filter((file) => new RegExp(`(from|import\\()\\s*['"][^'"]*/${name}['"]`).test(sources[file]!));
    expect(importers('NextActionQueue')).toEqual(['../pages/NextActionsPage.tsx']);
    expect(importers('NextActionsPage')).toEqual(['../App.tsx']);
    expect(sources['../App.tsx']).toContain("path === '/next-actions' && nextActionQueueEnabled()");
  });

  it('offers the pilot only on the internal enabled build, with existing Today access', () => {
    const items: NavItem[] = [{ path: '/', label: 'Today', capability: 'viewEnquiries' },
      { path: '/inbox', label: 'Inbox', capability: 'viewEnquiries' }];
    vi.stubEnv('VITE_CRM_SURFACE', 'public');
    vi.stubEnv('VITE_CRM_NEXT_ACTION_QUEUE_ENABLED', 'true');
    expect(nextActionQueueEnabled()).toBe(false);
    expect(withNextActionQueueNav(items, 'public')).toEqual(items);
    expect(isPathAvailableOnSurface('/next-actions', 'public')).toBe(false);
    vi.stubEnv('VITE_CRM_SURFACE', 'internal');
    expect(nextActionQueueEnabled()).toBe(true);
    expect(withNextActionQueueNav(items, 'internal').map((item) => item.path))
      .toEqual(['/', '/next-actions', '/inbox']);
    expect(withNextActionQueueNav([], 'internal')).toEqual([]);
    expect(withNextActionQueueNav(items, 'public')).toEqual(items);
    vi.stubEnv('VITE_CRM_NEXT_ACTION_QUEUE_ENABLED', 'false');
    expect(withNextActionQueueNav(items, 'internal')).toEqual(items);
  });

  it('calls only the queue function, with a whole cursor, and fails on an error', async () => {
    const rpc = vi.fn(async (_name: string, _args: unknown) => ({ data: page([]), error: null as unknown }));
    const api = createNextActionQueueApi({ rpc } as never);
    await api.readNextActionQueuePage('artist-a', null);
    await api.readNextActionQueuePage('artist-a', cursor('1') as never);
    expect(rpc.mock.calls).toEqual([
      ['read_next_action_queue', { p_artist_id: 'artist-a', p_after_kind: null, p_after_id: null }],
      ['read_next_action_queue', { p_artist_id: 'artist-a', p_after_kind: 'client', p_after_id: uuid('1') }],
    ]);
    rpc.mockResolvedValueOnce({ data: null as never, error: { code: '42501', message: 'synthetic' } });
    await expect(api.readNextActionQueuePage('artist-a', null)).rejects.toThrow();
  });

  // The row public.read_next_action_queue returns for a Gmail-only client,
  // asserted verbatim in 425_next_action_rules_s1.sql.
  const gmail = { unit: { kind: 'client', id: 'f4250007-0000-4000-8000-000000000001' }, rule: 'message_unclear',
    rank: 22, block: 'review', review: true, also: ['source_stale'], unplaced: 0, target: null,
    conversation_id: null, evidence: 'provider', missing: ['account_binding'] };

  it('keeps a Gmail duty and every other row of the queue', async () => {
    show(async () => page([row('2'), gmail]));
    expect(await screen.findByText('Synthetic 2')).toBeTruthy();
    expect(screen.getByText('Synthetic 1')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText(/Check the message/)).toBeTruthy();
    expect(screen.getByText(/Also: Check the source/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('still refuses a pseudo conversation id', () => {
    const value = page([{ ...gmail, conversation_id: `gmail:${gmail.unit.id}` }]);
    expect(() => parseQueuePage(value, 'artist-a')).toThrow(QueueContractError);
  });

  it('keeps unknown values as null and never calls a review row done', () => {
    const [parsed] = parseQueuePage(page([row('1', { block: 'clear', review: true, unplaced: null })]), 'artist-a').rows;
    expect(parsed).toMatchObject({ block: 'review', unplaced: null, target: null, evidence: null, missing: null });
  });

  it.each([
    ['another artist', page([], null, { artist_id: 'artist-b' })],
    ['unknown version', page([], null, { version: 'next-action-queue.v2' })],
    ['complete with a cursor', page([], null, { next_after: cursor('1') })],
    ['incomplete without a cursor', page([], null, { complete: false })],
    ['unknown unit kind', page([row('1', { unit: { kind: 'project', id: uuid('1') } })])],
    ['absent field', page([row('1', { conversation_id: undefined })])],
    ['empty incomplete page', page([], cursor('1'))],
    ['cursor past the last unit', page([row('1')], cursor('2'))],
    ['cursor before the last unit', page([row('1'), row('2')], cursor('1'))],
    ['cursor of another kind', page([row('1')], { kind: 'conversation', id: uuid('1') })],
    ['units out of order', page([row('2'), row('1')])],
    ['unit twice', page([row('1'), row('1')])],
    ['negative count', page([row('1', { unplaced: -1 })])],
    ['fractional count', page([row('1', { unplaced: 0.5 })])],
    ['rank zero', page([row('1', { rank: 0 })])],
    ['rank beyond the table', page([row('1', { rank: 100 })])],
    ['unit id', page([row('1', { unit: { kind: 'client', id: '1' } })])],
    ['target', page([row('1', { target: 'project:1' })])],
    ['conversation id', page([row('1', { conversation_id: 'constructor' })])],
  ])('refuses a page: %s', (_name, value) => {
    expect(() => parseQueuePage(value, 'artist-a')).toThrow(QueueContractError);
  });

  it('pages in unit order, shows rank order and reports a capped read as incomplete', async () => {
    const pages = [page([row('2', { rank: 70 })], cursor('2')), page([row('3', { rank: 10 })])];
    const read = vi.fn(async () => pages[read.mock.calls.length - 1]);
    const queue = await readQueue(read, 'artist-a');
    expect(queue.rows.map((item) => item.unit.id)).toEqual([uuid('3'), uuid('2')]);
    expect(read).toHaveBeenLastCalledWith('artist-a', cursor('2'));
    expect((await readQueue(async () => page([row('2')], cursor('2')), 'artist-a', 1)).complete).toBe(false);
  });

  it('refuses a later page that repeats or goes back', async () => {
    for (const second of ['2', '1']) {
      const pages = [page([row('2')], cursor('2')), page([row(second)])];
      const read = vi.fn(async () => pages[read.mock.calls.length - 1]);
      await expect(readQueue(read, 'artist-a')).rejects.toThrow('out of order');
    }
  });

  it('is clear only on a positively empty nothing_open row', () => {
    const block = (over: Record<string, unknown>) =>
      parseQueuePage(page([row('1', { ...clear, ...over })]), 'artist-a').rows[0]!.block;
    expect(block({})).toBe('clear');
    for (const over of [{ rule: 'reply_required' }, { rule: 'constructor' }, { rank: 20 }, { review: true },
      { also: ['follow_up_due'] }, { unplaced: 1 }, { unplaced: null }]) {
      expect(block(over)).toBe('review');
    }
  });

  it('surfaces prototype names, unknown extras and a contradicting clear row', async () => {
    show(async () => page([
      row('1', { rule: 'constructor', block: 'waiting' }),
      row('2', { rule: 'on_hold', rank: 88, block: 'waiting', also: ['toString'] }),
      row('3', { ...clear, also: ['follow_up_due'] }),
      row('4', { ...clear, unplaced: 2 }),
    ]));
    expect(await screen.findByRole('heading', { name: 'To check' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Waiting' })).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText(/Also: Do the follow-up/)).toBeTruthy();
    expect(screen.queryByText('Nothing open.')).toBeNull();
  });

  it('keeps a paused obligation, an unknown rule and a new question visible', async () => {
    show(async () => page([
      row('1', { rule: 'on_hold', rank: 88, block: 'waiting', also: ['agreement_unproven', 'source_stale'] }),
      row('2', { rule: 'a_later_rule', block: 'clear' }),
      row('3'),
      row('4', clear),
    ]));
    expect(await screen.findByText('Synthetic 3')).toBeTruthy();
    expect(screen.getByText(/Also: Confirm what is agreed, Check the source/)).toBeTruthy();
    expect(screen.getByText(/Check the record/)).toBeTruthy();
    expect(screen.queryByText('Synthetic 4')).toBeNull();
    expect(screen.queryByText('Nothing open.')).toBeNull();
  });

  it('does not say nothing is open after a failed read', async () => {
    show(async () => { throw new Error('synthetic'); });
    expect((await screen.findByRole('alert')).textContent).toContain('could not be read');
    expect(screen.queryByText('Nothing open.')).toBeNull();
  });

  it('says nothing is open only for a complete empty queue', async () => {
    show(async () => page([]));
    expect(await screen.findByText('Nothing open.')).toBeTruthy();
  });
});
