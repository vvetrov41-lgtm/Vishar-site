#!/usr/bin/env node
//
// Instagram production configuration boundary.
//
// The tracked Worker config is the intended state of a public Meta callback
// and an OAuth connector. This suite is what stops a release quietly widening
// that surface: a stray cron, a committed secret, a workers.dev hostname or a
// duplicated rate-limit namespace would all be caught here rather than in
// production.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import instagramEntry, { __testing as corsTesting } from '../workers/instagram-production-entry.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const configPath = join(root, 'wrangler.instagram.production.toml');
const config = readFileSync(configPath, 'utf8');
const generator = readFileSync(join(root, 'scripts/generate-instagram-production-deploy-config.mjs'), 'utf8');

let passes = 0;
let failures = 0;

function test(name, run) {
  try {
    run();
    passes += 1;
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

async function asyncTest(name, run) {
  try {
    await run();
    passes += 1;
  } catch (error) {
    failures += 1;
    console.error(`FAIL: ${name}`);
    console.error(error);
  }
}

test('the Worker name and entry point are the reviewed ones', () => {
  assert.match(config, /^name = "vishar-instagram-production"$/m);
  assert.match(config, /^main = "workers\/instagram-production-entry\.js"$/m);
});

test('the release generator pins the same reviewed entry point', () => {
  assert.ok(generator.includes('main = "workers/instagram-production-entry.js"'));
  assert.ok(!generator.includes('main = "workers/instagram-production.js"'));
});

test('no preview or workers.dev hostname is exposed', () => {
  assert.match(config, /^workers_dev = false$/m);
  assert.match(config, /^preview_urls = false$/m);
});

test('exactly one Custom Domain is declared, on the reviewed hostname', () => {
  const routes = config.match(/^routes = \[[\s\S]*?\]$/m);
  assert.ok(routes, 'routes block is present');
  const entries = routes[0].match(/\{[^}]*\}/g) ?? [];
  assert.equal(entries.length, 1);
  assert.match(entries[0], /pattern = "instagram\.vishartattoo\.com"/);
  assert.match(entries[0], /custom_domain = true/);
  // Once the Custom Domain exists, the Cloudflare API reports these management
  // fields; `wrangler deploy --strict` refuses any deploy whose local route
  // omits them (rc860 did exactly that).
  assert.match(entries[0], /zone_name = "vishartattoo\.com"/);
  assert.match(entries[0], /enabled = true/);
  assert.match(entries[0], /previews_enabled = false/);
});

test('no cron trigger is declared in the tracked config', () => {
  // Adding a schedule is a release decision, made once Meta App Review and the
  // artist connections are actually in place. It must never arrive by accident
  // with a code change.
  assert.ok(!/\[triggers\]/.test(config));
  assert.ok(!/crons\s*=/.test(config));
});

test('the release generator never adds a cron trigger, even with every capability on', () => {
  // rc938 failed with Cloudflare error 10072: the account's five cron triggers
  // are all in use. Scheduled work rides the shared production cron through
  // /internal/instagram/maintain instead.
  const dir = mkdtempSync(join(tmpdir(), 'ig-deploy-config-'));
  try {
    const out = join(dir, 'deploy.toml');
    execFileSync(process.execPath, [join(root, 'scripts/generate-instagram-production-deploy-config.mjs'), out], {
      env: {
        PATH: process.env.PATH,
        INSTAGRAM_OAUTH_STATE_ID: 'a'.repeat(32),
        INSTAGRAM_OAUTH_TOKENS_ID: 'b'.repeat(32),
        INSTAGRAM_APP_ID: '1234567890',
        SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_0123456789abcdefXYZ',
        ENABLE_INSTAGRAM_OAUTH: 'true',
        ENABLE_INSTAGRAM_DRAIN: 'true',
        ENABLE_INSTAGRAM_ENRICHMENT: 'true',
      },
      stdio: 'pipe',
    });
    const generated = readFileSync(out, 'utf8');
    assert.match(generated, /^INSTAGRAM_DRAIN_ENABLED = "true"$/m);
    assert.match(generated, /^INSTAGRAM_ENRICHMENT_ENABLED = "true"$/m);
    assert.ok(!/^\s*\[triggers\]/m.test(generated), 'no [triggers] table');
    assert.ok(!/^\s*crons\s*=/m.test(generated), 'no crons');
    // Console-only Workers Logs survive generation; invocation logs stay off.
    assert.match(generated, /\[observability\]\nenabled = true\nhead_sampling_rate = 1\n\n\[observability\.logs\]\nenabled = true\ninvocation_logs = false\n/);
    assert.ok(!/invocation_logs = true/.test(generated));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every capability ships off', () => {
  for (const flag of [
    'INSTAGRAM_OAUTH_ENABLED',
    'INSTAGRAM_DRAIN_ENABLED',
    'INSTAGRAM_ENRICHMENT_ENABLED',
    'INSTAGRAM_INSIGHTS_ENABLED',
    'INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED',
    'INSTAGRAM_REELS_LAB_ENABLED',
    'INSTAGRAM_REELS_PUBLISHING_ENABLED',
  ]) {
    assert.match(config, new RegExp(`^${flag} = "false"$`, 'm'), flag);
  }
});

test('the Supabase project is the production one', () => {
  assert.match(config, /^SUPABASE_URL = "https:\/\/vfjexhfdbrjmuxfdvbdx\.supabase\.co"$/m);
  assert.match(config, /^VISHAR_ENVIRONMENT = "production"$/m);
});

test('no secret or KV binding is committed', () => {
  for (const forbidden of [
    'INSTAGRAM_APP_SECRET =',
    'INSTAGRAM_TOKEN_ENCRYPTION_KEY =',
    'INSTAGRAM_WEBHOOK_VERIFY_TOKEN =',
    'SUPABASE_SECRET_KEY =',
    'SUPABASE_PUBLISHABLE_KEY =',
    '[[kv_namespaces]]',
  ]) {
    assert.ok(!config.includes(forbidden), forbidden);
  }
  // Nothing that looks like a Supabase or Meta credential value.
  assert.ok(!/sb_secret_[A-Za-z0-9]/.test(config));
  assert.ok(!/sb_publishable_[A-Za-z0-9]/.test(config));
  assert.ok(!/EAA[A-Za-z0-9]{20,}/.test(config));
});

test('no Service Binding to another Worker is declared', () => {
  // The dependency runs the other way: the shared scheduler binds to this
  // Worker (INSTAGRAM_SERVICE) and calls /internal/instagram/maintain. This
  // Worker needs no binding to any other Worker.
  assert.ok(!/\[\[services\]\]/.test(config));
});

test('the rate-limit namespace does not collide with another Worker', () => {
  const own = config.match(/namespace_id = "(\d+)"/);
  assert.ok(own, 'a rate limit namespace is declared');

  const collisions = readdirSync(root)
    .filter((name) => /^wrangler\..*\.toml$/.test(name) && name !== 'wrangler.instagram.production.toml')
    .filter((name) => readFileSync(join(root, name), 'utf8').includes(`namespace_id = "${own[1]}"`));
  assert.deepEqual(collisions, []);
});

test('the Worker source declares the same public host and redirect URI', () => {
  const source = readFileSync(join(root, 'workers/instagram-production.js'), 'utf8');
  assert.ok(source.includes("const INSTAGRAM_PUBLIC_HOST = 'instagram.vishartattoo.com'"));
  assert.ok(source.includes("const REDIRECT_URI = 'https://instagram.vishartattoo.com/oauth/instagram/callback'"));
});

test('the browser entry is pinned to the private CRM origin', () => {
  const source = readFileSync(join(root, 'workers/instagram-production-entry.js'), 'utf8');
  assert.ok(source.includes("const CRM_ORIGIN = 'https://crm.vishartattoo.com'"));
  assert.ok(!source.includes("access-control-allow-origin': '*'"));
});

test('the Worker source contains no credential-shaped literal', () => {
  for (const file of [
    'workers/instagram-production-entry.js',
    'workers/instagram-production.js',
    'workers/lib/instagram.js',
    'workers/lib/instagram-webhook.js',
    'workers/lib/instagram-supabase.js',
    'workers/lib/communications-drain.js',
  ]) {
    const source = readFileSync(join(root, file), 'utf8');
    assert.ok(!/sb_secret_[A-Za-z0-9]{8,}/.test(source), file);
    assert.ok(!/EAA[A-Za-z0-9]{20,}/.test(source), file);
    assert.ok(!/IGQ[A-Za-z0-9]{20,}/.test(source), file);
  }
});

test('the Instagram Graph version is pinned rather than tracking the newest', () => {
  const source = readFileSync(join(root, 'workers/lib/instagram.js'), 'utf8');
  assert.match(source, /export const INSTAGRAM_GRAPH_VERSION = 'v\d+\.\d+';/);
});

await asyncTest('the private CRM can preflight the status route with an Authorization header', async () => {
  const response = await instagramEntry.fetch(new Request(
    'https://instagram.vishartattoo.com/v1/connections/status?artist_id=a1111111-1111-4111-8111-111111111111',
    {
      method: 'OPTIONS',
      headers: {
        origin: corsTesting.CRM_ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    },
  ), {}, {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), corsTesting.CRM_ORIGIN);
  assert.equal(response.headers.get('access-control-allow-methods'), 'GET, OPTIONS');
  assert.match(response.headers.get('access-control-allow-headers') ?? '', /authorization/);
});

await asyncTest('the private CRM can preflight POST onboarding without widening request headers', async () => {
  const response = await instagramEntry.fetch(new Request(
    'https://instagram.vishartattoo.com/v1/connections/start',
    {
      method: 'OPTIONS',
      headers: {
        origin: corsTesting.CRM_ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    },
  ), {}, {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
});

await asyncTest('an unreviewed browser origin is refused at preflight', async () => {
  const response = await instagramEntry.fetch(new Request(
    'https://instagram.vishartattoo.com/v1/connections/status?artist_id=a1111111-1111-4111-8111-111111111111',
    {
      method: 'OPTIONS',
      headers: {
        origin: 'https://example.com',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization',
      },
    },
  ), {}, {});
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

await asyncTest('operator responses get CRM CORS while Meta routes do not', async () => {
  const operator = await instagramEntry.fetch(new Request(
    'https://instagram.vishartattoo.com/v1/connections/status?artist_id=a1111111-1111-4111-8111-111111111111',
    { headers: { origin: corsTesting.CRM_ORIGIN } },
  ), {}, {});
  assert.equal(operator.status, 404);
  assert.equal(operator.headers.get('access-control-allow-origin'), corsTesting.CRM_ORIGIN);

  const webhook = await instagramEntry.fetch(new Request(
    'https://instagram.vishartattoo.com/webhook?hub.mode=subscribe',
    { headers: { origin: corsTesting.CRM_ORIGIN } },
  ), {}, {});
  assert.equal(webhook.status, 404);
  assert.equal(webhook.headers.get('access-control-allow-origin'), null);
});

await asyncTest('protected internal CRM origin can preflight and reaches existing auth; all other origins remain refused', async () => {
  const origin = 'https://app.vishartattoo.com';
  const env = {
    VISHAR_ENVIRONMENT: 'production',
    SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
    SUPABASE_SECRET_KEY: ['sb', 'secret', 'synthetic_value_for_tests'].join('_'),
    SUPABASE_PUBLISHABLE_KEY: ['sb', 'publishable', 'synthetic_value_for_tests'].join('_'),
    INSTAGRAM_APP_ID: '123456789012345', INSTAGRAM_APP_SECRET: 'synthetic-instagram-app-secret',
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: 'A'.repeat(43), INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'synthetic-instagram-verify-token',
    INSTAGRAM_OAUTH_ENABLED: 'true', INSTAGRAM_INSIGHTS_ENABLED: 'true',
    INSTAGRAM_OAUTH_STATE: {}, INSTAGRAM_OAUTH_TOKENS: {},
  };
  for (const [route, method] of [['status','GET'],['start','POST'],['disconnect','POST']]) {
    const url = 'https://instagram.vishartattoo.com/v1/connections/' + route;
    const preflight = await instagramEntry.fetch(new Request(url, { method: 'OPTIONS', headers: {
      origin, 'access-control-request-method':method, 'access-control-request-headers':'authorization, content-type',
    }}),env,{});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    const unauth = await instagramEntry.fetch(new Request(url,{ method, headers:{origin} }),env,{});
    assert.equal(unauth.status,401);
    assert.deepEqual(await unauth.json(),{error:'session_required'});
    assert.equal(unauth.headers.get('access-control-allow-origin'),origin);
  }
  for(const bad of ['https://app.vishartattoo.com.evil.example','http://app.vishartattoo.com','null']){
    const denied=await instagramEntry.fetch(new Request('https://instagram.vishartattoo.com/v1/connections/start',{
      method:'OPTIONS',headers:{origin:bad,'access-control-request-method':'POST','access-control-request-headers':'authorization'},
    }),env,{});
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get('access-control-allow-origin'),null);
  }
  const badHeader=await instagramEntry.fetch(new Request('https://instagram.vishartattoo.com/v1/connections/start',{
    method:'OPTIONS',headers:{origin,'access-control-request-method':'POST','access-control-request-headers':'authorization, x-custom'},
  }),env,{});
  assert.equal(badHeader.status,403);
});

await asyncTest('one Reel browser request preflights exact CRM origins and retains existing auth', async () => {
  const env = {
    VISHAR_ENVIRONMENT: 'production',
    SUPABASE_URL: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co',
    SUPABASE_SECRET_KEY: ['sb','secret','synthetic_value_for_tests'].join('_'),
    SUPABASE_PUBLISHABLE_KEY: ['sb','publishable','synthetic_value_for_tests'].join('_'),
    INSTAGRAM_APP_ID: '123456789012345', INSTAGRAM_APP_SECRET: 'synthetic-instagram-app-secret',
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: 'A'.repeat(43), INSTAGRAM_WEBHOOK_VERIFY_TOKEN: 'synthetic-instagram-verify-token',
    INSTAGRAM_OAUTH_ENABLED: 'true', INSTAGRAM_INSIGHTS_ENABLED: 'true',
    INSTAGRAM_OAUTH_STATE: {}, INSTAGRAM_OAUTH_TOKENS: {},
  };
  const url = 'https://instagram.vishartattoo.com/v1/insights/reel?artist_id=a1111111-1111-4111-8111-111111111111&media_id=18000000000000000';
  const before = (origin, method='GET', headers='authorization') => instagramEntry.fetch(new Request(url, {
    method:'OPTIONS',headers:{origin,'access-control-request-method':method,'access-control-request-headers':headers},
  }),env,{});
  for(const origin of ['https://crm.vishartattoo.com','https://app.vishartattoo.com']){
    const response=await before(origin);
    assert.equal(response.status,204);
    assert.equal(response.headers.get('access-control-allow-origin'),origin);
    assert.equal(response.headers.get('access-control-allow-methods'),'GET, OPTIONS');
    const unauth=await instagramEntry.fetch(new Request(url,{method:'GET',headers:{origin}}),env,{});
    assert.equal(unauth.status,401);
    assert.equal(unauth.headers.get('access-control-allow-origin'),origin);
    assert.deepEqual(await unauth.json(),{error:'session_required'});
  }
  for(const origin of ['https://app.vishartattoo.com.evil.example','http://crm.vishartattoo.com','null']){
    const denied=await before(origin);
    assert.equal(denied.status,403);
    assert.equal(denied.headers.get('access-control-allow-origin'),null);
  }
  assert.equal((await before('https://crm.vishartattoo.com','POST')).status,403);
  assert.equal((await before('https://app.vishartattoo.com','GET','authorization, x-extra')).status,403);
});

await asyncTest('manual Reel registration/list/delete preflight only exact browser path and methods', async () => {
  const url = 'https://instagram.vishartattoo.com/v1/insights/reels/manual';
  const env = { INSTAGRAM_INSIGHTS_ENABLED: 'true', INSTAGRAM_INSIGHTS_SCHEDULE_ENABLED: 'true' };
  const before = (origin, method, headers = 'authorization, content-type', target = url) =>
    instagramEntry.fetch(new Request(target, { method: 'OPTIONS', headers: {
      origin, 'access-control-request-method': method, 'access-control-request-headers': headers,
    }}), env, {});
  for (const origin of ['https://crm.vishartattoo.com', 'https://app.vishartattoo.com']) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const response = await before(origin, method);
      assert.equal(response.status, 204);
      assert.equal(response.headers.get('access-control-allow-origin'), origin);
      assert.equal(response.headers.get('access-control-allow-methods'), method + ', OPTIONS');
      // OFF reaches the existing real worker response with CORS, not a preflight-only illusion.
      const actual = await instagramEntry.fetch(new Request(url, { method, headers: { origin } }), {}, {});
      assert.equal(actual.headers.get('access-control-allow-origin'), origin);
    }
    assert.equal((await before(origin, 'PUT')).status, 403);
    assert.equal((await before(origin, 'POST', 'authorization, x-extra')).status, 403);
    assert.notEqual((await before(origin, 'POST', 'authorization', url + '/other')).status, 204);
  }
  for (const origin of ['https://app.vishartattoo.com.evil.example', 'http://crm.vishartattoo.com', 'null']) {
    const response = await before(origin, 'POST');
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  }
});

console.log(`instagram production config: ${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
