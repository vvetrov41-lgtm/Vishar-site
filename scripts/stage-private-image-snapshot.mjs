#!/usr/bin/env node
// One explicitly admitted immutable snapshot: private image read (#1636) alone.
// This runs only inside the protected database workflow, never changes Git.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { resolve, join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { compareProductionMigrationLedger } from "./check-production-migration-ledger.mjs";
import { CAPTION_HISTORY, IMAGE_APPLIED_COUNT, IMAGE_APPLIED_SHA256 } from "./verify-today-db-release.mjs";

const SNAPSHOT = "7cd897aadb101affe693a7b22343cc4c0cc78381";
const TREE = "dc440da64fc7c4120218f838c3db338fe7408919";
const MANIFEST = "2454c066e2bf2e77eeb1980b3f1cb05aa76f31fdf40699ed70560391ebed0f4b";
const IMAGE = "20261223084100_mcp_private_image_read.sql";
export const IMAGE_HASH = "4dedbda02897e70b711b54ff3918a1d79c400fa3430bdcdbd29209f379dd6314";
const DEFERRED = [
  "20261223102841_scheduled_checkin_browser_dormant.sql",
  "20261225120000_conversation_ai_reply_evidence.sql",
];
// The snapshot predates the dormant fix of the image migration, so its manifest
// lines for these two functions come from HEAD. Every other line is the snapshot's.
const IMAGE_FUNCTIONS = ["public.gpt_list_conversation_images(", "public.gpt_resolve_private_image("];
export function expectedImageManifest(snapshot, head) {
  const fixed = IMAGE_FUNCTIONS.map(name => {
    const found = head.split("\n").filter(line => line.startsWith(name));
    requireThat(found.length === 1, "Image function manifest line missing or repeated: " + name);
    return found[0];
  });
  let replaced = 0;
  const lines = snapshot.split("\n").map(line => {
    const i = IMAGE_FUNCTIONS.findIndex(name => line.startsWith(name));
    if (i < 0) return line;
    replaced++;
    return fixed[i];
  });
  requireThat(replaced === IMAGE_FUNCTIONS.length, "Snapshot manifest lacks the image functions");
  return lines.join("\n");
}
function pinnedManifest() {
  const manifest = expectedImageManifest(
    git("show", SNAPSHOT + ":supabase/function-manifest.tsv").toString(),
    git("show", "HEAD:supabase/function-manifest.tsv").toString());
  requireThat(sha(manifest) === MANIFEST, "Image snapshot function manifest differs");
  return manifest;
}
const dir = "supabase/migrations";
const sha = b => createHash("sha256").update(b).digest("hex");
const git = (...args) => execFileSync("git", args, {maxBuffer: 16 * 1024 * 1024});
function requireThat(condition, message) { if (!condition) throw new Error(message); }
const version = filename => filename.split("_",1)[0];

// Validate the *full* actual pre-stage ledger before moving anything. No
// alternative snapshot/ref/version is accepted by the command.
export function validateFullImageLedger(ledger, files) {
  const result = compareProductionMigrationLedger(ledger, files);
  const expected = [version(IMAGE), ...DEFERRED.map(version)];
  requireThat(result.productionApplied === IMAGE_APPLIED_COUNT && result.sourceTotal === 471
    && JSON.stringify(result.pending) === JSON.stringify(expected),
    "Image snapshot requires exact 468 applied and three known pending versions");
  const local = files.filter(f => f.endsWith(".sql")).map(version).sort();
  const rows = ledger.replaceAll(String.fromCharCode(96), "").split(/\r?\n/)
    .map(line => /^\s*([0-9]*)\s*\|\s*([0-9]*)\s*\|/.exec(line)).filter(Boolean);
  requireThat(rows.length === local.length && rows.every((row,i) =>
    row[1] === local[i] && row[2] === (i < IMAGE_APPLIED_COUNT ? local[i] : "")),
    "Full migration ledger local/remote rows differ from immutable source");
  requireThat(sha(local.slice(0,IMAGE_APPLIED_COUNT).join(",")) === IMAGE_APPLIED_SHA256,
    "Image applied history prefix differs");
}

function treeAt(ref) {
  const lines = git("ls-tree", "-z", ref + ":" + dir).toString().split("\0").filter(Boolean);
  return new Map(lines.map(line => {
    const m = /^100644 blob ([0-9a-f]{40})\t([0-9]+_[a-zA-Z0-9_.-]+\.sql)$/.exec(line);
    requireThat(m, "Unexpected migration tree entry");
    return [m[2], m[1]];
  }));
}
export function verifyPinnedImageSource() {
  git("merge-base", "--is-ancestor", SNAPSHOT, "HEAD");
  requireThat(git("rev-parse", SNAPSHOT + ":" + dir).toString().trim() === TREE,
    "Image snapshot tree differs");
  const snapshot = treeAt(SNAPSHOT), head = treeAt("HEAD");
  requireThat(snapshot.size === 468 && head.size === 470
    && snapshot.has(IMAGE) && head.has(IMAGE)
    && [...snapshot].every(([f,h]) => f === IMAGE || head.get(f) === h)
    && JSON.stringify([...head.keys()].filter(f => !snapshot.has(f)).sort()) === JSON.stringify(DEFERRED),
    "Canonical migration tree is not the exact image snapshot plus two approved later files");
  requireThat(sha(git("show", "HEAD:" + dir + "/" + IMAGE)) === IMAGE_HASH,
    "Image migration differs from the reviewed bytes");
  pinnedManifest();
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
  requireThat(sha(readFileSync(join(dir,IMAGE))) === IMAGE_HASH
    && sha(readFileSync(join(dir,CAPTION_HISTORY.file))) === CAPTION_HISTORY.sha256,
    "Image or privately reconstructed history bytes differ");
}
function stage(ledger, target) {
  const tree = verifyPinnedImageSource();
  requireThat(!existsSync(target), "Image staging directory already exists");
  verifyWorktree(tree);
  validateFullImageLedger(readFileSync(ledger,"utf8"), readdirSync(dir));
  mkdirSync(target,{mode:0o700});
  writeFileSync(join(target,"expected-manifest.tsv"), pinnedManifest(), {flag:"wx"});
  for (const f of DEFERRED) {
    renameSync(join(dir,f), join(target,f));
    verifyFile(f,join(target,f),tree.get(f));
  }
  verifyWorktree(tree,target);
  console.log("Image snapshot materialized: exact source prefix, two later migrations deferred");
}
function restore(target) {
  if (!existsSync(target)) return;
  const tree = verifyPinnedImageSource();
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
  console.log("Image snapshot restored the full canonical migration tree");
}
function verifyManifest(target) {
  requireThat(sha(readFileSync(join(target,"expected-manifest.tsv"))) === MANIFEST,
    "Staged image manifest no longer matches pinned snapshot");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, arg, target, ...extra] = process.argv.slice(2);
  requireThat(!extra.length && ((mode === "--stage" && arg && target)
    || (["--restore","--verify-manifest","--expected-manifest"].includes(mode) && arg && !target)), "Invalid image snapshot operation");
  const out = resolve(mode === "--stage" ? target : arg);
  requireThat(out !== resolve(".") && !out.startsWith(resolve(dir) + "/"), "Invalid image staging directory");
  if (mode === "--stage") stage(arg,out);
  else if (mode === "--expected-manifest") writeFileSync(out, pinnedManifest(), {flag:"wx"});
  else if (mode === "--restore") restore(out);
  else verifyManifest(out);
}
