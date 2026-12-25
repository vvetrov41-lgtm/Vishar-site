import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { validateFullImageLedger } from "./stage-private-image-snapshot.mjs";
import { verifyTodayReleaseLineage, deferredTodayMigration, CAPTION_HISTORY } from "./verify-today-db-release.mjs";

const PENDING = "20261223084100";
// Later migrations are cut off so this stays valid as the repository grows. The
// snapshot commit, tree and manifest pins are checked by the release workflow,
// which has the full history this job does not.
const source = readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")
  && f.split("_",1)[0] <= "20261225120000" && f !== CAPTION_HISTORY.file);
const files = [...source, CAPTION_HISTORY.file];
const versions = files.map(f => f.split("_",1)[0]).sort();
const ledger = (list, applied) => list.map((v,i) => v + " | " + (i < applied ? v : "") + " | t").join("\n");

// The full tree: exactly this migration and the two later ones are pending.
validateFullImageLedger(ledger(versions,468),files);
for (const applied of [467, 469]) {
  assert.throws(() => validateFullImageLedger(ledger(versions,applied),files), /three known pending/);
}
for (const version of ["20261223102841", "20261225120000"]) {
  const foreign = versions.map(v => v === version ? String(Number(v) + 1) : v);
  assert.throws(() => validateFullImageLedger(ledger(foreign,468),files));
}

// The staged tree: one pending migration over the confirmed history. The private
// SQL is absent here, so a stand-in carries its pin.
const standIn = Buffer.from("-- fabricated stand-in, not the production SQL\n");
const pinned = { ...CAPTION_HISTORY, read: () => standIn,
  sha256: createHash("sha256").update(standIn).digest("hex") };
const staged = versions.filter(v => v <= PENDING);
assert.equal(staged.length, 469);
assert.deepEqual(verifyTodayReleaseLineage(ledger(staged,468), pinned), [PENDING]);
assert.throws(() => verifyTodayReleaseLineage(ledger(staged,468), { ...pinned, read: () => Buffer.from("x") }),
  /differs from the pinned SQL/);
const changed = staged.map(v => v === "20261214090117" ? "20261214090118" : v);
for (const invalid of [
  ledger(versions,468),        // later migrations may not travel with it
  ledger(staged,467),          // the caption migration is not applied yet
  ledger(staged,469),          // already applied
  ledger(changed,468),         // same count, one different version
  ledger(staged,468) + "\n | 20261223102841 | t",
]) assert.throws(() => verifyTodayReleaseLineage(invalid, pinned), invalid.slice(-80));
// The ordinary route, which would push all three, stays closed.
assert.throws(() => deferredTodayMigration(ledger(versions,468)));

console.log("Private image snapshot: exact 468 history, one pending, later migrations deferred PASS");
