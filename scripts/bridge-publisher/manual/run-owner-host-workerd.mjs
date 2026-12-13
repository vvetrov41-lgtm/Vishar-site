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

// Real local workerd, exact owner Worker and native resource emulation.
// No synthetic issuer, external network, production resources or credentials.
// This checks the dormant host only, not authorization or provider admission.
const state=mkdtempSync(join(tmpdir(),"arm-owner-host-"));
let mf;
const modulesRoot=new URL("../",import.meta.url).pathname;
const files=["authority-worker.mjs","authority-writer.mjs","authority-evidence.mjs","publish.mjs","observe-source.mjs","github-evidence.mjs","review-attestation.mjs"];
const options={name:"arm-owner-host",modulesRoot,modules:files.map(path=>({type:"ESModule",path:join(modulesRoot,path)})),
 compatibilityDate:"2026-12-01",compatibilityFlags:["nodejs_compat"],
 durableObjects:{ARM_AUTHORITY:{className:"ArmAuthority",useSQLite:true}},
 r2Buckets:{ARM_ARCHIVE:"vishar-release-artifacts"},
 bindings:{ARM_ROUTE_ACTIVE:"false"},
 host:"127.0.0.1",port:0,cf:false};
try{
 mf=new Miniflare({...convertV4MiniflareOptions(options),resourcePersistencePath:state,telemetry:{enabled:false},enableDevRegistry:false});
 for(const path of ["/","/publish","/internal/issue"]){
   const r=await mf.dispatchFetch("http://localhost"+path,{method:"POST"});
   assert.equal(r.status,404);
 }
 const ns=await mf.getDurableObjectNamespace("ARM_AUTHORITY");
 for(const name of ["bridge-artifact-publisher-v1","unrelated-instance"]){
   const stub=ns.get(ns.idFromName(name));
   const result=await stub.write({permitBytes:new Uint8Array([1]),signature:new Uint8Array(64),archive:new Uint8Array([2])});
   assert.equal(await result.status,"hold");
   assert.equal(await result.reason,"route_not_enrolled");
 }
 const bucket=await mf.getR2Bucket("ARM_ARCHIVE");
 assert.equal((await bucket.list()).objects.length,0);
 console.log("PASS exact dormant Worker boots in workerd; HTTP closed; both DO instances hold; bound local R2 remains empty");
}finally{try{if(mf)await mf.dispose();}finally{rmSync(state,{recursive:true,force:true});}}
