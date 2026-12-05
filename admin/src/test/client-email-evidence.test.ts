import { describe, expect, it } from 'vitest';
import { summariseClientEmailEvidence } from '../lib/client-email-evidence';
import type { GmailClientMetadataSnapshot } from '../lib/gmail-metadata-api';
import type { EmailMessage } from '../lib/types';

const scope = { artistId: 'artist-a', clientId: 'client-a' };
function snapshot(overrides: Partial<GmailClientMetadataSnapshot> = {}): GmailClientMetadataSnapshot {
  return { artist_id: scope.artistId, client_id: scope.clientId, subject: 'Test',
    direction: 'inbound', last_message_at: '2026-12-01T10:00:00Z',
    refreshed_at: '2026-12-01T10:05:00Z', ...overrides };
}
function message(overrides: Partial<EmailMessage> = {}): EmailMessage {
  return { id: 'email-1', artist_id: scope.artistId, client_id: scope.clientId,
    enquiry_id: 'enquiry-1', project_id: null, subject: 'Test',
    to_email: 'sample@example.invalid', created_by_kind: 'human', status: 'sent',
    created_at: '2026-12-01T10:15:00Z', approved_at: '2026-12-01T10:15:00Z',
    sent_at: '2026-12-01T10:20:00Z', failed_at: null, error_code: null,
    provider: 'resend', provider_delivery_status: 'sent', ...overrides };
}

describe('client email evidence', () => {
  it('uses accepted outbound send time after the last inbound snapshot', () => {
    const facts = summariseClientEmailEvidence(scope, [snapshot()], [message()]);
    expect(facts.latestDirection).toBe('outbound');
    expect(facts.latestAt).toBe('2026-12-01T10:20:00Z');
    expect(facts.lastSnapshotRefreshAt).toBe('2026-12-01T10:05:00Z');
  });
  it('preserves a newer inbound reply and does not assume equal timestamps were answered', () => {
    for (const last_message_at of ['2026-12-01T10:20:00Z', '2026-12-01T10:30:00Z']) {
      expect(summariseClientEmailEvidence(scope, [snapshot({ last_message_at })], [message()]).latestDirection).toBe('inbound');
    }
  });
  it('does not count a draft, queued send or bounced message as an answer', () => {
    for (const outbound of [
      message({ status: 'draft', sent_at: null, provider_delivery_status: null }),
      message({ status: 'queued', sent_at: null, provider_delivery_status: null }),
      message({ provider_delivery_status: 'bounced' }),
    ]) {
      expect(summariseClientEmailEvidence(scope, [snapshot()], [outbound]).latestDirection).toBe('inbound');
    }
  });
  it('keeps other artists and other clients out of the evidence', () => {
    const facts = summariseClientEmailEvidence(scope,
      [snapshot(), snapshot({ client_id: 'other' }), snapshot({ artist_id: 'other' })],
      [message({ artist_id: 'other' }), message({ client_id: 'other' })]);
    expect(facts.latestDirection).toBe('inbound');
    expect(facts.operatorThreadKey).toBeNull();
  });
  it('distinguishes missing source data from an empty successful read', () => {
    expect(summariseClientEmailEvidence(scope, [], []).incomplete).toBe(false);
    expect(summariseClientEmailEvidence(scope, null, []).incomplete).toBe(true);
    const partial = summariseClientEmailEvidence(scope, null, [message()]);
    expect(partial.incomplete).toBe(true);
    expect(partial.latestDirection).toBe('outbound');
    expect(partial.lastSnapshotRefreshAt).toBeNull();
    expect(summariseClientEmailEvidence(scope, [snapshot()], null).incomplete).toBe(true);
  });
  it('keeps operator email tasks separate from message direction', () => {
    const facts = summariseClientEmailEvidence(scope, [snapshot()], [
      message({ status: 'failed', sent_at: null, provider_delivery_status: 'failed' }),
    ]);
    expect(facts.latestDirection).toBe('inbound');
    expect(facts.operatorReason).toBe('send_failed');
    expect(facts.operatorThreadKey).toBe('client-client-a-artist-artist-a');
  });
  it('builds an artist-scoped route for client-level failed mail, even when another artist has a newer failure', () => {
    const facts = summariseClientEmailEvidence(scope, [], [
      message({ enquiry_id: null, status: 'failed', sent_at: null }),
      message({ enquiry_id: null, artist_id: 'other-artist', status: 'failed', sent_at: null, created_at: '2026-12-02T10:00:00Z' }),
    ]);
    expect(facts.operatorThreadKey).toBe('client-client-a-artist-artist-a');
    expect(facts.operatorReason).toBe('send_failed');
  });
  it('matches the aggregate mailbox when a newer client draft coexists with an older enquiry failure', () => {
    const facts = summariseClientEmailEvidence(scope, [], [
      message({ id: 'new-draft', enquiry_id: null, status: 'draft', sent_at: null, created_at: '2026-12-02T10:00:00Z' }),
      message({ id: 'old-failure', status: 'failed', sent_at: null }),
    ]);
    expect(facts.operatorReason).toBe('send_failed');
    expect(facts.operatorThreadKey).toBe('client-client-a-artist-artist-a');
  });
  it('does not infer an inbound message from an undated snapshot', () => {
    expect(summariseClientEmailEvidence(scope, [snapshot({ last_message_at: null })], []).latestDirection).toBeNull();
  });
});
