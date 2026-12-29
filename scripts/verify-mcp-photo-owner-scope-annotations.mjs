// #1792 narrow settings identity: Cloudflare script-level annotations are
// mutable upload metadata, not active version metadata. Do not mask other keys.
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
export const PREVIOUS_VERSION='54fd6efb-03bd-44ff-8966-d8f9b937e44a';
export const PREVIOUS_DEPLOYMENT='e2353de0-5987-4446-ba8e-bb02401a4d62';
export const PREVIOUS_SOURCE='afa7e7b1466ccd47fc58b17834932939bae68045';
export const EXPECTED_INITIAL_DIGEST='8112a6627ea083f789765b96b5e3cedbd6f3525389007aa2bdbcfe8be450bfb5';
export const RETAINED_SCRIPT_SOURCE='c5368aeec5d5a466535793a9ede91d3dfe55489b';
const priorMessage='MCP catalogue rollout '+PREVIOUS_SOURCE+' run 52537296206/1';
const retainedMessage='MCP catalogue rollout '+RETAINED_SCRIPT_SOURCE+' run 52566538848/1';
const annotation=(source,message)=>({'workers/tag':source,'workers/message':message,'workers/triggered_by':'version_upload'});
const prior=annotation(PREVIOUS_SOURCE,priorMessage), retained=annotation(RETAINED_SCRIPT_SOURCE,retainedMessage);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha=/^[0-9a-f]{40}$/;
const stable=v=>Array.isArray(v)?v.map(stable):v!==null&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const sorted=b=>[...b].sort((a,b)=>a.name.localeCompare(b.name));
const same=(a,b)=>isDeepStrictEqual(stable(a),stable(b));
const requireIdentity=ok=>{if(!ok)throw Error('photo_owner_scope_identity_conflict')};
export function assertObservedBaseline(digest){requireIdentity(digest===EXPECTED_INITIAL_DIGEST)}
export function verifyPhotoOwnerScopeIdentity({mode,settings,current,version,expectedDeployment,expectedVersion,approvedSource,releaseMessage,baseline}){
 requireIdentity(['before','predeploy','after','rollback'].includes(mode));
 requireIdentity(!!settings&&typeof settings==='object'&&!Array.isArray(settings)&&!!current&&!!version);
 const {annotations,...nonannotation}=settings;
 const bindings=version?.resources?.bindings;
 requireIdentity(Array.isArray(nonannotation.bindings)&&Array.isArray(bindings)&&bindings.length===nonannotation.bindings.length);
 requireIdentity(nonannotation.bindings.every(b=>typeof b?.name==='string')&&bindings.every(b=>typeof b?.name==='string'));
 requireIdentity(new Set(nonannotation.bindings.map(b=>b.name)).size===nonannotation.bindings.length&&new Set(bindings.map(b=>b.name)).size===bindings.length);
 requireIdentity(same(bindings.map(b=>b.name).sort(),nonannotation.bindings.map(b=>b.name).sort()));
 requireIdentity(uuid.test(current.id??'')&&current.versions?.length===1&&current.versions[0]?.percentage===100);
 const digest=createHash('sha256').update(JSON.stringify(stable({settings:{...nonannotation,bindings:sorted(nonannotation.bindings)},bindings:sorted(bindings)}))).digest('hex');
 if(mode==='before'||mode==='predeploy'){
  requireIdentity((mode==='before'?baseline===null:baseline===EXPECTED_INITIAL_DIGEST&&digest===baseline)&&current.id===PREVIOUS_DEPLOYMENT&&current.versions[0].version_id===PREVIOUS_VERSION&&version.id===PREVIOUS_VERSION);
  requireIdentity(same(annotations,retained)&&same(version.annotations,prior));
 }else{
  requireIdentity(typeof baseline==='string'&&/^[0-9a-f]{64}$/.test(baseline)&&digest===baseline);
  requireIdentity(sha.test(approvedSource??'')&&typeof releaseMessage==='string'&&new RegExp('^MCP catalogue rollout '+approvedSource+' run [0-9]+/1$').test(releaseMessage));
  requireIdentity(uuid.test(expectedDeployment??'')&&current.id===expectedDeployment);
  const next=annotation(approvedSource,releaseMessage);
  requireIdentity(same(annotations,next)); // rollback retains exact new upload metadata
  if(mode==='after')requireIdentity(uuid.test(expectedVersion??'')&&expectedVersion!==PREVIOUS_VERSION&&current.versions[0].version_id===expectedVersion&&version.id===expectedVersion&&same(version.annotations,next));
  else requireIdentity(current.versions[0].version_id===PREVIOUS_VERSION&&version.id===PREVIOUS_VERSION&&same(version.annotations,prior));
 }
 return digest;
}
