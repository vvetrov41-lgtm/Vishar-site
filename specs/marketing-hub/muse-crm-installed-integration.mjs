// Only the canonical CI local Supabase database. Never reads remote credentials.
// All fixture writes use a single psql session and are rolled back.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createHash,randomUUID} from 'node:crypto';
import {handleMuseM08Request} from '../../workers/routes/marketing-muse.mjs';

const proc=spawn('psql',['-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres','-X','-A','-t','-q','-v','ON_ERROR_STOP=1'],{
 env:{PATH:process.env.PATH,PGPASSWORD:'postgres',PGCONNECT_TIMEOUT:'5'},
 stdio:['pipe','pipe','pipe'],
});
let active,sequence=0,stderr='';
proc.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-4000);});
const output=createInterface({input:proc.stdout});
output.on('line',line=>{
 if(!active)return;
 if(line===active.marker){const {resolve,timer,lines}=active;active=null;clearTimeout(timer);resolve(lines);}
 else active.lines.push(line);
});
function failed(error){if(active){const {reject,timer}=active;active=null;clearTimeout(timer);reject(error);}}
proc.on('error',failed);proc.on('exit',code=>failed(Error('local psql exited '+code)));
function query(sql){
 assert(!active,'serial local transaction only');
 return new Promise((resolve,reject)=>{
  const marker='M08_DONE_'+(++sequence);
  const timer=setTimeout(()=>{failed(Error('local SQL timed out'));proc.kill();},12000);
  active={marker,lines:[],resolve,reject,timer};
  proc.stdin.write(sql+'\n\\echo '+marker+'\n');
 });
}
async function scalar(sql){const lines=await query(sql);assert.equal(lines.length,1);return lines[0];}
const text=value=>"convert_from(decode('"+Buffer.from(value).toString('base64')+"','base64'),'UTF8')";
const json=value=>text(JSON.stringify(value))+'::jsonb';
const now=Date.now(),day=86400000;
const date=days=>new Date(now-days*day).toISOString().slice(0,10);
const policy=(start,end)=>({account_ref:'wire',coverage:'all_distribution',definitions:{views:'views-v1'},
 period_start:date(start),period_end:date(end),period_end_at:date(end)+'T00:00:00.000Z',source_surface:'instagram_insights',timezone:'UTC'});
const prior=policy(16,9),next=policy(9,2);
const bound=Date.parse(date(17)+'T00:00:00.000Z'),expiry=now+3600000;
const principal={authenticated:true,provider:'muse',credentialId:'fixture-m08-credential'};
const provider='fixture-m08-'+randomUUID(),artist=randomUUID(),token='synthetic-m08-'+randomUUID();
const mapping={provider:'muse',artist_ref:'fixture-m08-artist',account_ref:'wire',storage_account:'storage',provider_account_id:provider,verified:true};
const config={principal,token_sha256:createHash('sha256').update(token).digest('hex'),accountMappings:[mapping],
 grants:[{provider:'muse',credentialId:principal.credentialId,enabled:true,revoked:false,authorization:'owner-approved',right:'m08:write',
 notBeforeMs:bound,expiresMs:expiry,artistRef:mapping.artist_ref,accountRef:'wire',providerAccountId:provider,bindingEpoch:1,policy:prior}],
 ownership:[{...mapping,active:true,binding_epoch:1,effective_from_ms:bound}]};
const batch=(p)=>({v:1,batch_id:'muse-batch-'+randomUUID(),account_ref:p.account_ref,period_start:p.period_start,period_end:p.period_end,
 timezone:p.timezone,source_surface:p.source_surface,coverage:p.coverage,observed_at:p.period_end_at,
 observations:[{metric:'views',definition_id:'views-v1',unit:'count',status:'observed',value:0,evidence_ref:'sha256:'+'a'.repeat(64),reason:null}]});
const first=batch(prior);
let calls=0,rpcFailure;
const fakeFetch=async(url,request)=>{
 try{
  assert.equal(new URL(url).origin,'https://synthetic-m08.supabase.co');
  assert.equal(request.method,'POST');assert.equal(request.headers.apikey,'sb_secret_SYNTHETIC_M08');
  assert(!request.body.includes(token),'external bearer never forwarded');
  const path=new URL(url).pathname;
  const rpc=path==='/rest/v1/rpc/service_muse_m08_admit'?'service_muse_m08_admit':
    path==='/rest/v1/rpc/service_muse_m08_reconcile'?'service_muse_m08_reconcile':null;
  assert(rpc);calls++;
  const args=JSON.parse(request.body);
  const common=[text(args.p_credential_id),json(args.p_expected_binding),json(args.p_batch)];
  if(rpc.endsWith('_admit'))common.push(json(args.p_expected_policy));
  const body=JSON.parse(await scalar('set local role service_role; select public.'+rpc+'('+common.join(',')+'); reset role;'));
  return Response.json(body);
 }catch(e){rpcFailure=e;throw Error('fixture SQL failed');}
};
async function send(mode,input,status,extra={}){
 const env={MUSE_M08_RECEIVE_ENABLED:'true',MUSE_M08_BINDING:JSON.stringify(config),PUBLIC_WRITE_RATE_LIMIT:{limit:async()=>({success:true})},
  SUPABASE_URL:'https://synthetic-m08.supabase.co',SUPABASE_SECRET_KEY:'sb_secret_SYNTHETIC_M08',...extra};
 const req=new Request('https://synthetic.example/internal/marketing-muse/v1/'+mode,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input)});
 const res=await handleMuseM08Request(req,env,{fetchImpl:fakeFetch});
 if(rpcFailure)throw rpcFailure;
 assert.equal(res.status,status);
 return res.json();
}
try{
 await query('begin; set local statement_timeout=8000;');
 assert.equal(await scalar("select current_database()||':'||current_user;"),'postgres:postgres');
 await query("insert into public.artists(id,slug,display_name,is_active) values ('"+artist+"','fixture-m08-"+artist.slice(0,8)+"','Synthetic M08 fixture',true);");
 await query("insert into crm_private.muse_m08_authority(provider_account_id,credential_id,artist_id,artist_ref,wire_account,storage_account,binding_epoch,effective_from_ms,not_before,expires_at,approved,revoked,policy) values ("+
 [text(provider),text(principal.credentialId),"'"+artist+"'::uuid",text(mapping.artist_ref),"'wire'","'storage'",1,bound,"to_timestamp("+bound+"/1000.0)","to_timestamp("+expiry+"/1000.0)",true,false,json(prior)].join(',')+");");
 assert.equal(await scalar("select has_function_privilege('anon','public.service_muse_m08_admit(text,jsonb,jsonb,jsonb)','execute')::int||':'||has_function_privilege('authenticated','public.service_muse_m08_reconcile(text,jsonb,jsonb)','execute')::int||':'||has_table_privilege('service_role','crm_private.muse_m08_authority','insert')::int;"),'0:0:0');
 await send('admit',first,404,{MUSE_M08_RECEIVE_ENABLED:'false'});assert.equal(calls,0);
 const created=await send('admit',first,201);assert.match(created.receipt_id,/^[0-9a-f-]{36}$/);
 assert.deepEqual(await send('admit',first,200),created);
 await send('admit',{...first,batch_id:'muse-batch-'+randomUUID()},409);
 await query('update crm_private.muse_m08_authority set policy='+json(next)+' where provider_account_id='+text(provider)+';');
 config.grants[0].policy=next;
 const before=calls;await send('admit',first,422);assert.equal(calls,before);
 assert.deepEqual(await send('reconcile',first,200),created);
 await send('reconcile',{...first,observations:[{...first.observations[0],value:1}]},404);
 await query('savepoint revoke_fixture; update crm_private.muse_m08_authority set revoked=true where provider_account_id='+text(provider)+';');
 await send('reconcile',first,404);
 await query('rollback to savepoint revoke_fixture;');
 assert.deepEqual(await send('reconcile',first,200),created);
 await query('update crm_private.muse_m08_authority set binding_epoch=2,effective_from_ms='+(bound+1)+' where provider_account_id='+text(provider)+';');
 await send('reconcile',first,404);
 assert.equal(await scalar('select count(*)::text from crm_private.muse_m08_receipt where provider_account_id='+text(provider)+';'),'1');
 assert.equal(await scalar('select count(*)::text from crm_private.muse_m08_fact f join crm_private.muse_m08_receipt r using(receipt_id) where r.provider_account_id='+text(provider)+';'),'1');
 await query('rollback;');
 console.log('M08 installed Worker/RPC/SQL integration passed: disabled, exact replay, overlap, weekly rollover, altered replay, revoke/rollback, epoch and one durable receipt/fact.');
}catch(error){
 console.error(error.message,stderr?'(local psql reported an error)':'');process.exitCode=1;
}finally{
 proc.stdin.end('\\q\n');
 const timer=setTimeout(()=>proc.kill(),2000);timer.unref();
}
