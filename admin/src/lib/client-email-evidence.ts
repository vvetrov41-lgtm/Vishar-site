import type { GmailClientMetadataSnapshot } from './gmail-metadata-api';
import type { EmailMessage } from './types';
import { emailDisplayState } from './messenger';
import { emailThreadRouteKey, groupEmailThreads, threadNeedsOperator } from './email-threads';

export interface ClientEmailEvidence {
  /** Latest known direction, not a claim that the mailbox is up to date. */
  latestDirection: 'inbound' | 'outbound' | null;
  latestAt: string | null;
  lastSnapshotRefreshAt: string | null;
  /** Missing data is different from a successful read with no rows. */
  incomplete: boolean;
  operatorThreadKey: string | null;
  operatorReason: 'awaiting_approval' | 'send_failed' | null;
}

function timestamp(value: string | null | undefined): number {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : -Infinity;
}

/** Read-only evidence for one authorized artist/client pair.
 * Never merge artists, infer an inbound reply from outbound records, or
 * count drafts/failed delivery as an answered message. No live mailbox calls.
 * Consumers must retain the snapshot timestamp and distinguish known activity
 * from a definitive no-reply decision when reads are missing or stale.
 */
export function summariseClientEmailEvidence(
  scope: { artistId: string; clientId: string },
  snapshots: readonly GmailClientMetadataSnapshot[] | null,
  messages: readonly EmailMessage[] | null,
): ClientEmailEvidence {
  const matches = (row: { artist_id: string; client_id: string | null }) =>
    row.artist_id === scope.artistId && row.client_id === scope.clientId;
  const scopedSnapshots = (snapshots ?? []).filter(matches);
  const scopedMessages = (messages ?? []).filter(matches);
  const snapshot = [...scopedSnapshots]
    .sort((a, b) => timestamp(b.last_message_at) - timestamp(a.last_message_at))[0];
  const sent = scopedMessages.filter((message) => {
    const state = emailDisplayState(message);
    return message.status === 'sent' && (state === 'accepted' || state === 'delivered')
      && Number.isFinite(timestamp(message.sent_at));
  }).sort((a, b) => timestamp(b.sent_at) - timestamp(a.sent_at))[0];
  const snapshotAt = timestamp(snapshot?.last_message_at);
  const sentAt = timestamp(sent?.sent_at);
  // Equal timestamps do not prove an outbound answer followed an inbound.
  const latest = sentAt > snapshotAt
    ? { direction: 'outbound' as const, at: sent.sent_at }
    : Number.isFinite(snapshotAt)
      ? { direction: snapshot.direction, at: snapshot.last_message_at }
      : { direction: null, at: null };
  // Match the client/artist mailbox destination: it aggregates enquiry-linked
  // and client-only outbound records before selecting actionable work.
  const operatorThread = groupEmailThreads(scopedMessages.map(message => ({
    ...message, enquiry_id: null,
  }))).find(threadNeedsOperator);
  return {
    latestDirection: latest.direction,
    latestAt: latest.at,
    lastSnapshotRefreshAt: snapshot?.refreshed_at ?? null,
    incomplete: snapshots === null || messages === null,
    operatorThreadKey: operatorThread ? emailThreadRouteKey(operatorThread) : null,
    operatorReason: operatorThread?.state === 'send_failed' ? 'send_failed'
      : operatorThread?.state === 'awaiting_approval' ? 'awaiting_approval' : null,
  };
}
