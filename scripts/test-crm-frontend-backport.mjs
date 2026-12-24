import assert from 'node:assert/strict';
import { addedDataAccess, disallowedPaths, missingChecks, REQUIRED_CHECKS, servedCommit } from './check-crm-frontend-backport.mjs';

assert.deepEqual(disallowedPaths([
  'admin/src/pages/DashboardPage.tsx', 'admin/src/styles.css', 'admin/src/lib/today-groups.ts',
  'admin/src/lib/session-pricing.ts', 'admin/public/fonts/a.woff2', 'admin/ux-preview/main.tsx', 'specs/x/plan.md',
]), []);
for (const path of [
  'supabase/migrations/1.sql', 'admin/package.json', 'admin/package-lock.json', 'admin/public/_headers',
  'admin/src/lib/api.ts', 'admin/src/lib/payment-api.ts', 'admin/src/lib/session.tsx', 'admin/src/lib/permissions.ts',
  'admin/src/lib/surface.tsx', 'admin/src/main.tsx', 'scripts/crm-host-split.mjs', '.github/workflows/x.yml',
  'wrangler.toml', 'workers/index.js',
]) assert.deepEqual(disallowedPaths([path]), [path], path);

const diff = (file, line) => `+++ b/${file}\n${line}`;
assert.equal(addedDataAccess(diff('admin/src/pages/A.tsx', "+  await client.rpc('x')")).length, 1);
assert.equal(addedDataAccess(diff('admin/src/pages/A.tsx', '+  const on = import.meta.env.VITE_X')).length, 1);
assert.deepEqual(addedDataAccess(diff('admin/src/pages/A.tsx', '-  await fetch(url)')), []);
assert.deepEqual(addedDataAccess(diff('admin/src/test/a.test.tsx', '+  vi.spyOn(supabase, "x")')), []);
assert.deepEqual(addedDataAccess(diff('admin/src/pages/A.tsx', '+  Array.from(rows)')), []);

const sha = 'a'.repeat(40);
const run = (name, extra = {}) => ({ name, head_sha: sha, status: 'completed', conclusion: 'success', ...extra });
assert.deepEqual(missingChecks(REQUIRED_CHECKS.map((name) => run(name)), sha), []);
assert.deepEqual(missingChecks([], sha), REQUIRED_CHECKS);
assert.equal(missingChecks(REQUIRED_CHECKS.map((name) => run(name, { conclusion: 'skipped' })), sha).length, REQUIRED_CHECKS.length);
assert.equal(missingChecks(REQUIRED_CHECKS.map((name) => run(name, { head_sha: 'b'.repeat(40) })), sha).length, REQUIRED_CHECKS.length);

assert.equal(servedCommit({ canonical_deployment: { deployment_trigger: { metadata: { commit_hash: sha } } } }), sha);
assert.throws(() => servedCommit({}));
console.log('CRM frontend backport gate: ok');
