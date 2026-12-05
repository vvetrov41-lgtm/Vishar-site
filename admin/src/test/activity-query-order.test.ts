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
});
