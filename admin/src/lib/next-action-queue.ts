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
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ID = new RegExp(`^${UUID}$`);
const TARGET = new RegExp(`^(project|enquiry|conversation|gmail|client):${UUID}$`);
const match = (value: unknown, shape: RegExp): string =>
  typeof value === 'string' && shape.test(value) ? value : fail('malformed id');
const within = (value: unknown, min: number, max: number): number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max
    ? value as number : fail('number out of range');
// The order of next_action_units: kind, then id, both as plain code units.
const later = (a: UnitRef, b: UnitRef) => a.kind > b.kind || (a.kind === b.kind && a.id > b.id);

function unit(value: unknown): UnitRef {
  const { kind, id } = object(value);
  return kind === 'client' || kind === 'conversation' ? { kind, id: match(id, ID) } : fail('unknown unit kind');
}

function row(value: unknown): QueueRow {
  const v = object(value);
  const review = typeof v.review === 'boolean' ? v.review : fail('review flag');
  const block = BLOCKS.includes(v.block as string) ? v.block as QueueBlock : fail('unknown block');
  const rule = text(v.rule);
  const rank = within(v.rank, 1, 99);
  const also = texts(v.also);
  const unplaced = v.unplaced === null ? null : within(v.unplaced, 0, Number.MAX_SAFE_INTEGER);
  // Done is only what the server positively says is empty; anything else is checked.
  const done = rule === 'nothing_open' && rank === 98 && !review && also.length === 0 && unplaced === 0;
  return {
    unit: unit(v.unit),
    rule,
    rank,
    block: block === 'clear' && !done ? 'review' : block,
    review,
    also,
    unplaced,
    target: v.target === null ? null : match(v.target, TARGET),
    conversationId: v.conversation_id === null ? null : match(v.conversation_id, ID),
    evidence: textOrNull(v.evidence),
    missing: v.missing === null ? null : texts(v.missing),
  };
}

/**
 * One page, accepted whole or not at all: the artist asked for, units strictly
 * after the cursor, and a next cursor that is exactly the last unit read.
 */
export function parseQueuePage(value: unknown, artistId: string, after: UnitRef | null = null): QueuePage {
  const v = object(value);
  if (v.version !== 'next-action-queue.v1') fail('unknown version');
  if (v.artist_id !== artistId) fail('another artist');
  if (!Array.isArray(v.rows)) fail('rows');
  if (typeof v.complete !== 'boolean') fail('completeness');
  if (v.complete !== (v.next_after === null)) fail('cursor disagrees with completeness');
  const rows = (v.rows as unknown[]).map(row);
  let previous = after;
  for (const item of rows) {
    if (previous && !later(item.unit, previous)) fail('units out of order');
    previous = item.unit;
  }
  if (v.complete) return { rows, next: null };
  const last = rows[rows.length - 1];
  if (!last) return fail('empty incomplete page');
  const next = unit(v.next_after);
  if (next.kind !== last.unit.kind || next.id !== last.unit.id) fail('cursor is not the last unit');
  return { rows, next };
}

const key = (u: UnitRef) => `${u.kind}:${u.id}`;

/**
 * Reads every page. A page that does not continue where the last one ended is an
 * error; hitting the page limit returns what was read, marked incomplete.
 */
export async function readQueue(read: ReadQueuePage, artistId: string, maxPages = 50): Promise<Queue> {
  const rows: QueueRow[] = [];
  let after: UnitRef | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result: QueuePage = parseQueuePage(await read(artistId, after), artistId, after);
    rows.push(...result.rows);
    after = result.next;
    if (!after) return { rows: sort(rows), complete: true };
  }
  return { rows: sort(rows), complete: false };
}

const sort = (rows: QueueRow[]) =>
  [...rows].sort((a, b) => a.rank - b.rank || key(a.unit).localeCompare(key(b.unit)));
