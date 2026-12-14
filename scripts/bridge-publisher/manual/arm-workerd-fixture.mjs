// LOCAL SYNTHETIC TEST ONLY. Never deploy: fixture endpoints are unauthenticated.
import { DurableObject } from "cloudflare:workers";
const now=1700000000000;
const source={repoId:"123",sha:"a".repeat(40),tree:"b".repeat(40),workflowSha:"a".repeat(40),runId:"42",jobId:"43",attempt:"1"};
const publisher={repoId:"321",ref:"refs/heads/release/bridge-publisher",workflowSha:"d".repeat(40),runId:"100",jobId:"101",attempt:"1"};
const archive=new TextEncoder().encode("synthetic ARM workerd fixture");
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
const tuple=JSON.stringify(["bridge-artifact-publisher-v1",source.repoId,source.sha,source.runId,source.attempt]);
export class Fixture extends DurableObject {
 constructor(ctx,env){super(ctx,env);this.sql=ctx.storage.sql;
  ctx.blockConcurrencyWhile(async()=>{this.sql.exec("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL, active INTEGER NOT NULL)");this.sql.exec("INSERT OR IGNORE INTO state VALUES(1,1,1)");this.sql.exec("CREATE TABLE IF NOT EXISTS reservation (source TEXT PRIMARY KEY, epoch INTEGER NOT NULL)");});
 }
 state(){return this.sql.exec("SELECT epoch, active FROM state WHERE id=1").one();}
 count(){return this.sql.exec("SELECT COUNT(*) n FROM reservation").one().n;}
 reserve(){return this.ctx.storage.transactionSync(()=>{const s=this.state();if(s.active!==1)return {status:"hold"};const rows=this.sql.exec("INSERT OR IGNORE INTO reservation VALUES (?,?) RETURNING epoch",tuple,s.epoch).toArray();return rows.length===1?{status:"reserved",epoch:s.epoch}:{status:"hold"};});}
 revoke(){this.sql.exec("UPDATE state SET active=0,epoch=epoch+1 WHERE id=1");return this.state();}
 rotate(){this.sql.exec("UPDATE state SET active=1,epoch=epoch+1 WHERE id=1");return this.state();}
 async issue(mode){
  const r=this.reserve();if(r.status!=="reserved")return r;
  if(mode==="revoke-before-sign")this.revoke();
  if(mode==="lost-before-sign")return {status:"hold"};
  if(this.state().active!==1||this.state().epoch!==r.epoch)return {status:"hold"};
  const key=await crypto.subtle.generateKey("Ed25519",false,["sign","verify"]);
  const digest=hex(await crypto.subtle.digest("SHA-256",archive));
  const bytes=new TextEncoder().encode(JSON.stringify({v:1,route:"bridge-artifact-publisher-v1",bucket:"vishar-release-artifacts",accountId:"e".repeat(32),source,publisher,archiveSha256:digest,archiveBytes:archive.length,issuedAt:now,expiresAt:now+120000}));
  const signature=await crypto.subtle.sign("Ed25519",key.privateKey,bytes);
  const spki=Array.from(new Uint8Array(await crypto.subtle.exportKey("spki",key.publicKey)));
  if(mode==="revoke-after-sign")this.revoke();
  if(this.state().active!==1||this.state().epoch!==r.epoch||mode==="lost-after-sign")return {status:"hold"};
  return {status:"synthetic_only",permitBytes:Array.from(bytes),signature:Array.from(new Uint8Array(signature)),archive:Array.from(archive),spki};
 }
}
const cases=new Set(["race","lost","before","after","lostafter","inactive"]);
export default {async fetch(req,env){
 const u=new URL(req.url);const [_,c,op]=u.pathname.split("/");
 if(req.method!=="POST"||!cases.has(c)||u.search||u.pathname!=="/"+c+"/"+op)return new Response(null,{status:404});
 const s=env.AUTH.getByName(c);
 if(op==="issue")return Response.json(await s.issue("normal"));
 if(op==="lost")return Response.json(await s.issue("lost-before-sign"));
 if(op==="lostafter")return Response.json(await s.issue("lost-after-sign"));
 if(op==="before")return Response.json(await s.issue("revoke-before-sign"));
 if(op==="after")return Response.json(await s.issue("revoke-after-sign"));
 if(op==="revoke")return Response.json(await s.revoke());
 if(op==="rotate")return Response.json(await s.rotate());
 if(op==="count")return Response.json(await s.count());
 return new Response(null,{status:404});
}};