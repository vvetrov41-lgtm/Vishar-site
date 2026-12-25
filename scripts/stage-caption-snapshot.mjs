#!/usr/bin/env node
// One explicitly admitted immutable caption-only release snapshot.
// This runs only inside the protected database workflow, never changes Git.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { compareProductionMigrationLedger } from "./check-production-migration-ledger.mjs";
import { CAPTION_HISTORY } from "./verify-today-db-release.mjs";

const SNAPSHOT = "33cd0a22707022156c63cfaa1af2d5eba0d31d23";
const TREE = "84b17d7470cec09e9e51b5beaee15c3149993151";
const MANIFEST = "cdce34aea2b3f5ffcc6f3734260a8ad09273d9a07406cd14d51a296355b750dd";
const CAPTION = "20261221083000_whatsapp_media_captions.sql";
const CAPTION_HASH = "e946b4802398fe5fe6fedf83cd0ce8b7a9ded06b13e523a27db3f5e2c696244e";
const PREFIX = "9a0c75c12a1b1e2b31ab89c5b198c8e5e3287ce2f63a426aa8fa7372d41f6ea8";
const DEFERRED = [
  "20261223084100_mcp_private_image_read.sql",
  "20261223102841_scheduled_checkin_browser_dormant.sql",
];
const dir = "supabase/migrations";
const sha = b => createHash("sha256").update(b).digest("hex");
const git = (...args) => execFileSync("git", args, {maxBuffer: 16 * 1024 * 1024});
function requireThat(condition, message) { if (!condition) throw new Error(message); }
const version = filename => filename.split("_",1)[0];

// Validate the *full* actual pre-stage ledger before moving anything. No
// alternative snapshot/ref/version is accepted by the command.
export function validateFullCaptionLedger(ledger, files) {
  const result = compareProductionMigrationLedger(ledger, files);
  const expected = [version(CAPTION), ...DEFERRED.map(version)];
  requireThat(result.productionApplied === 467 && result.sourceTotal === 470
    && JSON.stringify(result.pending) === JSON.stringify(expected),
    "Caption snapshot requires exact 467 applied and three known pending versions");
  const local = files.filter(f => f.endsWith(".sql")).map(version).sort();
  const rows = ledger.replaceAll(String.fromCharCode(96), "").split(/\r?\n/)
    .map(line => /^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(line)).filter(Boolean);
  requireThat(rows.length === local.length && rows.every((row,i) =>
    row[1] === local[i] && row[2] === (i < 467 ? local[i] : "")),
    "Full migration ledger local/remote rows differ from immutable source");
  const applied = local.slice(0,467);
  requireThat(sha(applied.join(",")) === PREFIX, "Caption applied history prefix differs");
}

function treeAt(ref) {
  const lines = git("ls-tree", "-z", ref + ":" + dir).toString().split("\0").filter(Boolean);
  return new Map(lines.map(line => {
    const m = /^100644 blob ([0-9a-f]{40})\t([0-9]+_[a-zA-Z0-9_.-]+\.sql)$/.exec(line);
    requireThat(m, "Unexpected migration tree entry");
    return [m[2], m[1]];
  }));
}
export function verifyPinnedCaptionSource() {
  git("merge-base", "--is-ancestor", SNAPSHOT, "HEAD");
  requireThat(git("rev-parse", SNAPSHOT + ":" + dir).toString().trim() === TREE,
    "Caption snapshot tree differs");
  const snapshot = treeAt(SNAPSHOT), head = treeAt("HEAD");
  requireThat(snapshot.size === 467 && head.size === 469
    && [...snapshot].every(([f,h]) => head.get(f) === h)
    && JSON.stringify([...head.keys()].filter(f => !snapshot.has(f)).sort()) === JSON.stringify(DEFERRED),
    "Canonical migration tree is not the exact caption snapshot plus two approved later files");
  requireThat(sha(git("show", SNAPSHOT + ":supabase/function-manifest.tsv")) === MANIFEST,
    "Caption snapshot function manifest differs");
  return head;
}
function verifyFile(file, path, expected) {
  requireThat(existsSync(path) && git("hash-object", "--no-filters", path).toString().trim() === expected,
    "Canonical migration bytes differ: " + file);
}
function verifyWorktree(tree, staging = null) {
  const expected = [...tree.keys()].filter(f => !staging || !existsSync(join(staging,f)));
  const actual = readdirSync(dir).filter(f => f.endsWith(".sql")).sort();
  requireThat(JSON.stringify(actual) === JSON.stringify([...expected,CAPTION_HISTORY.file].sort()),
    "Unexpected materialized migration set");
  // Hash all checked-out files in one Git process; paths are validated tree names.
  const paths = expected.map(f => join(dir,f));
  const blobs = execFileSync("git", ["hash-object","--no-filters","--stdin-paths"], {
    input: paths.join("\n") + "\n", maxBuffer: 2 * 1024 * 1024,
  }).toString().trim().split("\n");
  requireThat(blobs.length === expected.length && expected.every((f,i) => blobs[i] === tree.get(f)),
    "Materialized migration bytes differ from exact canonical HEAD");
  requireThat(sha(readFileSync(join(dir,CAPTION))) === CAPTION_HASH
    && sha(readFileSync(join(dir,CAPTION_HISTORY.file))) === CAPTION_HISTORY.sha256,
    "Caption or privately reconstructed history bytes differ");
}
function stage(ledger, target) {
  const tree = verifyPinnedCaptionSource();
  requireThat(!existsSync(target), "Caption staging directory already exists");
  verifyWorktree(tree);
  validateFullCaptionLedger(readFileSync(ledger,"utf8"), readdirSync(dir));
  mkdirSync(target,{mode:0o700});
  writeFileSync(join(target,"expected-manifest.tsv"), git("show", SNAPSHOT + ":supabase/function-manifest.tsv"), {flag:"wx"});
  for (const f of DEFERRED) {
    renameSync(join(dir,f), join(target,f));
    verifyFile(f,join(target,f),tree.get(f));
  }
  verifyWorktree(tree,target);
  console.log("Caption snapshot materialized: exact source prefix, two later migrations deferred");
}
function restore(target) {
  if (!existsSync(target)) return;
  const tree = verifyPinnedCaptionSource();
  for (const f of DEFERRED) {
    const staged = join(target,f), source = join(dir,f);
    if (existsSync(staged)) {
      requireThat(!existsSync(source),"Cannot overwrite canonical migration");
      verifyFile(f,staged,tree.get(f));
      renameSync(staged,source);
    }
    verifyFile(f,source,tree.get(f));
  }
  verifyWorktree(tree);
  console.log("Caption snapshot restored the full canonical migration tree");
}
function verifyManifest(target) {
  requireThat(sha(readFileSync(join(target,"expected-manifest.tsv"))) === MANIFEST,
    "Staged caption manifest no longer matches pinned snapshot");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, arg, target, ...extra] = process.argv.slice(2);
  requireThat(!extra.length && ((mode === "--stage" && arg && target)
    || (["--restore","--verify-manifest"].includes(mode) && arg && !target)), "Invalid caption snapshot operation");
  const out = resolve(mode === "--stage" ? target : arg);
  requireThat(out !== resolve(".") && !out.startsWith(resolve(dir) + "/"), "Invalid caption staging directory");
  if (mode === "--stage") stage(arg,out);
  else if (mode === "--restore") restore(out);
  else verifyManifest(out);
}
