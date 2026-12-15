// Synthetic tests for resumable Gmail scans. Every id, token and address here is
// fabricated; the fake fetch never reaches a provider or a database.
import assert from 'node:assert/strict';
import test from 'node:test';
import { __testing } from './gmail-metadata-snapshot.js';

const { resumeGmailScan, stageGmailScanChunk } = __testing;

const ENV = {
  VISHAR_ENVIRONMENT: 'production',
  GMAIL_READ_ENABLED: 'true',
  SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
};
const MAILBOX = { artist_id: '00000000-0000-4000-8000-0000000000a1', integration_key: 'key-test', external_account_label: 'box@example.test' };
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const GEN = '00000000-0000-4000-8000-0000000000e1';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

// Fake Gmail: a list page per token, and a metadata read per message id.
function fakeGmail({ pages, failIds = new Set(), listStatus = 200 }) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    if (u.pathname.endsWith('/messages')) {
      if (listStatus !== 200) return json({ error: 'upstream' }, listStatus);
      const page = pages[u.searchParams.get('pageToken') ?? 'first'];
      return json(page);
    }
    const id = u.pathname.split('/').pop();
    if (failIds.has(id)) return json({ error: 'upstream' }, 500);
    return json({
      id, threadId: `t-${id}`, internalDate: String(Date.parse('2026-12-10T10:00:00Z')),
      labelIds: [], payload: { headers: [{ name: 'From', value: 'box@example.test' }] },
    });
  };
  return { fetchImpl, calls };
}

const listOf = (ids, nextPageToken) => ({
  messages: ids.map((id) => ({ id })),
  ...(nextPageToken ? { nextPageToken } : {}),
});

test('a page is read with its resume token and reports the next token when every message is read', async () => {
  const { fetchImpl, calls } = fakeGmail({ pages: { 'tok-2': listOf(['1a2b3c4d5e6f0003', '1a2b3c4d5e6f0004']), first: listOf(['1a2b3c4d5e6f0001', '1a2b3c4d5e6f0002'], 'tok-2') } });
  const scan = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, fetchImpl, 20, null, scan, null);
  assert.equal(scan.ok, true);
  assert.equal(scan.nextPageToken, 'tok-2');
  assert.match(calls[0], /maxResults=20/);
  assert.doesNotMatch(calls[0], /pageToken=/);

  const second = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, fetchImpl, 20, null, second, 'tok-2');
  assert.equal(second.ok, true);
  assert.equal(second.nextPageToken, null, 'the last page has no continuation');
});

test('one failed message read makes the page unusable, so the caller never advances past it', async () => {
  const { fetchImpl } = fakeGmail({ pages: { first: listOf(['1a2b3c4d5e6f0001', '1a2b3c4d5e6f0002'], 'tok-2') }, failIds: new Set(['1a2b3c4d5e6f0002']) });
  const scan = { ok: true, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, fetchImpl, 20, null, scan, null);
  assert.equal(scan.ok, false);
});

test('a listing error propagates, and a malformed continuation token marks the page unusable', async () => {
  const failing = fakeGmail({ pages: {}, listStatus: 503 });
  await assert.rejects(__testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, failing.fetchImpl, 20, null, { ok: false }, null));

  const bad = fakeGmail({ pages: { first: listOf(['1a2b3c4d5e6f0001'], 'bad token with spaces') } });
  const scan = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, bad.fetchImpl, 20, null, scan, null);
  assert.equal(scan.ok, false);
  assert.equal(scan.nextPageToken, null);
});

test('a listing that drops an unsafe id is not treated as a whole page', async () => {
  const { fetchImpl } = fakeGmail({ pages: { first: listOf(['1a2b3c4d5e6f0001', '../etc'], null) } });
  const scan = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, fetchImpl, 20, null, scan, null);
  assert.equal(scan.ok, false);
});

test('resume returns the backend generation and a token only for a valid string', async () => {
  const rpc = (row) => async () => json([row]);
  const ok = await resumeGmailScan(ENV, MAILBOX, rpc({ binding_generation: GEN, page_token: 'tok-9' }));
  assert.deepEqual(ok, { generation: GEN, pageToken: 'tok-9', exhausted: false, scanState: 'fresh' });
  const injected = await resumeGmailScan(ENV, MAILBOX, rpc({ binding_generation: GEN, page_token: "x' or 1=1" }));
  assert.equal(injected.pageToken, null, 'an unsafe token starts again from page one');
  const none = await resumeGmailScan(ENV, MAILBOX, async () => json([]));
  assert.deepEqual(none, { generation: null, pageToken: null, exhausted: false, scanState: 'fresh' }, 'no enabled connection means nothing to stage');
});

test('stage sends only the publishable row fields and maps unknown backend answers to refused', async () => {
  let body;
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /service_stage_gmail_scan_chunk$/);
    body = JSON.parse(init.body);
    return json('staged');
  };
  const rows = [{ client_id: CLIENT, subject: 's', last_message_at: '2026-12-10T10:00:00.000Z', direction: 'inbound', refreshed_at: 'x', artist_id: 'y', extra: 'drop me' }];
  assert.equal(await stageGmailScanChunk(ENV, MAILBOX, GEN, 'tok-1', 'tok-2', rows, false, fetchImpl), 'staged');
  assert.equal(body.p_scan_done, false);
  assert.equal(body.p_expected_token, 'tok-1', 'the cursor the run resumed from is sent with every stage');
  assert.equal(body.p_next_page_token, 'tok-2');
  assert.deepEqual(Object.keys(body.p_rows[0]).sort(), ['client_id', 'direction', 'last_message_at', 'subject']);

  const unknown = async () => json('something-else');
  assert.equal(await stageGmailScanChunk(ENV, MAILBOX, GEN, null, null, [], true, unknown), 'refused');
  const failing = async () => json({ error: 'x' }, 500);
  await assert.rejects(stageGmailScanChunk(ENV, MAILBOX, GEN, null, null, [], true, failing), 'a backend outage is a failed run, not a commit');
});

test('an exhausted window is reported by resume, and a replayed stage is refused rather than applied', async () => {
  const exhausted = await resumeGmailScan(ENV, MAILBOX, async () => json([{ binding_generation: GEN, page_token: null, exhausted: true, scan_state: 'exhausted' }]));
  assert.deepEqual(exhausted, { generation: GEN, pageToken: null, exhausted: true, scanState: 'exhausted' });
  const normal = await resumeGmailScan(ENV, MAILBOX, async () => json([{ binding_generation: GEN, page_token: 'tok-3' }]));
  assert.equal(normal.exhausted, false);
  const replay = async () => json('refused');
  assert.equal(await stageGmailScanChunk(ENV, MAILBOX, GEN, null, 'tok-2', [], false, replay), 'refused');
});

test('page tokens Gmail may issue (symbols, base64-like) are kept; spaces, quotes and control characters are not', async () => {
  const accepted = ['abc+/=_-123', '0123456789', 'Zz~.9'];
  for (const token of accepted) {
    const resume = await resumeGmailScan(ENV, MAILBOX, async () => json([{ binding_generation: GEN, page_token: token }]));
    assert.equal(resume.pageToken, token, token);
  }
  for (const token of ['has space', "quo'te", 'new\nline', 'x'.repeat(513)]) {
    const resume = await resumeGmailScan(ENV, MAILBOX, async () => json([{ binding_generation: GEN, page_token: token }]));
    assert.equal(resume.pageToken, null, JSON.stringify(token));
  }
});

test('241 messages are read across 13 runs, each run one 20-message page, with no id read twice', async () => {
  const ids = Array.from({ length: 241 }, (_, i) => `1a2b${String(i + 1).padStart(12, '0')}`);
  const pages = {};
  for (let k = 0; k * 20 < ids.length; k += 1) {
    const slice = ids.slice(k * 20, k * 20 + 20);
    pages[k === 0 ? 'first' : `pg-${k}`] = listOf(slice, (k + 1) * 20 < ids.length ? `pg-${k + 1}` : null);
  }
  const { fetchImpl, calls } = fakeGmail({ pages });
  let token = null;
  let runs = 0;
  for (;;) {
    const scan = { ok: false, nextPageToken: null };
    await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, fetchImpl, 20, null, scan, token);
    assert.equal(scan.ok, true, `run ${runs + 1} page is whole`);
    runs += 1;
    token = scan.nextPageToken;
    if (!token) break;
    assert.ok(runs < 20, 'the scan must end');
  }
  assert.equal(runs, 13);
  const reads = calls.filter((u) => /\/messages\/[^?]+\?/.test(u)).map((u) => new URL(u).pathname.split('/').pop());
  assert.equal(reads.length, 241);
  assert.equal(new Set(reads).size, 241, 'every message is read exactly once');
});

test('a run whose message read fails retries the same page token and advances only after a whole page', async () => {
  const ids = ['1a2b0000000000a1', '1a2b0000000000a2'];
  let failOnce = true;
  const { fetchImpl } = fakeGmail({ pages: { first: listOf(ids, 'pg-1') } });
  const flaky = async (url, init) => {
    if (failOnce && String(url).includes('1a2b0000000000a2')) { failOnce = false; return json({ error: 'upstream' }, 500); }
    return fetchImpl(url, init);
  };
  const first = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, flaky, 20, null, first, null);
  assert.equal(first.ok, false, 'a failed read is not a whole page');
  const retry = { ok: false, nextPageToken: null };
  await __testing.listRecentMetadata('synthetic-access', MAILBOX.external_account_label, flaky, 20, null, retry, null);
  assert.equal(retry.ok, true);
  assert.equal(retry.nextPageToken, 'pg-1');
});

test('resume reports the three states, and only a continue state carries a token', async () => {
  const state = (row) => resumeGmailScan(ENV, MAILBOX, async () => json([{ binding_generation: GEN, ...row }]));
  assert.equal((await state({ page_token: 'pg-5', exhausted: false, scan_state: 'continue' })).scanState, 'continue');
  assert.equal((await state({ page_token: null, exhausted: false, scan_state: 'fresh' })).scanState, 'fresh');
  const exhausted = await state({ page_token: null, exhausted: true, scan_state: 'exhausted' });
  assert.equal(exhausted.scanState, 'exhausted');
  assert.equal(exhausted.pageToken, null);
});
