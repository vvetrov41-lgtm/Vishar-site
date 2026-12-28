// Offline proof that the candidate canonical MCP Worker compiles byte-for-byte
// identically to the live predecessor (417d8dd368cd1c5d16e59646e068c0c84ba00335)
// plus only the reviewed #1666 server blob (9f2e063dfa6eea86f0c4c6ad36edeb8003816f35).
// No network, no Cloudflare API, no secrets, no deployment.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DELTAS, loadCatalogue, verifyPreservedCatalogue } from './mcp-catalogue-delta.mjs';

const AUTH_DELTA = DELTAS.get('auth-lookup-status');
export const EXPECTED_PREVIOUS_SOURCE = AUTH_DELTA.previousRuntime;
export const EXPECTED_SERVER_BLOB = AUTH_DELTA.reviewedServerBlob;

// Unrelated backend RPC allowlist additions in workers/lib/supabase.js between
// 417d8dd3 and canonical 3c279c66; must be tree-shaken out of the MCP bundle.
export const FORBIDDEN_COMPILED_DRIFT = [
  'service_record_calendar_attempt',
  'service_run_calendar_oauth_recovery',
  'service_claim_calendar_recovery_outbox',
  'service_record_whatsapp_reaction',
  'service_reserve_clef_reply_shadow',
  'service_reserve_clef_reply_shadow_residual',
  'service_record_clef_reply_shadow',
];

const DEPLOYABLE_MODULE_RE = /\.(mjs|js|cjs|wasm|txt|bin)$/;
const SOURCEMAP_SIDECAR_RE = /\.(mjs|js|cjs)\.map$/;
const WRANGLER_README_RE =
  /^This folder contains the built output assets for the worker "vishar-mcp-production" generated at (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\.$/;

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function validateWranglerReadme(content) {
  const match = WRANGLER_README_RE.exec(content);
  assert.ok(match, 'unexpected or tampered wrangler outdir README.md');
  assert.ok(!Number.isNaN(Date.parse(match[1])), 'invalid timestamp in wrangler outdir README.md');
  return match[1];
}

export function collectCompiledModules(outdir, { requireReadme = true } = {}) {
  const entries = [];
  const sidecars = [];
  let readmeContent = null;
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const rel = relative(outdir, full);
      assert.ok(entry.isFile(), `non-regular file or symlink in wrangler outdir: ${rel}`);
      if (rel === 'README.md') {
        readmeContent = readFileSync(full, 'utf8');
        validateWranglerReadme(readmeContent);
        continue;
      }
      if (SOURCEMAP_SIDECAR_RE.test(entry.name)) {
        const parsed = JSON.parse(readFileSync(full, 'utf8'));
        assert.equal(parsed?.version, 3, `invalid source map sidecar ${rel}`);
        sidecars.push(rel);
        continue;
      }
      assert.match(
        entry.name,
        DEPLOYABLE_MODULE_RE,
        `unexpected output artifact in wrangler outdir: ${rel}`,
      );
      entries.push([rel, readFileSync(full).toString('base64')]);
    }
  }
  walk(outdir);
  if (requireReadme) assert.ok(readmeContent !== null, 'missing expected wrangler outdir README.md');
  entries.sort((a, b) => a[0].localeCompare(b[0]));
  assert.ok(entries.length > 0, 'wrangler dry-run produced no compiled modules in ' + outdir);
  const modules = Object.fromEntries(entries);
  for (const mapRel of sidecars) {
    const targetRel = mapRel.slice(0, -4);
    assert.ok(Object.hasOwn(modules, targetRel), `orphan source map sidecar without module: ${mapRel}`);
  }
  return modules;
}

export function assertAuthOnlyCompiledEquivalence(
  oldModules,
  expectedModules,
  candidateModules,
  { forbiddenRootLiterals = [] } = {},
) {
  const oldKeys = Object.keys(oldModules).sort();
  const expectedKeys = Object.keys(expectedModules).sort();
  const candidateKeys = Object.keys(candidateModules).sort();
  assert.deepEqual(candidateKeys, expectedKeys, 'compiled module file list differs from old + reviewed server blob');
  assert.deepEqual(expectedKeys, oldKeys, 'compiled module file list differs from live predecessor');
  assert.ok(!isDeepStrictEqual(oldModules, expectedModules), 'reviewed server blob produced no compiled change vs predecessor');
  for (const key of candidateKeys) {
    assert.equal(
      candidateModules[key],
      expectedModules[key],
      `compiled module ${key} drifted outside auth-only delta`,
    );
    if (/\.(mjs|js|cjs|txt)$/.test(key)) {
      const text = Buffer.from(candidateModules[key], 'base64').toString('utf8');
      for (const symbol of FORBIDDEN_COMPILED_DRIFT) {
        assert.equal(
          text.includes(symbol),
          false,
          `compiled module ${key} retained unrelated drift symbol ${symbol}`,
        );
      }
      for (const rootLiteral of forbiddenRootLiterals) {
        assert.equal(
          text.includes(rootLiteral),
          false,
          `compiled module ${key} contains absolute root literal ${rootLiteral}`,
        );
      }
    }
  }
  const digest = (mods) => sha256(JSON.stringify(mods));
  return {
    moduleCount: candidateKeys.length,
    oldSha256: digest(oldModules),
    expectedSha256: digest(expectedModules),
    candidateSha256: digest(candidateModules),
  };
}

export function runWranglerDryRun(rootDir, outdir, label) {
  const wranglerBin = resolve(rootDir, 'node_modules/.bin/wrangler');
  const tmpState = mkdtempSync(join(tmpdir(), `mcp-wrangler-${label}-`));
  try {
    execFileSync(process.execPath, [resolve(rootDir, 'scripts/build-mcp-plugin-tools.mjs')], {
      cwd: rootDir, stdio: 'inherit',
    });
    execFileSync(
      wranglerBin,
      ['deploy', '--config', 'wrangler.mcp.production.toml', '--dry-run', '--outdir', outdir],
      {
        cwd: rootDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(tmpState, 'xdg'),
          WRANGLER_LOG_PATH: join(tmpState, 'wrangler.log'),
          WRANGLER_SEND_METRICS: 'false',
        },
      },
    );
    return collectCompiledModules(outdir);
  } finally {
    rmSync(tmpState, { recursive: true, force: true });
  }
}

async function main() {
  const [prevArg, candArg] = process.argv.slice(2);
  assert.ok(prevArg && candArg, 'usage: <previous-root> <candidate-root>');
  const prevRoot = resolve(prevArg);
  const candRoot = resolve(candArg);

  const prevHead = execFileSync('git', ['-C', prevRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.equal(prevHead, EXPECTED_PREVIOUS_SOURCE, 'previous-root must be exact live predecessor ' + EXPECTED_PREVIOUS_SOURCE);

  for (const pinnedFile of ['package-lock.json', 'wrangler.mcp.production.toml']) {
    assert.deepEqual(
      readFileSync(join(candRoot, pinnedFile)),
      readFileSync(join(prevRoot, pinnedFile)),
      `${pinnedFile} changed between predecessor and candidate`,
    );
  }

  const work = mkdtempSync(join(tmpdir(), 'mcp-auth-bundle-proof-'));
  try {
    const expectedRoot = join(work, 'expected');
    cpSync(prevRoot, expectedRoot, {
      recursive: true,
      filter: (src) => {
        const rel = relative(prevRoot, src);
        return rel !== 'node_modules' && !rel.startsWith('node_modules/') && rel !== '.wrangler' && !rel.startsWith('.wrangler/');
      },
    });
    symlinkSync(join(prevRoot, 'node_modules'), join(expectedRoot, 'node_modules'));

    const serverRel = 'workers/lib/mcp-plugin-server.js';
    const reviewedBlob = execFileSync('git', ['-C', candRoot, 'cat-file', 'blob', EXPECTED_SERVER_BLOB]);
    writeFileSync(join(expectedRoot, serverRel), reviewedBlob);
    const actualBlobHash = execFileSync('git', ['-C', candRoot, 'hash-object', join(expectedRoot, serverRel)], { encoding: 'utf8' }).trim();
    assert.equal(actualBlobHash, EXPECTED_SERVER_BLOB, 'server blob hash mismatch');

    const oldModules = runWranglerDryRun(prevRoot, join(work, 'out-old'), 'old');
    const expectedModules = runWranglerDryRun(expectedRoot, join(work, 'out-expected'), 'expected');
    const candidateModules = runWranglerDryRun(candRoot, join(work, 'out-candidate'), 'candidate');

    const proof = assertAuthOnlyCompiledEquivalence(oldModules, expectedModules, candidateModules, {
      forbiddenRootLiterals: [prevRoot, expectedRoot, candRoot],
    });

    const beforeCat = await loadCatalogue(prevRoot, { privateImage: true });
    const afterCat = await loadCatalogue(candRoot, { privateImage: true });
    verifyPreservedCatalogue(beforeCat, afterCat);

    console.log(
      `PASS auth-only bundle equivalence: ${proof.moduleCount} module(s), `
      + `old=${proof.oldSha256}, expected=${proof.expectedSha256}, candidate=${proof.candidateSha256}, `
      + `catalogue=${afterCat.length} tools preserved (including 1MiB private-image-read)`,
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
