import assert from 'node:assert/strict';
import { bindingNameFor } from '../../workers/lib/provider-routing.js';
import { __testing as proposal } from '../../workers/lib/whatsapp-reviewed-proposals.js';
import { readBindingEvidence,bindingEvidenceMatches } from './binding-evidence.mjs';
const a='a1111111-1111-4111-8111-111111111111';
const route={artist_id:a,kind:'whatsapp_message',integration_type:'whatsapp',provider:'meta_cloud_api',integration_key:'synthetic-route'};
const name='booking_card_tattoo_cash_pair_v5';
const target={artist_id:a,integration_key:route.integration_key,template_name:name,kind:'booking_tattoo_cash_pair_v5',
 template_language:'en_GB',arrival_guide_url:'https://vishartattoo.com/arrival/0123456789abcdef0123456789abcdef/',preparation_guide_url:'https://vishartattoo.com/faq/'};
const credentials={wabaId:'10001',phoneNumberId:'10002',credentialGeneration:'11111111-1111-4111-8111-111111111111',
 accessToken:'synthetic-only-access-token-1234567890'};
const env=(c=credentials)=>({[bindingNameFor('whatsapp',route.integration_key)]:JSON.stringify(c)});
const provider={...proposal.definition(target),id:'10003',status:'APPROVED'};
const now=Date.parse('2026-12-11T18:00:00Z');
let checks=0;
const mock=(phones={data:[{id:'10002'}]},templates={data:[provider]},status=200)=>{
 const calls=[];
 return {calls,fetch:async(url,init)=>{
   const u=new URL(url);calls.push(u.pathname);
   assert.equal(u.origin,'https://graph.facebook.com');
   assert.equal(init.method,'GET');assert.equal(init.redirect,'manual');
   assert.equal(init.headers.Authorization,'Bearer '+credentials.accessToken);
   assert.ok(u.pathname.includes('/10001/'));
   assert.ok(!url.includes(credentials.accessToken));
   return Response.json(u.pathname.endsWith('/phone_numbers')?phones:templates,{status});
 }};
};
const ok=mock();
const evidence=await readBindingEvidence(env(),route,target,ok.fetch,now);
assert.equal(ok.calls.length,2);
assert.equal(evidence.providerTemplateId,'10003');
assert.equal(evidence.wabaId,'10001');
assert.equal(evidence.phoneNumberId,'10002');
assert.ok(!JSON.stringify(evidence).includes(credentials.accessToken));
checks++;
const message={templateName:name,language:'en_GB'};
const approved={...evidence,authorityEpoch:'1',evidenceRevision:'33333333-3333-4333-8333-333333333333',status:'APPROVED',lastFailureCode:null},opt={...evidence,authorityEpoch:'1',enabled:true};
assert.equal(bindingEvidenceMatches(env(),route,message,approved,opt,now),true);checks++;
for(const c of [
 {...credentials,wabaId:'20001'},{...credentials,phoneNumberId:'20002'},
 {...credentials,credentialGeneration:'22222222-2222-4222-8222-222222222222'},
 {...credentials,credentialGeneration:undefined},{...credentials,accessToken:''},
 {...credentials,wabaId:'https://example.test'},{...credentials,phoneNumberId:10002},
]){
 assert.equal(bindingEvidenceMatches(env(c),route,message,approved,opt,now),false);checks++;
}
for(const changed of [
 {status:'PAUSED'},{status:'PENDING'},{status:'REJECTED'},{lastFailureCode:'failed'},
 {verifiedAt:new Date(now-86400000).toISOString()},{verifiedAt:new Date(now+1).toISOString()},
 {verifiedAt:'invalid'},{providerTemplateId:'10004'},{wabaId:'20001'},{phoneNumberId:'20002'},
 {credentialGeneration:'22222222-2222-4222-8222-222222222222'},{integrationKey:'other-route'},
 {templateName:'booking_card_tattoo_cash_single_v5'},{language:'en_US'},{artistId:'other'},
]){
 assert.equal(bindingEvidenceMatches(env(),route,message,{...approved,...changed},opt,now),false);checks++;
}
for(const changed of [{enabled:false},{providerTemplateId:'10004'},{wabaId:'20001'},{phoneNumberId:'20002'},{credentialGeneration:'22222222-2222-4222-8222-222222222222'}]){
 assert.equal(bindingEvidenceMatches(env(),route,message,approved,{...opt,...changed},now),false);checks++;
}
for(const m of [{templateName:'booking_card_tattoo_cash_group_13_v5'},{language:'en_US'}]){
 assert.equal(bindingEvidenceMatches(env(),route,{...message,...m},approved,opt,now),false);checks++;
}
assert.equal(bindingEvidenceMatches(env(),{...route,artist_id:'a2222222-2222-4222-8222-222222222222'},message,approved,opt,now),false);checks++;
const tampered=structuredClone(provider);tampered.components[1].buttons[0].url='https://example.test';
for(const [phones,templates,status] of [
 [{data:[]},undefined,200],[{data:[{id:'20002'}]},undefined,200],
 [{data:[{id:'10002'},{id:'10002'}]},undefined,200],
 [{data:[{id:'10002'}],paging:{next:'https://example.test'}},undefined,200],
 [undefined,{data:[]},200],[undefined,{data:[provider,provider]},200],
 [undefined,{data:[{...provider,status:'PENDING'}]},200],
 [undefined,{data:[{...provider,id:'invalid'}]},200],
 [undefined,{data:[tampered]},200],
 [undefined,{data:[{...provider,components:[...provider.components,provider.components[0]]}]},200],
 [undefined,{data:[{...provider,components:[...provider.components,provider.components[1]]}]},200],
 [undefined,{data:[provider],paging:{next:'https://example.test'}},200],
 [undefined,undefined,403],
]){
 const x=mock(phones,templates,status);
 await assert.rejects(()=>readBindingEvidence(env(),route,target,x.fetch,now));
 assert.ok(x.calls.length<=2);checks++;
}
const x=mock();
await assert.rejects(()=>readBindingEvidence(env({...credentials,credentialGeneration:undefined}),route,target,x.fetch,now));
assert.equal(x.calls.length,0);checks++;
await assert.rejects(()=>readBindingEvidence(env(),route,{...target,integration_key:'other-route'},x.fetch,now));
assert.equal(x.calls.length,0);checks++;
console.log(checks+' isolated provider-binding evidence scenarios passed; all Graph calls mocked.');
