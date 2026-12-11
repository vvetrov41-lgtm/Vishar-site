// Bounded single-member ZIP envelope verification. No extraction or network.
// Accept only a deliberately narrow non-ZIP64 profile; provider compatibility
// must be confirmed separately against the actual private upload action.
import {createHash} from 'node:crypto';
import {crc32,inflateRawSync} from 'node:zlib';
import {verifyProofArchive} from './verify-proof-archive.mjs';

const MAX=256*1024, ZIP_MAX=MAX+4096;
const NAME=Buffer.from('bridge-prebuilt-proof.tar.gz');
const hash=b=>createHash('sha256').update(b).digest('hex');
const hold=reason=>({status:'hold',reason,authorized:false,producerVerified:false});
const validDigest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)&&/[1-9a-f]/.test(v);
const bounded=(v,n)=>Number.isSafeInteger(v)&&v>0&&v<=n;

function member(zip){
  const end=zip.length-22;
  if(end<0||zip.readUInt32LE(end)!==0x06054b50||
     zip.readUInt16LE(end+4)!==0||zip.readUInt16LE(end+6)!==0||
     zip.readUInt16LE(end+8)!==1||zip.readUInt16LE(end+10)!==1||
     zip.readUInt16LE(end+20)!==0)throw Error('end');
  const cd=zip.readUInt32LE(end+16),cdSize=zip.readUInt32LE(end+12);
  if(cd<30+NAME.length||cdSize!==46+NAME.length||cd+cdSize!==end||
     zip.readUInt32LE(cd)!==0x02014b50)throw Error('central');
  const version=zip.readUInt16LE(cd+6),flags=zip.readUInt16LE(cd+8),method=zip.readUInt16LE(cd+10);
  const crc=zip.readUInt32LE(cd+16),compressed=zip.readUInt32LE(cd+20),size=zip.readUInt32LE(cd+24);
  if(version>20||(flags&~0x808)!==0||![0,8].includes(method)||
     !bounded(compressed,MAX)||!bounded(size,MAX)||
     zip.readUInt16LE(cd+28)!==NAME.length||zip.readUInt16LE(cd+30)!==0||
     zip.readUInt16LE(cd+32)!==0||zip.readUInt16LE(cd+34)!==0||
     zip.readUInt32LE(cd+42)!==0||!zip.subarray(cd+46,end).equals(NAME))throw Error('metadata');
  // DOS directory bit and non-regular Unix file types (symlinks, devices).
  const attr=zip.readUInt32LE(cd+38),kind=(attr>>>16)&0xf000;
  if((attr&0x10)!==0||(kind!==0&&kind!==0x8000))throw Error('file type');
  if(zip.readUInt32LE(0)!==0x04034b50||zip.readUInt16LE(4)!==version||
     zip.readUInt16LE(6)!==flags||zip.readUInt16LE(8)!==method||
     zip.readUInt16LE(26)!==NAME.length||zip.readUInt16LE(28)!==0||
     !zip.subarray(30,30+NAME.length).equals(NAME))throw Error('local');
  const begin=30+NAME.length,stop=begin+compressed;
  if(stop>cd)throw Error('length');
  const local=[zip.readUInt32LE(14),zip.readUInt32LE(18),zip.readUInt32LE(22)];
  if(flags&8){
    if(!local.every(x=>x===0)||stop+16!==cd||zip.readUInt32LE(stop)!==0x08074b50||
       zip.readUInt32LE(stop+4)!==crc||zip.readUInt32LE(stop+8)!==compressed||
       zip.readUInt32LE(stop+12)!==size)throw Error('descriptor');
  }else if(stop!==cd||local[0]!==crc||local[1]!==compressed||local[2]!==size)throw Error('local sizes');
  const bytes=zip.subarray(begin,stop);
  let tar;
  if(method===0){if(compressed!==size)throw Error('stored size');tar=bytes;}
  else{
    const result=inflateRawSync(bytes,{maxOutputLength:MAX,info:true});
    if(result.engine.bytesWritten!==compressed)throw Error('trailing deflate');
    tar=result.buffer;
  }
  if(tar.length!==size||crc32(tar)!==crc)throw Error('CRC or length');
  return tar;
}

export function verifyProofZip(zip,expected){
  try{
    if(!Buffer.isBuffer(zip)||!bounded(zip.length,ZIP_MAX)||
       !expected||!validDigest(expected.zipSha256)||!bounded(expected.zipBytes,ZIP_MAX))
      return hold('invalid_zip_expectation');
    const snapshot=Buffer.from(zip);
    if(snapshot.length!==expected.zipBytes||hash(snapshot)!==expected.zipSha256)return hold('zip_digest_or_size');
    const result=verifyProofArchive(member(snapshot),expected.proof);
    if(result.status!=='archive_bytes_match')return hold('inner_'+result.reason);
    return {...result,status:'zip_and_archive_bytes_match',zipSha256:expected.zipSha256,zipBytes:snapshot.length};
  }catch{return hold('invalid_zip');}
}
