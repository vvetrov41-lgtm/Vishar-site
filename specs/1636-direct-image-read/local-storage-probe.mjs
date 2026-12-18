// Run only against the disposable vishar-1636-isolated stack.
// Real local PostgREST + Storage HTTP, synthetic locally signed JWTs.
// No remote Supabase project or client data; no credential logging.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readPrivateMcpImage } from '../../workers/lib/mcp-private-image-read.js';
const dir=process.argv[2];
assert.match(dir || '',/^\/tmp\/vishar-1636-db\.[A-Za-z0-9]+$/);
assert.match(readFileSync(dir+'/supabase/config.toml','utf8'),/project_id = "vishar-1636-isolated"/);
const status=JSON.parse(execFileSync('supabase',['status','-o','json'],{cwd:dir,encoding:'utf8',stdio:['ignore','pipe','ignore']}));
assert.match(status.API_URL,/^http:\/\/(127\.0\.0\.1|localhost):58321$/);
const api=status.API_URL, key=status.ANON_KEY;
const db=(sql)=>execFileSync('docker',['exec','supabase_db_vishar-1636-isolated','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-Atc',sql],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
assert.equal(db('select count(*) from supabase_migrations.schema_migrations'),'465');
const uuid=(prefix,n)=>prefix+'1636000-0000-4000-8000-'+String(n).padStart(12,'0');
const a='a1111111-1111-4111-8111-111111111111', b='a2222222-2222-4222-8222-222222222222';
const user=uuid('f',1), reader=uuid('f',2), other=uuid('f',3), client=uuid('d',1);
function token(sub, clientId='oauth-image-synthetic'){
 const enc=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
 const h=enc({alg:'HS256',typ:'JWT'}), claims={sub,role:'authenticated',aud:'authenticated',exp:Math.floor(Date.now()/1000)+900};
 if(clientId!==null)claims.client_id=clientId;
 const payload=h+'.'+enc(claims);
 return payload+'.'+createHmac('sha256',status.JWT_SECRET).update(payload).digest('base64url');
}
const actor=token(user), readerJwt=token(reader), otherJwt=token(other);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const data=[
 ['message',uuid('c',1),uuid('e',1),'communication-media','artists/'+a+'/messages/'+uuid('e',1)+'.png'],
 ['message',uuid('c',2),uuid('e',2),'communication-media','artists/'+a+'/messages/'+uuid('e',2)+'.png'],
 ['message',uuid('c',3),uuid('e',3),'communication-media','artists/'+b+'/messages/'+uuid('e',3)+'.png'],
 ['enquiry',uuid('b',1),uuid('e',6),'crm-files','clients/'+client+'/enquiries/'+uuid('b',1)+'/references/'+uuid('e',6)+'.png'],
 ['enquiry',uuid('b',1),uuid('e',7),'crm-files','clients/'+client+'/enquiries/'+uuid('b',1)+'/references/'+uuid('e',7)+'.png'],
 ['project',uuid('b',3),uuid('e',8),'crm-files','clients/'+client+'/projects/'+uuid('b',3)+'/designs/'+uuid('e',8)+'.png']
];
let count=0;
function pass(name){count++; console.log('PASS',name);}
async function rpc(name,args,jwt){
 return fetch(api+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:key,authorization:'Bearer '+jwt,'content-type':'application/json'},body:JSON.stringify(args),redirect:'manual'});
}
async function selectArtist(id,jwt=actor){
 const r=await rpc('gpt_artist_context',{p_artist_id:id},jwt);
 assert.equal(r.status,200,'artist selection HTTP '+r.status);
 assert.equal((await r.json()).active_artist_id,id);
}
const resolverArgs=d=>({p_source:d[0],p_parent_id:d[1],p_image_id:d[2]});
const fetchLocal=(url,options)=>{
 const u=new URL(url);
 assert.equal(u.origin,'https://exampleproject.supabase.co');
 return fetch(api+u.pathname+u.search,options);
};
const read=(d,jwt=actor,fetcher=fetchLocal,maxBytes=1024)=>readPrivateMcpImage({
 supabaseUrl:'https://exampleproject.supabase.co',publishableKey:key,accessToken:jwt,
 source:d[0],parentId:d[1],imageId:d[2],maxBytes
},fetcher);
const deny=async(d,jwt=actor,fetcher=fetchLocal)=>assert.rejects(read(d,jwt,fetcher),e=>e.code==='image_unavailable');
const checkBytes=async(d,jwt=actor)=>{
 const v=await read(d,jwt); assert.equal(v.mimeType,'image/png');
 assert.deepEqual(Buffer.from(v.data,'base64'),png);
};
const updateCeiling=(field,on)=>{
 assert.ok(['can_manage_crm','can_manage_communications'].includes(field));
 db("update crm_private.gpt_action_clients set "+field+"="+String(on)+" where integration_key='vishar-unified-gpt'");
};
assert.equal(db("select has_function_privilege('anon','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE')::int || ':' || has_function_privilege('service_role','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE')::int || ':' || has_function_privilege('authenticated','public.gpt_resolve_private_image(text,uuid,uuid)','EXECUTE')::int"),'0:0:1');
pass('resolver grants: anonymous/service denied, actor enabled');
for(const d of data){
 const response=await fetch(api+'/storage/v1/object/'+d[3]+'/'+d[4],{method:'POST',headers:{apikey:status.SERVICE_ROLE_KEY,authorization:'Bearer '+status.SERVICE_ROLE_KEY,'content-type':'image/png','x-upsert':'false'},body:png,redirect:'manual'});
 assert.equal(response.status,200,'synthetic local upload HTTP '+response.status);
}
pass('six actual private Storage uploads');
await selectArtist(a); pass('dual manager selects first artist');
for(const [idx,label] of [[0,'WhatsApp'],[1,'Instagram'],[3,'enquiry'],[5,'project']]){
 await checkBytes(data[idx]);pass(label+' original exact bytes through actual HTTP adapter');
}
await deny(data[2]);pass('cross-artist denied even when actor holds both memberships');
await deny(['message',data[1][1],data[0][2]]);pass('wrong conversation denied');
await deny(['message',data[0][1],uuid('e',4)]);pass('unavailable media denied');
await deny(['message',data[0][1],uuid('e',5)]);pass('missing Storage object denied');
await deny(data[4]);pass('pending enquiry manifest denied even with existing bytes');
await deny(['project',data[5][1],data[3][2]]);pass('wrong source denied');
await deny(data[0],token(user,null));pass('ordinary authenticated token without OAuth client denied');
await deny(data[0],token(user,'wrong-oauth-client'));pass('unregistered OAuth client denied');
await deny(data[0],readerJwt);await deny(data[3],readerJwt);pass('read-only profile denied for communications and CRM');
await deny(data[0],otherJwt);pass('other-artist-only manager denied');
const raw=await fetch(api+'/storage/v1/object/authenticated/'+data[0][3]+'/'+data[0][4],{headers:{apikey:key,authorization:'Bearer '+otherJwt},redirect:'manual'});
assert.ok(raw.status>=400);pass('actual Storage RLS independently denies other artist');
await selectArtist(b);await checkBytes(data[2]);await deny(data[0]);pass('artist switch reverses scope');
await selectArtist(a);
updateCeiling('can_manage_communications',false);await deny(data[0]);await checkBytes(data[3]);updateCeiling('can_manage_communications',true);pass('communications ceiling independently enforced');
updateCeiling('can_manage_crm',false);await deny(data[3]);await checkBytes(data[0]);updateCeiling('can_manage_crm',true);pass('CRM ceiling independently enforced');
await assert.rejects(read(data[0],actor,fetchLocal,1),e=>e.code==='image_too_large');pass('explicit size cap before byte retrieval');
let switched=false;
await deny(data[0],actor,async(url,options)=>{
 const r=await fetchLocal(url,options);
 if(new URL(url).pathname.startsWith('/storage/v1/')&&!switched){switched=true;await selectArtist(b);}
 return r;
});
assert.ok(switched);pass('active artist changed after download, post-read recheck denies');
await selectArtist(a);
db("update public.artist_memberships set is_active=false where profile_id='"+user+"' and artist_id='"+a+"'");
await deny(data[0]);await deny(data[3]);pass('revoked membership blocks both sources, no automatic fallback');
console.log('PASS COUNT',count,'; exact image SHA256',createHash('sha256').update(png).digest('hex'));
