import { promises as fs } from 'node:fs';
import path from 'node:path';

// Explicit browser-only graph; never copy the entire lib directory.
export const MODULES = Object.freeze([
 'measurement-consent',
 'measurement-consent-coordinator',
 'measurement-consent-worker-journal',
 'measurement-consent-port',
 'measurement-consent-worker',
 'measurement-consent-worker-entry',
 'measurement-consent-bridge',
 'measurement-consent-bridge-entry',
 'measurement-consent-booking-client',
]);
export async function buildConsentAssets(root,out) {
 const target=path.join(out,'assets/js/measurement-consent');
 await fs.mkdir(target,{recursive:true});
 for(const name of MODULES){
  const source=await fs.readFile(path.join(root,'lib',name+'.mjs'),'utf8');
  const converted=source.replace(/(from\s+|import\s+)['"]\.\/([a-z-]+)\.mjs['"]/g,(_,prefix,dependency)=>{
   if(!MODULES.includes(dependency))throw Error('Unexpected consent dependency: '+dependency);
   return prefix+"'./"+dependency+".js'";
  });
  if(/\.mjs['"]/.test(converted))throw Error('Unconverted consent module reference');
  await fs.writeFile(path.join(target,name+'.js'),converted);
 }
}
