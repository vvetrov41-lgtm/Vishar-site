// Dormant Next Action queue: off by default, not mounted, and never "all clear"
// on a failed, partial or foreign answer. Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextActionQueue, nextActionQueueEnabled } from '../components/NextActionQueue';
import { parseQueuePage, readQueue, QueueContractError } from '../lib/next-action-queue';

const row = (id: string, over: Record<string, unknown> = {}) => ({
  unit: { kind: 'client', id }, rule: 'reply_required', rank: 20, block: 'act', review: false, also: [],
  unplaced: 0, target: null, conversation_id: null, evidence: null, missing: null, ...over,
});
const page = (rows: unknown[], next: unknown = null, over: Record<string, unknown> = {}) => ({
  version: 'next-action-queue.v1', artist_id: 'artist-a', rows, complete: next === null, next_after: next, ...over,
});
const cursor = (id: string) => ({ kind: 'client', id });
const show = (read: () => Promise<unknown>) => render(
  <NextActionQueue artistId="artist-a" read={read} language="en" labelFor={(unit) => `Synthetic ${unit.id}`} />,
);

afterEach(() => vi.unstubAllEnvs());

describe('next action queue', () => {
  it('is off by default and nothing imports the screen', () => {
    expect(nextActionQueueEnabled()).toBe(false);
    const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../test/**'],
      { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const importers = Object.keys(sources)
      .filter((file) => /['"][^'"]*(NextActionQueue|next-action-queue)['"]/.test(sources[file]!));
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(importers).toEqual(['../components/NextActionQueue.tsx']);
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
    ['unknown unit kind', page([row('1', { unit: { kind: 'project', id: '1' } })])],
    ['absent field', page([row('1', { conversation_id: undefined })])],
  ])('refuses a page: %s', (_name, value) => {
    expect(() => parseQueuePage(value, 'artist-a')).toThrow(QueueContractError);
  });

  it('pages in rank order and reports a capped read as incomplete', async () => {
    const pages = [page([row('2', { rank: 70 })], cursor('2')), page([row('3', { rank: 10 })])];
    const read = vi.fn(async () => pages[read.mock.calls.length - 1]);
    const queue = await readQueue(read, 'artist-a');
    expect(queue.rows.map((item) => item.unit.id)).toEqual(['3', '2']);
    expect(read).toHaveBeenLastCalledWith('artist-a', cursor('2'));
    expect((await readQueue(async () => page([row('2')], cursor('2')), 'artist-a', 1)).complete).toBe(false);
  });

  it('refuses a unit listed twice and a cursor that does not move', async () => {
    await expect(readQueue(async () => page([row('1')], cursor('1')), 'artist-a')).rejects.toThrow('twice');
    await expect(readQueue(async () => page([], cursor('1')), 'artist-a')).rejects.toThrow('did not move');
  });

  it('keeps a paused obligation, an unknown rule and a new question visible', async () => {
    show(async () => page([
      row('1', { rule: 'on_hold', rank: 88, block: 'waiting', also: ['agreement_unproven', 'source_stale'] }),
      row('2', { rule: 'a_later_rule', block: 'clear' }),
      row('3'),
      row('4', { rule: 'nothing_open', rank: 98, block: 'clear' }),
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
