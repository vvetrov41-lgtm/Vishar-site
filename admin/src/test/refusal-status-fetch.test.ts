import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { withRefusalStatus } from '../lib/refusal-status-fetch';
import { isAccessDenied, isTransientFailure } from '../lib/session-recheck';

// Through the real supabase-js, because what it leaves out is the point.
const read = async (response: () => Response) => {
  const client = createClient('https://example.supabase.co', 'key', {
    global: { fetch: withRefusalStatus(vi.fn(async () => response())) }, auth: { persistSession: false },
  });
  return (await client.from('clients').select('id')).error;
};

describe('what a refused read says about access', () => {
  it.each([[403, 'service unavailable'], [401, 'Failed to fetch'], [403, '<html>upstream timeout</html>'], [403, '']])('%i with the text "%s" is a refusal', async (status, text) => {
    const error = await read(() => new Response(text, { status }));
    expect(error).toMatchObject({ status, message: text });
    expect(isAccessDenied(error)).toBe(true);
    expect(isTransientFailure(error)).toBe(false);
  });

  it('keeps the database error as it was', async () => {
    const body = { code: '42501', message: 'permission denied', details: null, hint: null };
    expect(await read(() => Response.json(body, { status: 403 }))).toMatchObject(body);
  });

  it('leaves an outage transient, and other answers untouched', async () => {
    expect(isTransientFailure(await read(() => new Response('upstream request timeout', { status: 400 })))).toBe(true);
    const auth = new Response('no', { status: 403 });
    expect(await withRefusalStatus(async () => auth)('https://example.supabase.co/auth/v1/user')).toBe(auth);
  });
});
