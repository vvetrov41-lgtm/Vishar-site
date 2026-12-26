// Owner-runtime composition. Not an issuer, review verifier, or public API.
// All provider evidence must come from the separately authenticated authority
// port, never a request body's context, flags, resource name or clock.
import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {admit,publishOwner,r2BindingStore} from './publish-core.mjs';

const hold=reason=>({status:'hold',reason});
const hex=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const sha=b=>createHash('sha256').update(b).digest('hex');

export function createWriterLedger(storage){
 const sql=storage.sql;
 sql.exec("CREATE TABLE IF NOT EXISTS writer_spent (source TEXT PRIMARY KEY NOT NULL, permit TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('spent','stored_verified')), digest TEXT) STRICT");
 return Object.freeze({
  reserve(gate,epoch){
   return storage.transactionSync(()=>{
    const result=sql.exec("INSERT INTO writer_spent(source,permit,epoch,status) VALUES (?,?,?,'spent') ON CONFLICT DO NOTHING RETURNING source",gate.prefix,gate.permitDigest,epoch).toArray();
    return result.length===1;
   });
  },
  settle(gate,result){
   return storage.transactionSync(()=>{
    const rows=sql.exec("UPDATE writer_spent SET status='stored_verified',digest=? WHERE source=? AND permit=? AND status='spent' RETURNING source",result.sha256,gate.prefix,gate.permitDigest).toArray();
    return rows.length===1;
   });
  }
 });
}

// Only an enrolled owner-controlled deployment may construct this port.
// The ledger is shared by the single named authority DO, not per invocation.
export function createAuthorityWriter({enrollment,binding,storage,readAuthority,clock=Date.now}){
 const cfg=structuredClone(enrollment);
 if(!cfg||cfg.active!==true||cfg.route!=='bridge-artifact-publisher-v1'||
    cfg.bucket!=='vishar-release-artifacts'||!hex(cfg.accountId,32)||
    !hex(cfg.issuerKeySha256,64)||!Number.isSafeInteger(cfg.epoch)||cfg.epoch<1||
    typeof readAuthority!=='function'||typeof clock!=='function')
  return Object.freeze({async write(){return hold('route_not_enrolled')}});
 const ledger=createWriterLedger(storage);
 const store=r2BindingStore({accountId:cfg.accountId,bucket:cfg.bucket,binding});
 return Object.freeze({
  async write(input){
   if(!input||!Buffer.isBuffer(input.permitBytes)||input.permitBytes.length<2||input.permitBytes.length>8192||
      !Buffer.isBuffer(input.signature)||input.signature.length!==64||
      !Buffer.isBuffer(input.archive)||input.archive.length<1||input.archive.length>262144)
    return hold('invalid_input');
   const bytes={permitBytes:Buffer.from(input.permitBytes),signature:Buffer.from(input.signature),archive:Buffer.from(input.archive)};
   const permitDigest=sha(bytes.permitBytes);
   let previous=-1,observed=-1;
   const time=()=>{
    const n=clock();
    if(!Number.isSafeInteger(n)||n<previous)throw Error('clock');
    previous=n;return n;
   };
   // Check all live observations against the independently enrolled key,
   // destination and epoch. Refuse loss, replay or rollback of observations.
   const observe=async request=>{
    const o=structuredClone(await readAuthority(request));
    const n=time();
    if(!o||o.permitDigest!==permitDigest||o.phase!==request.phase||o.nonce!==request.nonce||
       o.epoch!==cfg.epoch||!Number.isSafeInteger(o.observedAt)||o.observedAt<observed||
       o.observedAt>n||n-o.observedAt>5000||o.context?.issuerKeySha256!==cfg.issuerKeySha256||
       o.context?.accountId!==cfg.accountId||o.context?.bucket!==cfg.bucket||
       admit(bytes,o.context,n).status!=='eligible')throw Error('current authority unavailable');
    observed=o.observedAt;return o;
   };
   let gate;
   try{
    // publish owns both phase challenges. Its initial authenticated read
    // establishes context; the synchronous durable reservation follows
    // verification and precedes the first provider write.
    const result=await publishOwner(bytes,store,time,observe,(g,epoch)=>{
     gate=g;return ledger.reserve(g,epoch);
    });
    if(result.status!=='stored_verified')return result;
    if(!gate||!ledger.settle(gate,result))return hold('settlement_uncertain_spent');
    return result;
   }catch{return hold('publication_uncertain_spent');}
  }
 });
}
