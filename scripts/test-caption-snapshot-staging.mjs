import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { validateFullCaptionLedger, verifyPinnedCaptionSource } from "./stage-caption-snapshot.mjs";
import { CAPTION_HISTORY } from "./verify-today-db-release.mjs";

const files = [...readdirSync("supabase/migrations").filter(f => f.endsWith(".sql")), CAPTION_HISTORY.file];
const versions = files.map(f => f.split("_",1)[0]).sort();
const ledger = (list, applied) => list.map((v,i) => v + " | " + (i < applied ? v : "") + " | t").join("\n");
assert.equal(verifyPinnedCaptionSource().size,469);
validateFullCaptionLedger(ledger(versions,467),files);
assert.throws(() => validateFullCaptionLedger(ledger(versions,468),files), /three known pending/);
const foreign = versions.map(v => v === "20261223102841" ? "20261223102842" : v);
assert.throws(() => validateFullCaptionLedger(ledger(foreign,467),files));
console.log("Caption snapshot: immutable ancestor, exact 467 prefix/three pending, two pending/foreign refused");
