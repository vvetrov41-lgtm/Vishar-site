// Read-only client for the Next Action queue (next-action-queue.v1).
// Dormant: no screen imports it and no RPC serves it yet, so the transport is
// injected. It checks what the server says and never derives a rule itself.
// Contract: specs/next-action-authority/s4-queue.md

export type UnitKind = 'client' | 'conversation';
export type QueueBlock = 'act' | 'to_confirm' | 'review' | 'waiting' | 'clear';
export interface UnitRef { kind: UnitKind; id: string }

export interface QueueRow {
  unit: UnitRef;
  rule: string;
  rank: number;
  block: QueueBlock;
  review: boolean;
  also: string[];
  unplaced: number | null;
  target: string | null;
  conversationId: string | null;
  evidence: string | null;
  missing: string[] | null;
}

export interface QueuePage { rows: QueueRow[]; next: UnitRef | null }
export interface Queue { rows: QueueRow[]; complete: boolean }

export type ReadQueuePage = (artistId: string, after: UnitRef | null) => Promise<unknown>;

export class QueueContractError extends Error {}

const BLOCKS: readonly string[] = ['act', 'to_confirm', 'review', 'waiting', 'clear'];
const fail = (why: string): never => { throw new QueueContractError(why); };
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : fail('not an object');
const text = (value: unknown): string => typeof value === 'string' && value !== '' ? value : fail('missing text');
const textOrNull = (value: unknown): string | null => value === null ? null : text(value);
const texts = (value: unknown): string[] => Array.isArray(value) ? value.map(text) : fail('not a list');

function unit(value: unknown): UnitRef {
  const { kind, id } = object(value);
  return kind === 'client' || kind === 'conversation' ? { kind, id: text(id) } : fail('unknown unit kind');
}

function row(value: unknown): QueueRow {
  const v = object(value);
  const review = typeof v.review === 'boolean' ? v.review : fail('review flag');
  const block = BLOCKS.includes(v.block as string) ? v.block as QueueBlock : fail('unknown block');
  return {
    unit: unit(v.unit),
    rule: text(v.rule),
    rank: Number.isInteger(v.rank) ? v.rank as number : fail('rank'),
    // A row that asks for review is never presented as done.
    block: block === 'clear' && review ? 'review' : block,
    review,
    also: texts(v.also),
    unplaced: v.unplaced === null ? null : Number.isInteger(v.unplaced) ? v.unplaced as number : fail('unplaced'),
    target: textOrNull(v.target),
    conversationId: textOrNull(v.conversation_id),
    evidence: textOrNull(v.evidence),
    missing: v.missing === null ? null : texts(v.missing),
  };
}

/** One page, accepted whole or not at all: it must be about the artist asked for. */
export function parseQueuePage(value: unknown, artistId: string): QueuePage {
  const v = object(value);
  if (v.version !== 'next-action-queue.v1') fail('unknown version');
  if (v.artist_id !== artistId) fail('another artist');
  if (!Array.isArray(v.rows)) fail('rows');
  if (typeof v.complete !== 'boolean') fail('completeness');
  if (v.complete !== (v.next_after === null)) fail('cursor disagrees with completeness');
  return { rows: (v.rows as unknown[]).map(row), next: v.complete ? null : unit(v.next_after) };
}

const key = (u: UnitRef) => `${u.kind}:${u.id}`;

/**
 * Reads every page. A repeated unit or a cursor that does not move is an error;
 * hitting the page limit returns what was read, marked incomplete.
 */
export async function readQueue(read: ReadQueuePage, artistId: string, maxPages = 50): Promise<Queue> {
  const rows: QueueRow[] = [];
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let after: UnitRef | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result: QueuePage = parseQueuePage(await read(artistId, after), artistId);
    for (const item of result.rows) {
      if (seen.has(key(item.unit))) fail('unit listed twice');
      seen.add(key(item.unit));
      rows.push(item);
    }
    after = result.next;
    if (!after) return { rows: sort(rows), complete: true };
    if (cursors.has(key(after))) fail('cursor did not move');
    cursors.add(key(after));
  }
  return { rows: sort(rows), complete: false };
}

const sort = (rows: QueueRow[]) =>
  [...rows].sort((a, b) => a.rank - b.rank || key(a.unit).localeCompare(key(b.unit)));
