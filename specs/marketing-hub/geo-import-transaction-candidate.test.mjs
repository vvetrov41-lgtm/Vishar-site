import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {importGeoCandidate} from '../../workers/lib/marketing-geo-transaction-candidate.mjs';
import {geoDigest} from '../../workers/lib/marketing-geo-import.mjs';
const base=JSON.parse(readFileSync(new URL('../../scripts/fixtures/geo-hub-export-v1.synthetic.json',import.meta.url)));
const correction=JSON.parse(readFileSync(new URL('../../scripts/fixtures/geo-hub-export-v1.correction.json',import.meta.url)));
const actorId='11111111-1111-4111-8111-111111111111',artistId='22222222-2222-4222-8222-222222222222';
let generation=0, entries=[], commits=0, rejectCommit=false;
const rpc=async(name,p)=>{
  assert.equal(p.p_actor,actorId);assert.equal(p.p_artist,artistId);
  if(name==='marketing_geo_snapshot_candidate'){
    assert.equal(p.p_property,base.property);assert.equal(p.p_project,base.profile);
    if(JSON.stringify(p.p_domains)!==JSON.stringify(base.records[0].domains))throw Error('not_admitted');
    return {property:base.property,project:base.profile,artist_id:artistId,domains:base.records[0].domains,generation:String(generation),entries:structuredClone(entries)};
  }
  assert.equal(name,'marketing_geo_commit_candidate');commits++;
  if(rejectCommit)throw Error('stale_snapshot');
  assert.equal(p.p_generation,String(generation));
  const added=p.p_entries.length-entries.length;
  const replaced=p.p_entries.filter(e=>e.replaced_by && !entries.find(old=>old.record.run_id===e.record.run_id)?.replaced_by).length;
  entries=structuredClone(p.p_entries);if(added||replaced)generation++;
  return {property:p.p_property,generation_before:p.p_generation,generation:String(generation),added_rows:added,superseded_rows:replaced};
};
const invoke=d=>importGeoCandidate(JSON.stringify(d),{actorId,artistId,rpc,now:()=>Date.parse('2026-12-27T12:00:00Z')});
assert.deepEqual(await invoke(base),{added:1,same:0,replaced:0,property:base.property,generation:'1'});
assert.deepEqual(await invoke(base),{added:0,same:1,replaced:0,property:base.property,generation:'1'});
assert.equal(generation,1);
assert.deepEqual(await invoke(correction),{added:0,same:0,replaced:1,property:base.property,generation:'2'});
assert.equal(entries.length,2);assert.equal(generation,2);
const foreign=structuredClone(base);foreign.records[0].domains=['wrong.example.org'];foreign.records[0].digest=await geoDigest(foreign.records[0]);foreign.digest=await geoDigest(foreign);
let before=commits;await assert.rejects(invoke(foreign),/not_admitted/);assert.equal(commits,before);
rejectCommit=true;await assert.rejects(invoke(correction),/stale_snapshot/);assert.equal(commits,before+1);
assert.equal(entries.length,2);console.log('PASS candidate adapter: validated admission, replay/correction, wrong domains before commit, stale no retry (mock RPC only)');
