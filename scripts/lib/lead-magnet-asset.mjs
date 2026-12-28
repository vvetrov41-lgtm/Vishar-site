import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
export const GUIDE_PDF_PATH='assets/lead-magnets/cover-up-guide-v7.pdf';
const SOURCE='source-assets/lead-magnets/Vladimir_Vishar_The_Art_of_Tattoo_Cover_Ups_v7.pdf';
export async function readGuidePdf(root, built=false) {
  const bytes=await fs.readFile(path.join(root,built?GUIDE_PDF_PATH:SOURCE));
  if(bytes.length!==4182928||createHash('sha256').update(bytes).digest('hex')!=='97415c63539508270d81ffb90fe637bb1495678cf724b7a24cb2ebd8ae76e59b')throw Error('Guide PDF checksum mismatch');
  return bytes;
}

const REWORK_ASSETS=Object.freeze({
  'assets/lead-magnets/cover-up-email-sleeve-before.jpg': [130367,'30ce5fbe746de3865f862f7f5f215970dbe13d0a0d4b7c027bd15ca921facc80'],
  'assets/lead-magnets/cover-up-email-sleeve-healed.jpg': [132243,'0677ca5443462b89ae80bebac76ad0f183fc0a82446294b6f7219f577e6b213a'],
  'assets/lead-magnets/tattoo-rework-guide-v3.pdf': [3917860,'d3302e7e2ddda7f3540c4ee9b3cf8fffa66d8325b11596c774759c9f337903e3'],
  'assets/lead-magnets/cover-up-email-dark-ink.jpg': [194237,'866ea5bd0f621fc82080a75a1d2eb51e1b0aaf47f49113526a9c2f00801b2a22'],
  'assets/lead-magnets/cover-up-email-warrior-after.jpg': [115515,'4865b1912c81e5223076ccbcb23cfb7f7a2318d13504a366881a8ac341d84ff5'],
  'assets/lead-magnets/cover-up-email-warrior-before.jpg': [137892,'2a4631f5b89317307235f3e618d33bafc4916d82bb6b3e651dd01812c3c2ad33'],
});
export const REWORK_ASSET_PATHS=Object.freeze(Object.keys(REWORK_ASSETS));
export async function readReworkAsset(root,file,built=false){
  if(!Object.hasOwn(REWORK_ASSETS,file))throw Error('Unknown rework asset');
  const bytes=await fs.readFile(path.join(root,built?file:'source-assets/lead-magnets/'+path.basename(file)));
  const [size,digest]=REWORK_ASSETS[file];
  if(bytes.length!==size||createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Rework asset checksum mismatch: '+file);
  return bytes;
}
