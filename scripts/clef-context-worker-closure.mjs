#!/usr/bin/env node
// Which production Workers does the Clef context change reach? Dry-run builds
// every production config in both trees with one Wrangler and compares the
// compiled modules. No Cloudflare API, credentials or deployment.
//
// Usage: node scripts/clef-context-worker-closure.mjs <base-root> <head-root> <wrangler-bin>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

const [baseArg, headArg, wranglerArg] = process.argv.slice(2);
if (!baseArg || !headArg || !wranglerArg) throw new Error('usage: <base-root> <head-root> <wrangler-bin>');
const configs = (root) => readdirSync(root)
  .filter((name) => name === 'wrangler.toml' || /^wrangler\..*production\.toml$/.test(name)).sort();
const work = mkdtempSync(join(tmpdir(), 'clef-closure-'));

function build(root, config, side) {
  const out = join(work, side, config);
  execFileSync(resolve(wranglerArg), ['deploy', '--config', config, '--env=', '--dry-run', '--outdir', out], {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, XDG_CONFIG_HOME: join(work, 'xdg'), WRANGLER_LOG_PATH: join(work, 'wrangler.log'), WRANGLER_SEND_METRICS: 'false' },
  });
  const files = readdirSync(out, { recursive: true }).map(String)
    .filter((name) => !/(\.map|README\.md)$/.test(name) && /\.[a-z0-9]+$/i.test(name)).sort();
  // Source path comments carry the checkout directory; strip it before hashing.
  return createHash('sha256').update(files.map((name) =>
    `${name}\n${readFileSync(join(out, name), 'utf8').replaceAll(relative(out, resolve(root)), '<root>')}`).join('\n')).digest('hex');
}

try {
  const names = configs(resolve(headArg));
  if (JSON.stringify(names) !== JSON.stringify(configs(resolve(baseArg)))) throw new Error('Production config set differs');
  const changed = [];
  for (const root of [baseArg, headArg]) {
    if (existsSync(join(root, 'scripts/build-mcp-plugin-tools.mjs'))) {
      execFileSync(process.execPath, ['scripts/build-mcp-plugin-tools.mjs'], { cwd: resolve(root), stdio: 'ignore' });
    }
  }
  for (const config of names) {
    const before = build(resolve(baseArg), config, 'base');
    const after = build(resolve(headArg), config, 'head');
    const same = before === after;
    if (!same) changed.push(config);
    console.log(`${same ? 'same   ' : 'CHANGED'} ${config} ${before.slice(0, 16)} ${after.slice(0, 16)}`);
    const text = (root) => readFileSync(join(resolve(root), config), 'utf8');
    if (text(baseArg) !== text(headArg)) throw new Error(`Worker configuration changed: ${config}`);
  }
  console.log(`changed: ${changed.join(' ') || 'none'}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
