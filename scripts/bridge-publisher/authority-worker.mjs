// Dormant owner-controlled host. No public endpoint and no registration.
// The one named Durable Object is the durable writer boundary. Its caller
// must be an independently admitted internal service, not an agent runner.
import {DurableObject} from 'cloudflare:workers';
import {Buffer} from 'node:buffer';
import {createAuthorityWriter} from './authority-writer.mjs';

export class ArmAuthority extends DurableObject {
 #writer=null;
 constructor(ctx,env){
  super(ctx,env);
  // Do not allow an unconfigured or partially configured deployment to write.
  // The actual authenticated evidence/issuer binding is not yet enrolled.
  if(env.ARM_ROUTE_ACTIVE==='true'&&env.ARM_AUTHORITY&&
     ctx.id.toString()===env.ARM_AUTHORITY.idFromName('bridge-artifact-publisher-v1').toString()&&
     env.ARM_EVIDENCE&&
     typeof env.ARM_EVIDENCE.observePublication==='function'&&
     env.ARM_ARCHIVE){
   this.#writer=createAuthorityWriter({
    enrollment:{active:true,route:'bridge-artifact-publisher-v1',bucket:'vishar-release-artifacts',
      accountId:env.ARM_ACCOUNT_ID,issuerKeySha256:env.ARM_ISSUER_KEY_SHA256,epoch:Number(env.ARM_EPOCH)},
    binding:env.ARM_ARCHIVE,storage:ctx.storage,
    readAuthority:req=>env.ARM_EVIDENCE.observePublication(req)
   });
  }
 }
 // No exported HTTP or public RPC proxy. Deployment composition must pin
 // exactly one DO instance and verify the caller's internal service identity.
 async write(input){
  if(!this.#writer)return {status:'hold',reason:'route_not_enrolled'};
  if(!(input?.permitBytes instanceof Uint8Array)||input.permitBytes.byteLength>8192||
     !(input.signature instanceof Uint8Array)||input.signature.byteLength!==64||
     !(input.archive instanceof Uint8Array)||input.archive.byteLength<1||input.archive.byteLength>262144)
   return {status:'hold',reason:'invalid_input'};
  return this.#writer.write({permitBytes:Buffer.from(input.permitBytes),signature:Buffer.from(input.signature),archive:Buffer.from(input.archive)});
 }
 async fetch(){return new Response(null,{status:404});}
}

export default {async fetch(){return new Response(null,{status:404});}};
