import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
assert.equal(process.argv.length,3,"Pass the isolated directory containing the pinned runtime package-lock.json");
const deps=resolve(process.argv[2]), lock=JSON.parse(readFileSync(join(deps,"package-lock.json"),"utf8"));
for(const [name,version,integrity] of [
 ["miniflare","5.20261201.0-beta","sha512-fzuDddbIUf8kSsip5APBAoA3zniIrSdSiiIycXRBFB06B4zC8/++0NEeXu9JelO8ezcKsJpViM8BsL7CzNFNpQ=="],
 ["workerd","1.20261201.1","sha512-HbaelaaUD7TvytkuIadqsHyHIV95bIdP9GCFKhcPFc1hsvBXNOAhC97cpgl9YLlWuql2AGBFzchyjxmjQv5Biw=="]
]){
 const item=lock.packages["node_modules/"+name];
 assert.equal(item.version,version);assert.equal(item.integrity,integrity);
 assert.equal(JSON.parse(readFileSync(join(deps,"node_modules",name,"package.json"),"utf8")).version,version);
}
const require=createRequire(join(deps,"package.json"));
const {Miniflare,convertV4MiniflareOptions}=await import(pathToFileURL(require.resolve("miniflare")).href);
const state=mkdtempSync(join(tmpdir(),"arm-workerd-state-"));
import {createHash,createPublicKey} from "node:crypto";
import {admit} from "../publish.mjs";
const options={name:"arm-fixture",modules:true,scriptPath:new URL("./arm-workerd-fixture.mjs",import.meta.url).pathname,compatibilityDate:"2026-12-01",durableObjects:{AUTH:{className:"Fixture",useSQLite:true}},host:"127.0.0.1",port:0,cf:false};
let mf;
const start=()=>new Miniflare({...convertV4MiniflareOptions(options),resourcePersistencePath:state,telemetry:{enabled:false},enableDevRegistry:false});
async function call(c,o){const r=await mf.dispatchFetch("http://localhost/"+c+"/"+o,{method:"POST"});assert.equal(r.status,200,await r.clone().text());return r.json();}
try{
 mf=start();
 const results=await Promise.all(Array.from({length:12},()=>call("race","issue")));
 const eligible=results.filter(x=>x.status==="synthetic_only");
 assert.equal(eligible.length,1);assert.equal(await call("race","count"),1);
 const p=eligible[0],permit=JSON.parse(Buffer.from(p.permitBytes)),spki=Buffer.from(p.spki);
 const trusted={route:permit.route,bucket:permit.bucket,accountId:permit.accountId,source:permit.source,publisher:permit.publisher,routeActive:true,independentIssuerVerified:true,providerEvidenceVerified:true,privacyVerified:true,budgetVerified:true,issuerPublicKey:createPublicKey({key:spki,format:"der",type:"spki"}).export({type:"spki",format:"pem"}),issuerKeySha256:createHash("sha256").update(spki).digest("hex")};
 const input={permitBytes:Buffer.from(p.permitBytes),signature:Buffer.from(p.signature),archive:Buffer.from(p.archive)};
 assert.equal(admit(input,trusted,1700000000000).status,"eligible");
 assert.equal(admit(input,trusted,1700000120000).status,"hold");
 console.log("PASS 12 concurrent RPC requests: one signature, real consumer verifies exact bytes; expiry holds");
 for(const c of ["lost","lostafter","before","after"]){assert.equal((await call(c,c)).status,"hold");assert.equal(await call(c,"count"),1);assert.equal((await call(c,"issue")).status,"hold");}
 assert.equal((await call("inactive","revoke")).active,0);assert.equal((await call("inactive","issue")).status,"hold");assert.equal(await call("inactive","count"),0);
 console.log("PASS lost-before/after-sign, revoke-before/after-sign; inactive fails before reservation");
 await mf.dispose();mf=start();
 for(const c of ["race","lost","lostafter","before","after"]){assert.equal(await call(c,"count"),1);await call(c,"rotate");assert.equal((await call(c,"issue")).status,"hold");}
 assert.equal((await call("inactive","issue")).status,"hold");assert.equal(await call("inactive","count"),0);
 console.log("PASS runtime disposal/reopen: all 5 reservations persist, key epoch rotation cannot revive; revocation persists");
 const denied=await mf.dispatchFetch("http://localhost/unrecognized/issue",{method:"POST"});assert.equal(denied.status,404);
 console.log("PASS unrecognized route rejected; SYNTHETIC LOCAL WORKERD ONLY");
} finally {try {if(mf)await mf.dispose();} finally {rmSync(state,{recursive:true,force:true});}}
