import { describe, expect, it } from 'vitest';
import { pulseToTodayItems, type PulseItem, type TodayPulse } from '../lib/today-pulse';
import { CLIENT_ID, VLADIMIR_ARTIST_ID, KRISTINA_ARTIST_ID, SESSION_ID } from './fixtures';

function pulseItem(artistId: string): PulseItem {
  return {
    key: 'gmail-' + CLIENT_ID, kind: 'reply', section: 'inbox',
    reason: 'client_email_unanswered', artist_id: artistId, client_id: CLIENT_ID,
    subject: 'Shared client', href: '/inbox/email/client-' + CLIENT_ID,
    at: '2026-12-01T10:00:00Z', detail: null, sla_state: null, ai_suggestion: null,
    acknowledgement: { kind: 'gmail_reply', entity_id: CLIENT_ID, observed_at: '2026-12-01T10:00:00Z' },
    urgent: true,
  };
}

describe('server Today artist identity', () => {
  it('qualifies legacy mailbox links and keeps distinct UI keys without altering acknowledgement identity', () => {
    const items = [pulseItem(VLADIMIR_ARTIST_ID), pulseItem(KRISTINA_ARTIST_ID)];
    const rows = pulseToTodayItems({ generated_at: '', enabled: true, items, artists: [] } as TodayPulse);
    expect(new Set(rows.map(row => row.key)).size).toBe(2);
    for (const [index, row] of rows.entries()) {
      expect(row.href).toBe('/inbox/email/client-' + CLIENT_ID + '-artist-' + items[index].artist_id);
      expect(row.acknowledgement).toMatchObject({
        artistId: items[index].artist_id, kind: 'gmail_reply', entityId: CLIENT_ID,
        observedAt: items[index].acknowledgement!.observed_at,
      });
    }
  });

  it('qualifies waiting-client email links and preserves the session key used by visit outcome cards', () => {
    const waiting = { ...pulseItem(VLADIMIR_ARTIST_ID), kind: 'client_cold' as const, key: 'silent-' + CLIENT_ID };
    const visit = { ...pulseItem(VLADIMIR_ARTIST_ID), kind: 'visit_outcome' as const,
      key: 'visit-outcome-' + SESSION_ID, href: '/appointments/' + SESSION_ID, acknowledgement: null };
    const rows = pulseToTodayItems({ generated_at: '', enabled: true, items: [waiting, visit], artists: [] } as TodayPulse);
    expect(rows[0].href).toBe('/inbox/email/client-' + CLIENT_ID + '-artist-' + VLADIMIR_ARTIST_ID);
    expect(rows[1]).toMatchObject({ key: visit.key, href: visit.href });
  });
});
