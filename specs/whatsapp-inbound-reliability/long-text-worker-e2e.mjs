// Offline signed webhook + actual installed RPC, synthetic messages only.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {handleWhatsappWebhook} from '../../workers/lib/whatsapp-webhook.js';
const [container,phase]=process.argv.slice(2);
assert.match(container,/^wa-receipt-real-[0-9]+$/);
assert.ok(['before','after'].includes(phase));
const artistId='a1111111-1111-4111-8111-111111111111',wabaId='200000000001',phoneNumberId='100000000001',secret='synthetic-long-e2e';
const env={WHATSAPP_VLADIMIR_ARTIST_ID:artistId,ARTIST_WHATSAPP_VLADIMIR_HPRODUCTION:JSON.stringify({wabaId,phoneNumberId,appSecret:secret})};
function sql(input){
 return execFileSync('docker',['exec','-i',container,'psql','-X','-h','/tmp','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-Atq'],
 {input,encoding:'utf8',maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']}).trim();
}
const literal=s=>"convert_from(decode('"+Buffer.from(s).toString('hex')+"','hex'),'UTF8')";
const body='  ### Synthetic design brief\n'+('**Contrast:** dark and light. Reference: https://example.invalid/design 😀\n').repeat(120)+'  ';
assert.ok(Array.from(body).length>4096);
const id='wamid.SYNTHETICLONGSIGNED01',shortId='wamid.SYNTHETICLONGSIGNED02';
function request(key=secret){
 const messages=[{from:'447700910080',id,timestamp:'1786777200',type:'text',text:{body}},
 {from:'447700910080',id:shortId,timestamp:'1786777201',type:'text',text:{body:'synthetic sibling'}}];
 const raw=JSON.stringify({object:'whatsapp_business_account',entry:[{id:wabaId,changes:[{field:'messages',value:{metadata:{phone_number_id:phoneNumberId},messages}}]}]});
 return new Request('https://example.invalid/webhook',{method:'POST',headers:{'content-type':'application/json','x-hub-signature-256':'sha256='+createHmac('sha256',key).update(raw).digest('hex')},body:raw});
}
let calls=0;
const db={async rpc(name,args){
 assert.equal(name,'record_whatsapp_inbound_message');calls++;
 const vals=[args.p_artist_id,args.p_integration_key,args.p_contact_wa_id,args.p_provider_message_id,args.p_provider_timestamp,args.p_message_type,args.p_body];
 return JSON.parse(sql("set request.jwt.claims='{\"role\":\"service_role\"}';set role service_role;select public.record_whatsapp_inbound_message("+vals.map((s,i)=>literal(s)+(i===0?'::uuid':i===4?'::timestamptz':'')).join(',')+")::text;"));
}};
function check(ok,label){assert.ok(ok,label);console.log('PASS long signed e2e: '+label);}
const count=x=>Number(sql("select count(*) from public.communication_messages where provider_message_id="+literal(x)));
if(phase==='before'){
 sql("insert into public.artist_integrations(artist_id,integration_type,provider,integration_key,configuration,is_enabled) values('"+artistId+"','whatsapp','meta_cloud_api','vladimir-production','{}',true)");
 check((await handleWhatsappWebhook(request(),env,db)).status===503,'old real RPC rejection is not acknowledged');
 check(count(id)===0&&count(shortId)===1,'old RPC stores sibling but not rejected long body');
}else{
 check((await handleWhatsappWebhook(request('wrong-key'),env,db)).status===401&&calls===0,'invalid signature never reaches RPC');
 check((await handleWhatsappWebhook(request(),env,db)).status===200,'same signed event retry succeeds with extended DB');
 check(count(id)===1&&count(shortId)===1,'exactly one canonical row per provider event');
 const saved=sql("select encode(convert_to(body,'UTF8'),'hex') from public.communication_messages where provider_message_id="+literal(id));
 check(saved===Buffer.from(body).toString('hex'),'canonical full content matches bytes including Markdown and whitespace');
 const legacy=sql("select encode(convert_to(body,'UTF8'),'hex') from public.whatsapp_messages where provider_message_id="+literal(id));
 check(legacy===saved,'legacy WhatsApp readback matches complete canonical bytes');
 check((await handleWhatsappWebhook(request(),env,db)).status===200&&count(id)===1&&count(shortId)===1,'redelivery does not duplicate either message');
}
