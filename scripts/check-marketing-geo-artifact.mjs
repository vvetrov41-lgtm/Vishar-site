import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Check executable JS, not source/maps. Internal read may be admitted; import
// UI must remain absent in this release, irrespective of the read setting.
const READ=['No admitted GEO properties.','No saved measurements in this period. This is not zero visibility.'];
const IMPORT=['Aggregate GEO export file','Import selected file'];
export function verifyMarketingGeoArtifact(root,expected){
  assert.ok(expected==='true'||expected==='false','Invalid GEO read admission');
  const dir=join(root,'assets');
  const files=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&f.name.endsWith('.js'));
  assert.ok(files.length,'CRM JS artifacts missing');
  const found=new Set();
  for(const f of files){const source=readFileSync(join(dir,f.name),'utf8');for(const marker of [...READ,...IMPORT])if(source.includes(marker))found.add(marker);}
  assert.ok(READ.every(m=>found.has(m)===(expected==='true')),'Compiled GEO read does not match internal admission');
  assert.ok(IMPORT.every(m=>!found.has(m)),'GEO import UI is not approved');
  return expected;
}
function selfTest(){
  const root=mkdtempSync(join(tmpdir(),'geo-artifact-'));
  try{mkdirSync(join(root,'assets'));const f=join(root,'assets','fixture.js');
    writeFileSync(f,'const other=true;');writeFileSync(f+'.map',[...READ,...IMPORT].join(' '));
    assert.equal(verifyMarketingGeoArtifact(root,'false'),'false');assert.throws(()=>verifyMarketingGeoArtifact(root,'true'));
    writeFileSync(f,READ.join(' '));assert.equal(verifyMarketingGeoArtifact(root,'true'),'true');assert.throws(()=>verifyMarketingGeoArtifact(root,'false'));
    writeFileSync(f,[...READ,...IMPORT].join(' '));assert.throws(()=>verifyMarketingGeoArtifact(root,'true'));
  }finally{rmSync(root,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==='--self-test')selfTest();else console.log('GEO compiled read '+verifyMarketingGeoArtifact(process.argv[2],process.argv[3])+'; import UI absent');
}
