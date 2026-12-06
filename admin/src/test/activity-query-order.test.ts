import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { createApi, type CrmClient } from '../lib/api';

describe('activity history query', () => {
  it('orders equal timestamps by unique ID on every scoped page', async () => {
    const observed: URL[] = [];
    const client = createClient('https://crm-fixture.example.test', 'fixture-key', {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { fetch: async (input) => {
        observed.push(new URL(input instanceof Request ? input.url : input));
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      } },
    });
    const api = createApi(client as unknown as CrmClient);
    const artistId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const projectId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    await api.listActivity({ artistId, projectId, limit: 20, offset: 0 });
    await api.listActivity({ artistId, projectId, limit: 20, offset: 20 });

    expect(observed).toHaveLength(2);
    for (const [page, url] of observed.entries()) {
      expect(url.pathname).toBe('/rest/v1/activity_log');
      expect(url.searchParams.get('artist_id')).toBe(`eq.${artistId}`);
      expect(url.searchParams.get('project_id')).toBe(`eq.${projectId}`);
      expect(url.searchParams.get('limit')).toBe('20');
      expect(url.searchParams.get('offset')).toBe(String(page * 20));
      expect(url.searchParams.get('order')).toBe('occurred_at.desc,id.desc');
    }
  });
  it('sends an exact microsecond cursor and keeps all scope predicates', async () => {
    const observed: URL[] = [];
    const client = createClient('https://crm-fixture.example.test', 'fixture-key', {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
      global: { fetch: async (input) => {
        observed.push(new URL(input instanceof Request ? input.url : input));
        return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
      } },
    });
    const api = createApi(client as unknown as CrmClient);
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const occurredAt = '2026-10-25T01:30:00.000850+01:00';
    await api.listActivity({ artistId: id, projectId: id, clientId: id, enquiryId: id,
      sessionId: id, eventType: 'enquiry.created', before: { occurredAt, id }, limit: 20 });
    const url = observed[0];
    expect(url.searchParams.get('or')).toBe(`(occurred_at.lt."${occurredAt}",and(occurred_at.eq."${occurredAt}",id.lt.${id}))`);
    for (const column of ['artist_id', 'client_id', 'project_id', 'enquiry_id', 'session_id']) {
      expect(url.searchParams.get(column)).toBe(`eq.${id}`);
    }
    expect(url.searchParams.get('event_type')).toBe('eq.enquiry.created');
    expect(url.searchParams.get('offset')).toBe('0');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(url.searchParams.get('order')).toBe('occurred_at.desc,id.desc');

    for (const invalid of [
      { occurredAt: 'infinity', id },
      { occurredAt: '2026-10-25T01:30:00', id },
      { occurredAt: occurredAt + '",id.neq.', id },
      { occurredAt, id: 'x),artist_id.neq.' },
    ]) await expect(api.listActivity({ before: invalid })).rejects.toThrow('invalid_activity_cursor');
    await expect(api.listActivity({ before: { occurredAt, id }, offset: 1 })).rejects.toThrow('invalid_activity_cursor');
    expect(observed).toHaveLength(1);
  });
});
