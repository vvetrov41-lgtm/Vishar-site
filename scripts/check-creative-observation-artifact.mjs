import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Check compiled JavaScript only, not source maps or source files.
const markers=['Only recorded observations are shown.', 'Approved operation readback'];
export function verifyCreativeObservationArtifact(root,expected){
  if(!['true','false'].includes(expected))throw Error('Invalid creative observation build state');
  const assets=path.join(root,'assets');
  const scripts=fs.readdirSync(assets,{withFileTypes:true}).filter(e=>e.isFile()&&e.name.endsWith('.js'));
  if(!scripts.length)throw Error('CRM JavaScript artifacts missing');
  const found=new Set();
  for(const file of scripts){
    const source=fs.readFileSync(path.join(assets,file.name),'utf8');
    for(const marker of markers)if(source.includes(marker))found.add(marker);
  }
  if(expected==='true'&&found.size!==markers.length||expected==='false'&&found.size!==0)
    throw Error('Creative observation artifact does not match protected build state');
  return expected;
}
function selfTest(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'creative-history-artifact-'));
 try{
  fs.mkdirSync(path.join(root,'assets'));
  const js=path.join(root,'assets','fixture.js');
  fs.writeFileSync(js,'const unrelated = true;');
  fs.writeFileSync(js+'.map',markers.join(' '));
  assert.equal(verifyCreativeObservationArtifact(root,'false'),'false');
  assert.throws(()=>verifyCreativeObservationArtifact(root,'true'));
  assert.throws(()=>verifyCreativeObservationArtifact(root,'yes'));
  fs.writeFileSync(js,markers[0]);
  assert.throws(()=>verifyCreativeObservationArtifact(root,'false'));
  assert.throws(()=>verifyCreativeObservationArtifact(root,'true'));
  fs.writeFileSync(js,markers.join(' '));
  assert.equal(verifyCreativeObservationArtifact(root,'true'),'true');
  assert.throws(()=>verifyCreativeObservationArtifact(root,'false'));
  console.log('Creative observation artifact state verification passed');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv[2]==='--self-test')selfTest();
 else console.log('Creative observation artifact matches '+verifyCreativeObservationArtifact(process.argv[2],process.argv[3]));
}
