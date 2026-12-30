// Today in a real browser: the built app and the real supabase-js client over a
// synthetic backend. Counts requests and checks tab switching, partial errors
// and isolation between accounts and artists.
//
// Usage: node ux-preview/today-switching.mjs [switching|isolation|all] [admin dir of the build to test]
// Point it at another checkout to compare. Really hiding a browser tab needs a
// display (xvfb-run) and a Playwright that knows `noDefaults` (PLAYWRIGHT=<path>);
// without them the script says so and sends the same events itself. The delays below are fixed numbers in
// the range of the production logs, so timings show waiting, not production speed.
import { build, createServer, preview } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const part = process.argv[2] ?? 'all';
const target = resolve(process.argv[3] ?? here);
const loaded = await import(process.env.PLAYWRIGHT ?? 'playwright-core');
const chromium = loaded.chromium ?? loaded.default.chromium;
const BACKEND = 'https://synthetic.supabase.co';
const DELAY = {
  get_today_pulse: 3000, list_communication_conversations: 1900, communication_conversations: 1900,
  integration_outbox: 900, gmail_client_metadata_snapshots: 370,
};
const DEFAULT_DELAY = 120;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const work = mkdtempSync(join(tmpdir(), 'today-switching-'));
Object.assign(process.env, {
  VITE_SUPABASE_URL: BACKEND, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic', VITE_CRM_SURFACE: 'internal',
});
const modules = await createServer({ configFile: false, root: here, plugins: [react()], logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false } });
const fixtures = await modules.ssrLoadModule('/src/test/fixtures.tsx');
await build({ configFile: false, root: target, plugins: [react()], logLevel: 'error', build: { outDir: join(work, 'dist'), emptyOutDir: true } });
const site = await preview({ configFile: false, root: target, logLevel: 'error', build: { outDir: join(work, 'dist') }, preview: { port: 0, host: '127.0.0.1' } });
const url = site.resolvedUrls.local[0];

// --- Synthetic backend -----------------------------------------------------
const { PROFILES, SESSION, CLIENT, VLADIMIR_ARTIST_ID: V, KRISTINA_ARTIST_ID: K, createFakeClient } = fixtures;
const uuid = (n) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();
function backendFor(role, name) {
  const profile = PROFILES[role];
  const visit = (n) => ({
    key: `visit-${n}`, kind: 'visit_outcome', section: 'visit_outcomes', reason: 'visit_outcome_auto_completed', artist_id: V,
    client_id: CLIENT.id, subject: `${name} visit ${n}`, href: `/appointments/${uuid(n)}`, at: inHours(-20), detail: 'tattoo_session', acknowledgement: null, urgent: false,
  });
  const row = (artist, n) => ({
    key: `row-${artist}-${n}`, kind: 'conflict', section: 'conflicts', reason: 'x', artist_id: artist, client_id: uuid(artist === V ? 100 + n : 200 + n),
    subject: `${name} ${artist === V ? 'Vladimir' : 'Kristina'} ${n}`, href: `/clients/${uuid(artist === V ? 100 + n : 200 + n)}`, at: null,
    detail: 'deposit_paid_without_booking', sla_state: null, ai_suggestion: null, acknowledgement: null, urgent: false,
  });
  const many = Array.from({ length: 24 }, (_, n) => row(V, n + 1));
  const items = role === 'owner' ? [row(K, 1), ...many, visit(1), visit(2), visit(3)] : many.slice(0, 3);
  const client = createFakeClient({
    role,
    tableRows: {
      clients: [{ ...CLIENT, full_name: `${name} Client` }],
      sessions: [{ ...SESSION, status: 'confirmed', start_at: inHours(26), end_at: inHours(30) }],
    },
    rpcHandlers: {
      get_today_pulse: (args) => ({ error: null, data: {
        enabled: true, generated_at: new Date().toISOString(), artists: [],
        items: items.filter((item) => !args?.p_artist_id || item.artist_id === args.p_artist_id),
      } }),
      get_visit_outcome_context: (args) => ({ error: null, data: {
        session: { id: args.p_session_id, artist_id: V, client_id: CLIENT.id, client_name: `${name} visit`, appointment_type: 'tattoo_session',
          status: 'completed', start_at: inHours(-26), end_at: inHours(-20), scheduled_minutes: 360, project_id: null, enquiry_id: null,
          enquiry_status: null, currency: 'GBP', payment_status: 'deposit_paid' },
        outcome: null, version: 0, bookings: null, aftercare_sent: true, needs_review: true, server_time: new Date().toISOString(),
        finance: { currency: 'GBP', price: null, stored_price: null, deposit_paid: 250, invoiced_paid: 0, due: null, warnings: [],
          session_invoice_count: 0, payable_invoice_id: null, hourly_rate: 140, project_currency: 'GBP' },
        can: { record: true, finance: true, follow_up: true, view_finance: true },
      } }),
    },
  });
  return { profile, client };
}
const people = { [PROFILES.owner.email]: backendFor('owner', 'Alpha'), [PROFILES.booking_manager.email]: backendFor('booking_manager', 'Bravo') };
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
let issued = 0;
function sessionFor(email) {
  const { profile } = people[email];
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: profile.id, email, exp, aal: 'aal1', role: 'authenticated', n: issued += 1 })}.c3ludGhldGlj`,
    refresh_token: `synthetic-${issued}`, token_type: 'bearer', expires_in: 3600, expires_at: exp,
    user: { id: profile.id, email, aud: 'authenticated', role: 'authenticated', email_confirmed_at: '2026-01-01T00:00:00Z', factors: [], app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
  };
}
const whose = (request) => {
  try { return people[JSON.parse(Buffer.from(request.headers().authorization.split('.')[1], 'base64url')).email]; } catch { return null; }
};

let calls = [];
let running = 0;
let finished = 0;
const failing = new Set();
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
async function answer(route) {
  const request = route.request();
  const send = (status, body) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: body === undefined ? '' : JSON.stringify(body) }).catch(() => {});
  if (request.method() === 'OPTIONS') return send(204);
  const { pathname, searchParams } = new URL(request.url());
  if (pathname === '/auth/v1/token') {
    const { email } = request.postDataJSON();
    return people[email] ? send(200, sessionFor(email)) : send(400, { error: 'invalid_grant' });
  }
  if (pathname.startsWith('/auth/v1/user')) return send(200, sessionFor(whose(request)?.profile.email ?? PROFILES.owner.email).user);
  if (pathname.startsWith('/auth/')) return send(204);
  const name = pathname.replace('/rest/v1/', '').replace('rpc/', '');
  calls.push({ name, at: Date.now() });
  running += 1;
  await sleep(DELAY[name] ?? DEFAULT_DELAY);
  running -= 1;
  finished = Date.now();
  if (failing.has(name)) return send(500, { code: '57014', message: 'canceling statement due to statement timeout' });
  const person = whose(request);
  if (!person) return send(401, { code: 'PGRST301', message: 'no session' });
  let result;
  if (pathname.includes('/rpc/')) result = await person.client.rpc(name, request.postDataJSON() ?? {});
  else {
    let query = person.client.from(name).select('*');
    for (const [column, value] of searchParams) {
      if (value.startsWith('eq.')) query = query.eq(column, value.slice(3) === 'true' ? true : value.slice(3));
      if (value.startsWith('in.(')) query = query.in(column, value.slice(4, -1).split(',').map((v) => v.replace(/"/g, '')));
    }
    result = await query;
    if (request.headers().accept?.includes('pgrst.object') && Array.isArray(result.data)) result = { ...result, data: result.data[0] ?? null };
  }
  return result.error ? send(400, result.error) : send(200, result.data);
}

// --- Browser ---------------------------------------------------------------
// Two pages of one window are real browser tabs, so hiding one is the browser's
// own visibility change and not a dispatched event.
const executablePath = existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : chromium.executablePath();
const chrome = spawn(executablePath, [
  '--remote-debugging-port=0', `--user-data-dir=${join(work, 'profile')}`, '--no-sandbox', '--no-first-run', '--no-default-browser-check',
  '--window-size=1280,900', '--lang=en-GB', ...(process.env.DISPLAY ? [] : ['--headless']), 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
const endpoint = await new Promise((done, fail) => {
  let log = '';
  chrome.stderr.on('data', (chunk) => { log += chunk; const match = /DevTools listening on (\S+)/.exec(log); if (match) done(match[1]); });
  chrome.on('exit', () => fail(new Error(`Chromium did not start: ${log.slice(-500)}`)));
});
const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
const context = browser.contexts()[0];
await context.addInitScript(() => localStorage.setItem('vishar-crm-language', 'en'));
await context.route(`${BACKEND}/**`, answer);
const page = context.pages()[0] ?? await context.newPage();
const other = await context.newPage();
const crashes = [];
page.on('pageerror', (error) => crashes.push(String(error)));
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${detail}`}`); };
const count = (name) => calls.filter((call) => call.name === name).length;
const shown = (text) => page.locator('#main').getByText(text, { exact: true }).first();
const menu = (name) => page.getByRole('link', { name, exact: true }).first().click();
const top = () => page.evaluate(() => Math.round(window.scrollY));
/** Nothing on its way and nothing new for a while. */
async function quiet() {
  while (running > 0 || Date.now() - Math.max(finished, calls.at(-1)?.at ?? 0) < 700) await sleep(100);
}
/** Lets the page believe time has passed, instead of waiting for it. */
const later = (seconds) => page.evaluate((ms) => { const real = Date.now.bind(Date); Date.now = () => real() + ms; }, seconds * 1000);
let reallyHidden = true;
async function leaveAndReturn() {
  await other.bringToFront();
  await sleep(500);
  reallyHidden = await page.evaluate(() => document.visibilityState) === 'hidden';
  if (!reallyHidden) {
    await page.evaluate(() => {
      for (const state of ['hidden', 'visible']) {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      }
      window.dispatchEvent(new Event('focus'));
    });
  }
  await page.bringToFront();
}
/** Records for how long the row is missing from the page while `act` runs. */
async function gone(text, act, ms = 300) {
  await page.evaluate((wanted) => {
    window.missing = 0; let last = performance.now(); let first = true;
    const look = () => { const now = performance.now(); if (!first && !document.querySelector('#main')?.textContent.includes(wanted)) window.missing += now - last; first = false; last = now; window.watch = setTimeout(look, 16); };
    look();
  }, text);
  await act();
  await sleep(ms);
  await quiet();
  return page.evaluate(() => { clearTimeout(window.watch); return Math.round(window.missing); });
}
async function signIn(email) {
  await page.locator('input[type=email]').fill(email);
  await page.locator('#password').fill('synthetic-password');
  await page.locator('#password').press('Enter');
}
async function signOut() {
  await page.locator('[aria-controls="profile-panel"]').first().click();
  await page.locator('.profile-signout').click();
  await page.locator('#password').waitFor();
}
const ROW = 'Alpha Vladimir 1';
const summary = () => `${calls.length} requests, ${count('get_today_pulse')} pulse, ${count('get_visit_outcome_context')} visit contexts`;

try {
  await page.goto(url);
  await page.bringToFront();
  await signIn(PROFILES.owner.email);
  await shown(ROW).waitFor({ timeout: 20000 });
  await quiet();

  if (part !== 'isolation') {
  console.log('\n1. Cold open (page reload)');
  calls = [];
  const cold = Date.now();
  await page.reload();
  const firstUseful = page.waitForFunction(() => /1 (session|appointment)|Alpha Client/.test(document.querySelector('#main')?.textContent ?? '')).then(() => Date.now() - cold);
  await shown(ROW).waitFor({ timeout: 20000 });
  const list = Date.now() - cold;
  await quiet();
  console.log(`     schedule after ${await firstUseful} ms, list after ${list} ms, ${summary()}`);
  const order = calls.map((call) => `${call.name}@${call.at - cold}`);
  console.log(`     ${order.join(' ')}`);
  check('one pulse', count('get_today_pulse') === 1, count('get_today_pulse'));
  check('fallback sources are not read beside an enabled pulse', count('integration_outbox') + count('follow_ups') + count('gmail_client_metadata_snapshots') === 0);

  console.log('\n2. Clients and back within 30 s');
  await page.evaluate(() => window.scrollTo(0, 600));
  await sleep(300);
  const before = await top();
  await menu('Clients');
  await page.waitForFunction((text) => !document.querySelector('#main')?.textContent.includes(text), ROW);
  await quiet();
  calls = [];
  const back = Date.now();
  await menu('Today');
  await shown(ROW).waitFor({ timeout: 20000 });
  console.log(`     list after ${Date.now() - back} ms`);
  await quiet();
  console.log(`     ${summary()}`);
  check('nothing is read again', calls.length === 0, calls.map((call) => call.name).join(' '));
  check('scroll position is kept', before > 0 && Math.abs(await top() - before) < 5, `${before} -> ${await top()}`);

  console.log('\n3. Another browser tab and back, data out of date (over 30 s)');
  await later(31);
  calls = [];
  const missing = await gone(ROW, leaveAndReturn);
  console.log(reallyHidden ? '     the browser hid the tab itself' : '     NOTE: tab not hidden by this browser, events sent instead');
  await quiet();
  console.log(`     ${summary()}`);
  check('the list never leaves the screen', missing === 0, `${missing} ms without it`);
  check('one background pulse', count('get_today_pulse') === 1, count('get_today_pulse'));

  console.log('\n4. Browser tab again at once');
  calls = [];
  const missingAgain = await gone(ROW, leaveAndReturn);
  await quiet();
  console.log(`     ${summary()}`);
  check('the list never leaves the screen', missingAgain === 0, `${missingAgain} ms without it`);
  check('no request', calls.length === 0, calls.map((call) => call.name).join(' '));

  console.log('\n5. Pulse times out on a background refresh');
  // Two returns within a second count as one.
  await sleep(1100);
  await later(31);
  failing.add('get_today_pulse');
  calls = [];
  const missingFailed = await gone(ROW, leaveAndReturn);
  await quiet();
  check('the previous list stays', missingFailed === 0 && await shown(ROW).isVisible(), `${missingFailed} ms without it`);
  console.log(`     ${summary()}`);
  check('the screen says it could not refresh', await page.getByText(/Could not refresh Today/).count() > 0);
  failing.clear();

  }
  if (part !== 'switching') {
  console.log('\n6. Cold open with enquiries, conversations and integrations failing');
  for (const name of ['enquiries', 'communication_conversations', 'list_communication_conversations', 'list_integration_status']) failing.add(name);
  await page.reload();
  await shown(ROW).waitFor({ timeout: 20000 });
  await quiet();
  check('list and schedule are shown', await shown(ROW).isVisible() && await page.locator('#main').getByText('Alpha Client').count() > 0);
  failing.clear();

  console.log('\n7. Artist scope');
  await page.reload();
  await shown('Alpha Kristina 1').waitFor({ timeout: 20000 });
  await quiet();
  calls = [];
  const picker = page.getByRole('combobox', { name: /artist/i }).first();
  await picker.selectOption(V);
  const instantly = await page.locator('#main').textContent();
  check('the other artist disappears at once', !instantly.includes('Alpha Kristina'));
  await shown(ROW).waitFor({ timeout: 20000 });
  await quiet();
  check('and does not come back', !(await page.locator('#main').textContent()).includes('Alpha Kristina'));

  console.log('\n8. Sign out during a request, then another account in the same tab');
  await picker.selectOption('').catch(() => {});
  await sleep(300);
  await signOut();
  check('nothing of the first account is left', !(await page.locator('body').textContent()).includes('Alpha'));
  await page.evaluate(() => {
    window.leaks = 0;
    new MutationObserver(() => { if (document.body.textContent.includes('Alpha')) window.leaks += 1; }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await signIn(PROFILES.booking_manager.email);
  await shown('Bravo Vladimir 1').waitFor({ timeout: 20000 });
  await quiet();
  check('the second account never sees the first', await page.evaluate(() => window.leaks) === 0);
  }
  check('no page errors', crashes.length === 0, crashes.join(' | '));
} finally {
  await browser.close().catch(() => {});
  chrome.removeAllListeners('exit');
  chrome.kill();
  await new Promise((done) => (chrome.exitCode === null && chrome.signalCode === null ? chrome.on('exit', done) : done()));
  await site.close();
  await modules.close();
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : '\nall passed');
if (failures) process.exitCode = 1;
