import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConsentAssets,MODULES } from './build-measurement-consent-assets.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=await fs.mkdtemp(path.join(os.tmpdir(),'consent-assets-'));
try{
 await buildConsentAssets(root,out);
 const dir=path.join(out,'assets/js/measurement-consent');
 assert.deepEqual((await fs.readdir(dir)).sort(),MODULES.map(x=>x+'.js').sort());
 for(const name of MODULES){
  const source=await fs.readFile(path.join(dir,name+'.js'),'utf8');
  assert.ok(!/\.mjs['"]/.test(source));
 }
 assert.ok(!MODULES.includes('measurement-consent-handler'));
}finally{await fs.rm(out,{recursive:true,force:true})}
console.log('consent public asset graph passed');
