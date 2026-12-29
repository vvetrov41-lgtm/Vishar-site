#!/usr/bin/env node
// Builds each Worker's candidate from its own live source commit plus only the
// approved Clef files and hunks in clef-overlays/manifest.json. No network
// beyond fetching a missing public commit; no Cloudflare or database call.
//
// Usage: node scripts/clef-worker-overlays.mjs <outdir>
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANIFEST = JSON.parse(readFileSync(new URL('./clef-overlays/manifest.json', import.meta.url), 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const need = (ok, message) => { if (!ok) throw new Error(message); };

const changed = (diff, sign) => diff.split('\n')
  .filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3))).map((line) => line.slice(1).trim()).filter(Boolean);
// A transposed hunk may differ from the approved one only in indentation and in
// how an account-aware call's result is bound.
const callForm = (line) => line.replace(/^(: |const receipt = )(?=await )/, '');
export function verifyTransposed(patch, approved) {
  const allowed = new Set(changed(approved, '+').map(callForm));
  const extra = changed(patch, '+').map(callForm).filter((line) => !allowed.has(line));
  need(extra.length === 0, 'overlay adds lines the approved change does not: ' + extra.join(' | '));
}

export function buildOverlays(outdir, root = process.cwd()) {
  const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
  const ensure = (commit) => {
    try { git('cat-file', '-e', commit + '^{commit}'); } catch { git('fetch', '--no-tags', '--depth=1', 'origin', commit); }
  };
  const { approved, approvedBase, targets } = MANIFEST;
  [approved, approvedBase].forEach(ensure);
  const approvedFiles = git('diff', '--name-only', approvedBase, approved, '--', 'workers').toString().trim().split('\n');
  const wrangler = join(root, 'node_modules/.bin/wrangler');
  const work = mkdtempSync(join(tmpdir(), 'clef-overlay-'));
  try {
    for (const [name, t] of Object.entries(targets)) {
      ensure(t.source);
      const tree = join(work, name);
      mkdirSync(tree);
      execFileSync('tar', ['-x', '-C', tree], { input: git('archive', t.source, 'workers', ...(t.data ?? []), t.config, 'package.json') });
      symlinkSync(join(root, 'node_modules'), join(tree, 'node_modules'));
      const build = (side, pin) => {
        const out = join(work, name + '-' + side);
        execFileSync(wrangler, ['deploy', '--config', t.config, '--dry-run', '--outdir', out], {
          cwd: tree, stdio: 'ignore',
          env: { ...process.env, XDG_CONFIG_HOME: join(work, 'xdg'), WRANGLER_LOG_PATH: join(work, 'wrangler.log'), WRANGLER_SEND_METRICS: 'false' },
        });
        const bytes = readFileSync(join(out, t.file));
        need(bytes.length === pin.bytes && sha(bytes) === pin.sha256, `${name}: ${side} module ${bytes.length} ${sha(bytes)} is not the pin`);
        return out;
      };
      build('prior', t.prior);
      for (const [path, f] of Object.entries(t.files)) {
        const file = join(tree, path);
        const before = existsSync(file) ? sha(readFileSync(file)) : null;
        need(before === f.before, `${name}: ${path} preimage`);
        need(approvedFiles.includes(path), `${name}: ${path} is not an approved file`);
        if (f.take === 'approved') {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, git('show', `${approved}:${path}`));
        } else {
          const approvedDiff = git('diff', approvedBase, approved, '--', path).toString();
          const patch = f.take === 'approved-diff' ? approvedDiff
            : readFileSync(join(root, 'scripts/clef-overlays', f.take), 'utf8');
          verifyTransposed(patch, approvedDiff);
          execFileSync('git', ['apply', '--include=' + path, '-'], { cwd: tree, input: patch,
            env: { ...process.env, GIT_CEILING_DIRECTORIES: work } });
        }
        need(sha(readFileSync(file)) === f.after, `${name}: ${path} postimage`);
      }
      const out = build('candidate', t.candidate);
      // Nothing approved that this bundle uses may be left out.
      const used = JSON.parse(readFileSync(join(out, t.file + '.map'), 'utf8')).sources;
      for (const path of approvedFiles) {
        need(t.files[path] || !used.some((source) => source.endsWith('/' + path) || source === path), `${name}: ${path} missing from overlay`);
      }
      mkdirSync(join(outdir, name), { recursive: true });
      copyFileSync(join(out, t.file), join(outdir, name, t.file));
      console.log(`${name}: live ${t.source.slice(0, 8)} reproduced; candidate ${t.candidate.bytes} ${t.candidate.sha256}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  need(process.argv[2], 'usage: <outdir>');
  buildOverlays(resolve(process.argv[2]));
}
