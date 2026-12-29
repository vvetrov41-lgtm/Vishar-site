#!/usr/bin/env node
// Which production Workers does the Clef context change reach? Dry-run builds
// every production config in both trees with one Wrangler and compares the
// compiled modules. No Cloudflare API, credentials or deployment.
//
// Usage: node scripts/clef-context-worker-closure.mjs <base-root> <head-root> <wrangler-bin>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only esbuild's source path comments carry the checkout directory. Every other
// byte, and every byte of a non-JavaScript module, is compared as built.
export function normalise(name, bytes, checkout) {
  if (!/\.(m|c)?js$/.test(name)) return bytes;
  // latin1 maps each byte to one character, so nothing is decoded or lost.
  const lines = bytes.toString('latin1').split('\n').map((line) =>
    (/^\s*\/\/ \S+\.(m|c)?(js|ts|json)$/.test(line) ? line.replace(checkout, '<root>') : line));
  return Buffer.from(lines.join('\n'), 'latin1');
}
export function moduleRecord(name, bytes, checkout) {
  const compared = normalise(name, bytes, checkout);
  return { name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    compared: createHash('sha256').update(compared).digest('hex'), text: compared.toString('latin1') };
}

// Workers whose bytes change only through shared modules. Their compiled change
// must be these added set entries and nothing else.
const SHARED_ONLY = ['wrangler.calendar.production.toml', 'wrangler.gmail.production.toml',
  'wrangler.telegram-drain.production.toml'];
const SHARED_LINES = ['"PGRST202",', '// The same ingestion and acknowledgement with the observed provider account.',
  '"service_record_communication_inbound_with_account",', '"service_record_communication_echo_with_account",',
  '"service_record_outbox_result_with_account",'];

export function addedLines(before, after) {
  const a = before.split('\n');
  const b = after.split('\n');
  const added = [];
  let i = 0;
  for (const line of b) {
    if (line === a[i]) i += 1;
    else added.push(line.trim());
  }
  return i === a.length ? added : null;
}

function main([baseArg, headArg, wranglerArg]) {
  if (!baseArg || !headArg || !wranglerArg) throw new Error('usage: <base-root> <head-root> <wrangler-bin>');
  const configs = (root) => readdirSync(root)
    .filter((name) => name === 'wrangler.toml' || /^wrangler\..*production\.toml$/.test(name)).sort();
  const work = mkdtempSync(join(tmpdir(), 'clef-closure-'));
  const build = (root, config, side) => {
    const out = join(work, side, config);
    execFileSync(resolve(wranglerArg), ['deploy', '--config', config, '--env=', '--dry-run', '--outdir', out], {
      cwd: root, stdio: 'ignore',
      env: { ...process.env, XDG_CONFIG_HOME: join(work, 'xdg'), WRANGLER_LOG_PATH: join(work, 'wrangler.log'), WRANGLER_SEND_METRICS: 'false' },
    });
    return readdirSync(out, { recursive: true }).map(String)
      .filter((name) => statSync(join(out, name)).isFile() && !/(\.map|README\.md)$/.test(name)).sort()
      .map((name) => moduleRecord(name, readFileSync(join(out, name)), relative(out, resolve(root))));
  };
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
      const key = (list) => list.map((m) => `${m.name} ${m.compared}`).join();
      const same = key(before) === key(after);
      if (!same) changed.push(config);
      console.log(`${same ? 'same   ' : 'CHANGED'} ${config}`);
      for (const m of after) console.log(`        ${m.name} ${m.bytes} ${m.sha256}`);
      const text = (root) => readFileSync(join(resolve(root), config));
      if (!text(baseArg).equals(text(headArg))) throw new Error(`Worker configuration changed: ${config}`);
      if (!same && SHARED_ONLY.includes(config)) {
        const added = before.length === 1 && after.length === 1 ? addedLines(before[0].text, after[0].text) : null;
        if (!added || !added.every((line) => SHARED_LINES.includes(line))) throw new Error(`Not a shared-entry change: ${config}`);
        console.log(`        shared entries only, ${added.length} added lines, nothing removed`);
      }
    }
    console.log(`changed: ${changed.join(' ') || 'none'}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
