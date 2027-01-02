// Reels Lab data as the CRM uses it: types of the connector answers, the local
// package check, and the comparison of same-age readings.
//
// Nothing here talks to Meta. The connector derives the package identity, reads
// the audio metadata and measures the stored files again on its side.

export type ReelAudio =
  | { source: 'none' }
  | { source: 'manual'; title: string }
  | { source: 'library'; audio_id: string; title: string | null; artist: string | null; duration_ms: number | null; preview_url: string | null };
export type ReelTrack = Extract<ReelAudio, { source: 'library' }>;

export type ReelItemState = 'draft' | 'scheduled' | 'container' | 'publishing' | 'unknown' | 'confirming'
  | 'published' | 'failed' | 'missed' | 'cancelled';

export interface ReelItem {
  id: string; position: number; variant_id: string; render_sha256: string; duration_ms: number;
  style: string; tempo_bpm: number | null; caption: string; cover_ms: number; audio: ReelAudio | null;
  scheduled_at: string | null; state: ReelItemState; uploaded: boolean; has_file: boolean;
  media_id: string | null; published_at: string | null; error_code: string | null;
  placement: 'trial' | 'regular' | null; graduated_at: string | null;
  linkage_source?: 'provider_publish' | 'operator_attested' | null;
}
export interface ReelBatch { id: string; package_id: string; revision: number; created_at: string; items: ReelItem[] }

export type ReelAge = 24 | 72 | 168;
export type ReelAudience = 'non_followers' | 'mixed_after_graduation' | 'regular';
export interface ReelReading {
  media_id: string; age_hours: ReelAge; status: 'pending' | 'due' | 'missed' | 'captured';
  audience: ReelAudience | null; bundle: any;
}
export type PublishingStatus = 'off' | 'app_not_configured' | 'reconnect_required' | 'consent_needed' | 'consented';
export interface ReelLabState {
  publishing: { status: PublishingStatus; expires_at: string | null };
  batches: ReelBatch[];
  /** null: the statistics consent or its schedule is off. */
  readings: ReelReading[] | null;
}

// ---------------------------------------------------------------------------
// Package files
// ---------------------------------------------------------------------------

export class ReelPackageError extends Error {
  constructor(public readonly reason: 'manifest' | 'profile' | 'files') { super(reason); }
}

/** Matches the chosen files to the manifest by content, not by name. */
export async function readReelPackage(files: File[], artistSlug: string): Promise<{ manifest: any; videos: Map<string, File> }> {
  const source = files.find((file) => file.name === 'manifest.json');
  let manifest: any = null;
  try { manifest = source && source.size < 65_536 ? JSON.parse(await source.text()) : null; } catch { /* reported below */ }
  if (manifest?.format !== 'vishar-reels-package/1' || !Array.isArray(manifest.items) || manifest.items.length !== 5) {
    throw new ReelPackageError('manifest');
  }
  if (manifest.profile !== artistSlug) throw new ReelPackageError('profile');
  const videos = new Map<string, File>();
  for (const file of files) {
    if (!file.name.endsWith('.mp4') || file.size > 100 * 1024 * 1024) continue;
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    videos.set([...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join(''), file);
  }
  if (!manifest.items.every((item: any) => videos.has(item?.render_sha256))) throw new ReelPackageError('files');
  return { manifest, videos };
}

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

export type ApprovalProblem = 'consent' | 'unsaved' | 'upload' | 'audio' | 'manual_audio' | 'time' | 'gap';

/** What still stops one approval. The database checks the same and decides. */
export function approvalProblems(batch: ReelBatch, status: PublishingStatus, unsaved: boolean, now = Date.now()): ApprovalProblem[] {
  const drafts = batch.items.filter((item) => item.state === 'draft');
  const times = batch.items.filter((item) => item.scheduled_at && !['cancelled', 'failed', 'missed'].includes(item.state))
    .map((item) => Date.parse(item.scheduled_at!)).sort((a, b) => a - b);
  const problems: [ApprovalProblem, boolean][] = [
    ['consent', status !== 'consented'],
    ['unsaved', unsaved],
    ['upload', drafts.some((item) => !item.uploaded)],
    ['audio', drafts.some((item) => !item.audio)],
    ['manual_audio', drafts.some((item) => item.audio?.source === 'manual')],
    ['time', drafts.some((item) => !item.scheduled_at || Date.parse(item.scheduled_at) < now + 10 * 60_000
      || Date.parse(item.scheduled_at) > now + 30 * 86_400_000)],
    ['gap', times.some((time, index) => index > 0 && time - times[index - 1] < 3 * 3_600_000)],
  ];
  return problems.filter(([, present]) => present).map(([name]) => name);
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

/** Below this reach a rate moves too much with every single viewer. */
export const MIN_REACH = 300;
export type ReelSignal = 'kept' | 'saved' | 'shares';
export type ReelDifference = 'style' | 'tempo' | 'duration' | 'audio' | 'caption' | 'cover' | 'time';
export interface ReelResultRow { item: ReelItem; views: number | null; reach: number | null; kept: number | null; saved: number | null; shares: number | null }
export interface ReelComparison {
  age: ReelAge; audience: ReelAudience; rows: ReelResultRow[];
  /** Only leads larger than the sampling noise of both videos. */
  leads: { signal: ReelSignal; leader: ReelItem; runnerUp: ReelItem; differs: ReelDifference[] }[];
  tooSmall: number;
}

function differences(a: ReelItem, b: ReelItem): ReelDifference[] {
  const track = (item: ReelItem) => (item.audio?.source === 'library' ? item.audio.audio_id : JSON.stringify(item.audio));
  const hour = (item: ReelItem) => new Date(item.published_at ?? 0).getUTCHours();
  const pairs: [ReelDifference, boolean][] = [
    ['style', a.style !== b.style], ['tempo', a.tempo_bpm !== b.tempo_bpm],
    ['duration', Math.abs(a.duration_ms - b.duration_ms) > 500], ['audio', track(a) !== track(b)],
    ['caption', a.caption !== b.caption], ['cover', a.cover_ms !== b.cover_ms], ['time', hour(a) !== hour(b)],
  ];
  return pairs.filter(([, present]) => present).map(([name]) => name);
}

/**
 * Compares videos only at the same age and with the same audience. Rates are
 * shares of reach; `kept` is 100 minus Meta's skip rate. A lead is a fact about
 * these videos, never a reason why.
 */
export function compareReels(items: ReelItem[], readings: ReelReading[]): ReelComparison[] {
  const groups = new Map<string, ReelComparison>();
  for (const reading of readings) {
    const item = items.find((candidate) => candidate.media_id === reading.media_id);
    if (!item || reading.status !== 'captured' || !reading.audience) continue;
    const metric = (name: string): number | null => {
      const value = reading.bundle?.insights?.data?.find((entry: any) => entry?.name === name)?.values?.[0]?.value;
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    };
    const reach = metric('reach');
    const rate = (name: string) => {
      const value = metric(name);
      return value === null || !reach ? null : (value / reach) * 100;
    };
    const skip = metric('reels_skip_rate');
    const key = `${reading.age_hours}:${reading.audience}`;
    if (!groups.has(key)) groups.set(key, { age: reading.age_hours, audience: reading.audience, rows: [], leads: [], tooSmall: 0 });
    groups.get(key)!.rows.push({ item, views: metric('views'), reach, kept: skip === null ? null : 100 - skip, saved: rate('saved'), shares: rate('shares') });
  }
  for (const group of groups.values()) {
    group.rows.sort((a, b) => a.item.position - b.item.position);
    const enough = group.rows.filter((row) => (row.reach ?? 0) >= MIN_REACH);
    group.tooSmall = group.rows.length - enough.length;
    for (const signal of ['kept', 'saved', 'shares'] as const) {
      const [first, second] = enough.filter((row) => row[signal] !== null).sort((a, b) => b[signal]! - a[signal]!);
      if (!first || !second) continue;
      const variance = (row: ReelResultRow) => {
        const share = Math.min(Math.max(row[signal]! / 100, 0), 1);
        return (share * (1 - share)) / row.reach!;
      };
      const noise = 2 * Math.sqrt(variance(first) + variance(second)) * 100;
      if (first[signal]! - second[signal]! > noise) {
        group.leads.push({ signal, leader: first.item, runnerUp: second.item, differs: differences(first.item, second.item) });
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.age - a.age || a.audience.localeCompare(b.audience));
}
