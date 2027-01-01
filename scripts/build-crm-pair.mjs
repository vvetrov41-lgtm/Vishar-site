#!/usr/bin/env node
// Builds the public and the operator CRM from one checkout and checks both.
//
//   admin/dist           public    crm.vishartattoo.com
//   admin/dist-internal  operator  app.vishartattoo.com
//
// This is the only place that says how the two builds differ. Everything else
// (origins, Supabase project, history flags) comes from the caller's
// environment and is therefore the same for both.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const admin = join(root, 'admin');
const geoRead = process.env.GEO_READ_ADMISSION || 'false';
assert.ok(geoRead === 'true' || geoRead === 'false', 'GEO_READ_ADMISSION must be true or false');
const observationRead = process.env.VITE_MARKETING_CREATIVE_OBSERVATION_READ_ENABLED || 'false';

const SURFACES = [
  {
    name: 'public',
    out: 'dist',
    geo: 'false',
    nextActions: 'false',
  },
  {
    name: 'internal',
    out: 'dist-internal',
    geo: geoRead,
    nextActions: 'true',
  },
];

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', cwd: root, ...options });

const bundleText = (dir) => readdirSync(join(dir, 'assets'))
  .filter((name) => name.endsWith('.js'))
  .map((name) => readFileSync(join(dir, 'assets', name), 'utf8'))
  .join('\n');

for (const surface of SURFACES) {
  console.log(`\n== Building the ${surface.name} CRM into admin/${surface.out}`);
  run('npm', ['run', 'build', '--', '--outDir', surface.out], {
    cwd: admin,
    env: {
      ...process.env,
      VITE_CRM_SURFACE: surface.name,
      VITE_MARKETING_GEO_ENABLED: surface.geo,
      VITE_MARKETING_GEO_IMPORT_ENABLED: 'false',
      VITE_CRM_NEXT_ACTION_QUEUE_ENABLED: surface.nextActions,
    },
  });

  const dir = `admin/${surface.out}`;
  run('node', ['scripts/check-private-crm-artifact.mjs', dir]);
  run('node', ['scripts/check-creative-observation-artifact.mjs', dir, observationRead]);
  run('node', ['scripts/check-marketing-geo-artifact.mjs', dir, surface.geo]);
  run('node', ['scripts/check-next-action-artifact.mjs', dir, surface.nextActions]);

  const text = bundleText(join(admin, surface.out));
  // Vite inlines the value, so the marker is the build's own statement of
  // which surface it is. The public one must never say "internal".
  assert.ok(text.includes(`VITE_CRM_SURFACE:"${surface.name}"`), `${surface.name} build does not carry its surface`);
  assert.equal(
    text.includes('VITE_CRM_SURFACE:"internal"'),
    surface.name === 'internal',
    `${surface.name} build carries the wrong surface`,
  );
  assert.ok(readFileSync(join(admin, surface.out, 'index.html'), 'utf8').includes('noindex'), 'noindex is missing');
  assert.ok(!text.includes('tattooai.vvetrov41.workers.dev'), 'internal intake host leaked into the bundle');
  for (const name of [
    'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_CALENDAR_CONNECTOR_ORIGIN',
    'VITE_MONZO_CONNECTOR_ORIGIN', 'VITE_INSTAGRAM_CONNECTOR_ORIGIN', 'VITE_BOOKING_FORMS_ORIGIN',
  ]) {
    const value = process.env[name];
    if (value) assert.ok(text.includes(value), `${surface.name} build is missing ${name}`);
  }
}

console.log('\nPaired CRM build verified: one source, public and operator surfaces separated.');
