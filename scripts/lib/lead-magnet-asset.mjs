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
  'assets/lead-magnets/cover-up-email-day30-alien-full-before.jpg': [83619,'50e61d9ef24ecb6cfbecbbe633f28d55ac0797d7dc9f5ffa10b9f208bb7a1960'],
  'assets/lead-magnets/cover-up-email-day30-alien-full-healed.jpg': [84623,'b2d159b2ef1a4f85a9f8944f5569b47b13b4d9ee9cc0a41746c23eb4ae7b5066'],
  'assets/lead-magnets/cover-up-email-day30-alien-upper-before.jpg': [94260,'becb371e87d8d43fa83a4a57a9f1891c17d605026f30e902d8b629dc0ae3bffc'],
  'assets/lead-magnets/cover-up-email-day30-alien-upper-healed.jpg': [165030,'dcd1a4921c471c42f43702778564086b4bf540ebbcb3f7aa9cf3d74025098487'],
  'assets/lead-magnets/cover-up-email-day30-alien-forearm-before.jpg': [57099,'8532da9a7a9b817eaf34f9d4ee4a60b89f7c15735e02f925336def32b1f7af97'],
  'assets/lead-magnets/cover-up-email-day30-alien-forearm-healed.jpg': [173869,'725324865fc1676af4ff3de2f867b4b39bc51e7d49d6901cfdee4b2773c002f8'],
  'assets/lead-magnets/cover-up-email-alien-upper-before.jpg': [101731,'9417cda3bf980d70b02db204a4f3bd0ee3c3367331393256c26f761b8cb0c8ab'],
  'assets/lead-magnets/cover-up-email-alien-upper-fresh.jpg': [48845,'078507b83aacbfae01c5055001ddc37fb0c73b9b1f1deac2547f46af769def04'],
  'assets/lead-magnets/cover-up-email-alien-forearm-before.jpg': [52108,'b85ba9df90385d4292e438278194dbf03dd7014b279be4fccfec44a6d9becffa'],
  'assets/lead-magnets/cover-up-email-alien-forearm-fresh.jpg': [43258,'c25adc6e94b30906268af149aef92d58504b3bf5e292db73e750db9aeac05957'],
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
