#!/usr/bin/env node
// Synthetic only: the old RPC is called again only when PostgREST says the named
// account wrapper does not exist, and a failed hash changes nothing but provenance.
import assert from 'node:assert/strict';
import { providerAccountFingerprint, rpcWithAccount } from '../workers/lib/provider-account.js';
import { createSupabaseClient } from '../workers/lib/supabase.js';
import { createInstagramSupabase } from '../workers/lib/instagram-supabase.js';
import { sendWhatsappMessage } from '../workers/lib/whatsapp.js';
import { bindingNameFor } from '../workers/lib/provider-routing.js';

const env = {
  SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
  SUPABASE_SECRET_KEY: ['sb', 'secret', 'synthetic_value_for_tests'].join('_'),
  SUPABASE_PUBLISHABLE_KEY: ['sb', 'publishable', 'synthetic_value_for_tests'].join('_'),
};
const WRAPPER = 'service_record_outbox_result_with_account';

for (const [create, LEGACY] of [
  [createSupabaseClient, 'record_whatsapp_outbox_result'],
  [createInstagramSupabase, 'record_communication_outbox_result'],
]) {
  for (const [status, code, replayed] of [
    [404, 'PGRST202', true],
    [404, undefined, false], [404, '42P01', false], [404, '42883', false], [404, 'PGRST205', false],
    [400, 'PGRST202', false], [500, 'PGRST202', false], ['lost', undefined, false], ['unreadable', undefined, false],
  ]) {
    const calls = [];
    const client = create(env, async (url) => {
      const name = String(url).split('/').pop();
      calls.push(name);
      if (name === LEGACY) return Response.json({ status: 'succeeded' });
      if (status === 'lost') throw new Error('reset');
      if (status === 'unreadable') return new Response('<html>', { status: 404 });
      return Response.json(code ? { code } : {}, { status });
    });
    const call = rpcWithAccount(client, WRAPPER, LEGACY, { p_outbox_id: 'synthetic' }, 'a'.repeat(64));
    if (replayed) await call;
    else await assert.rejects(call);
    assert.deepEqual(calls, replayed ? [WRAPPER, LEGACY] : [WRAPPER], `${create.name} ${status} ${code}`);
  }
}

// A digest that throws records no account; the provider request is the same.
const original = crypto.subtle.digest;
crypto.subtle.digest = async () => { throw new Error('unavailable'); };
try {
  assert.equal(await providerAccountFingerprint('whatsapp', '100000000000001'), null);
  const route = { artist_id: '11111111-1111-4111-8111-111111111111', integration_key: 'vladimir-production' };
  const binding = bindingNameFor('whatsapp', route.integration_key);
  const sent = [];
  const result = await sendWhatsappMessage(
    { [binding]: JSON.stringify({ phoneNumberId: '100000000000001', accessToken: 'synthetic-token' }) },
    { ...route, kind: 'whatsapp_message', integration_type: 'whatsapp', provider: 'meta_cloud_api' },
    { to: '447700900001', body: 'Synthetic' },
    async (url) => { sent.push(url); return Response.json({ messages: [{ id: 'wamid.SYNTHETIC0001' }] }); },
  );
  assert.equal(sent.length, 1);
  assert.deepEqual(result, { delivered: true, providerMessageId: 'wamid.SYNTHETIC0001', accountFingerprint: null });
} finally {
  crypto.subtle.digest = original;
}

console.log('Provider account fallback and digest tests passed.');
