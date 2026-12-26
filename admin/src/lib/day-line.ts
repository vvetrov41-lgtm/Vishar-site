// Where each of today's bookings sits on one line from first start to last end.

export interface DayLineEntry { id: string; start: number; end: number }
export interface DayLineBlock { id: string; left: number; width: number; lane: number }
export interface DayLine { from: number; to: number; lanes: number; blocks: DayLineBlock[]; hours: number[] }

const HOUR = 3_600_000;
/** A half-hour consultation still has to be wide enough to press on a phone. */
const MIN_SHARE = 1 / 6;

export function buildDayLine(entries: DayLineEntry[]): DayLine | null {
  const rows = entries.filter((row) => row.end > row.start).sort((a, b) => a.start - b.start);
  if (rows.length === 0) return null;
  // Whole hours on the clock of the person looking, half-hour zones included.
  const shift = (new Date(rows[0]!.start).getTimezoneOffset() % 60) * 60_000;
  const from = Math.floor((rows[0]!.start - shift) / HOUR) * HOUR + shift;
  const to = Math.max(from + 4 * HOUR, Math.ceil((Math.max(...rows.map((row) => row.end)) - shift) / HOUR) * HOUR + shift);
  const span = to - from;
  const laneEnds: number[] = [];
  const blocks = rows.map((row) => {
    const width = Math.max(MIN_SHARE, (row.end - row.start) / span);
    const left = Math.min(1 - width, (row.start - from) / span);
    let lane = laneEnds.findIndex((end) => end <= left + 1e-9);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = left + width;
    return { id: row.id, left, width, lane };
  });
  const step = Math.ceil(span / HOUR / 5);
  const hours: number[] = [];
  for (let at = from; at < to; at += step * HOUR) hours.push(at);
  return { from, to, lanes: laneEnds.length, blocks, hours };
}
