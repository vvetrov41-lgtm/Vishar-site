import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {drainLeadMagnetJobs,buildLeadMagnetMessage} from './delivery.mjs';
const seq=JSON.parse(fs.readFileSync(new URL('./sequence.json',import.meta.url),'utf8'));
const id='10000000-0000-4000-8000-000000000001',artist='10000000-0000-4000-8000-000000000002',lease='10000000-0000-4000-8000-000000000003',unsub='10000000-0000-4000-8000-000000000004';
const job={job_id:id,artist_id:artist,magnet_slug:'cover-up-guide',email:'reader@example.invalid',first_name:'Reader',step:0,asset_version:'v7',download_url:'https://vishartattoo.com/assets/lead-magnets/cover-up-guide-v7.pdf',unsubscribe_token:null};
function setup(overrides={}){const calls=[];let x={db:{claim:async()=>{calls.push('claim');return [{job_id:id,lease_token:lease}]},authorize:async()=>{calls.push('authorize');return {...job}},finish:async(_a,_b,_c,out,provider)=>{calls.push(['finish',out,provider]);return true}},resolveSender:async()=>({artistId:artist,mailboxEmail:'artist@example.invalid',accessToken:'fake'}),send:async(_t,msg)=>{calls.push(['send',msg]);return {providerMessageId:'synthetic-provider'}},sequence:seq,...overrides};return {calls,x};}
const enabled={LEAD_MAGNET_DELIVERY_ENABLED:'true'};
test('disabled worker never claims or sends',async()=>{const {calls,x}=setup();assert.equal((await drainLeadMagnetJobs({},x)).skipped,true);assert.deepEqual(calls,[])});
test('D0 service email includes full PDF, no unsubscribe marketing copy',()=>{const msg=buildLeadMagnetMessage(job,seq);assert.match(msg.body,/cover-up-guide-v7\.pdf/);assert.doesNotMatch(msg.body,/unsubscribe/i);assert.equal(msg.emailMessageId,id)});
test('each marketing email contains the opaque opt-out link',()=>{for(const step of [3,7,14,21,30])assert.match(buildLeadMagnetMessage({...job,step,unsubscribe_token:unsub},seq).body,new RegExp(unsub))});
test('send only after two authorizations and matching sender',async()=>{const {calls,x}=setup();const r=await drainLeadMagnetJobs(enabled,x);assert.equal(r.results[0].outcome,'sent');assert.deepEqual(calls.slice(0,3),['claim','authorize','authorize']);assert.equal(calls[3][0],'send')});
test('consent revoked between authorizations: no send',async()=>{const {calls,x}=setup();let count=0;x.db.authorize=async()=>++count===1?{...job,step:3,unsubscribe_token:unsub}:null;assert.equal((await drainLeadMagnetJobs(enabled,x)).results[0].outcome,'cancelled');assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'))});
test('cross-artist sender is rejected before provider call',async()=>{const {calls,x}=setup({resolveSender:async()=>({artistId:lease,mailboxEmail:'wrong@example.invalid',accessToken:'fake'})});assert.equal((await drainLeadMagnetJobs(enabled,x)).results[0].outcome,'retry_before_send');assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'))});
test('changed job snapshot is cancelled',async()=>{const {calls,x}=setup();let count=0;x.db.authorize=async()=>({...job,first_name:++count===1?'Reader':'Different'});assert.equal((await drainLeadMagnetJobs(enabled,x)).results[0].outcome,'cancelled');assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'))});
test('unknown provider response is quarantined',async()=>{const {x}=setup({send:async()=>{throw Error('provider_timeout')}});assert.equal((await drainLeadMagnetJobs(enabled,x)).results[0].outcome,'uncertain')});
test('acknowledgement failure never attempts another send',async()=>{const {calls,x}=setup();x.db.finish=async()=>{throw Error('db_down')};assert.equal((await drainLeadMagnetJobs(enabled,x)).results[0].outcome,'acknowledgement_unknown');assert.equal(calls.filter(c=>Array.isArray(c)&&c[0]==='send').length,1)});
test('invalid download URL and absent opt-out token fail closed',()=>{assert.throws(()=>buildLeadMagnetMessage({...job,download_url:'https://other.invalid/guide.pdf'},seq));assert.throws(()=>buildLeadMagnetMessage({...job,step:3},seq))});

test('production pilot never sends to unrelated recipient or a marketing step',async()=>{for(const j of [job,{...job,step:3,unsubscribe_token:unsub}]){const {calls,x}=setup();x.db.authorize=async()=>j;const r=await drainLeadMagnetJobs({...enabled,VISHAR_ENVIRONMENT:'production'},x);assert.equal(r.results[0].outcome,'cancelled');assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'));}});

test('approved educational HTML renders with escaped name, real opt-out and no D0 HTML',()=>{
 assert.equal(buildLeadMagnetMessage(job,seq).html,undefined);
 for(const step of [3,7,14,21]){
  const msg=buildLeadMagnetMessage({...job,step,unsubscribe_token:unsub,first_name:'<img src=x>&"\''},seq);
  assert.match(msg.html,/&lt;img src=x&gt;&amp;&quot;&#39;/);assert.doesNotMatch(msg.html,/<img src=x>/);assert.match(msg.body,/<img src=x>/);
  assert.ok(msg.html.includes('href="https://api.vishartattoo.com/api/lead-magnets/unsubscribe?t='+unsub+'"'));
  assert.doesNotMatch(msg.html,/\{\{[a-z_]+\}\}/);assert.match(msg.html,/<table role="presentation"/);
 }
 assert.match(buildLeadMagnetMessage({...job,step:7,unsubscribe_token:unsub},seq).html,/tattoo-rework-guide-v3\.pdf/);
});

test('production owner marketing requires explicit pilot flag and both live DB authorizations',async()=>{
 const owner={...job,email:'vvetrov41@gmail.com',step:3,unsubscribe_token:unsub};
 const base={...enabled,VISHAR_ENVIRONMENT:'production'};
 for(const [candidate,settings,expected] of [[owner,base,'cancelled'],[owner,{...base,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'true'},'sent'],[{...owner,email:'reader@example.invalid'},{...base,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'true'},'cancelled']]){
  const {calls,x}=setup();x.db.authorize=async()=>candidate;
  assert.equal((await drainLeadMagnetJobs(settings,x)).results[0].outcome,expected);
  assert.equal(calls.filter(c=>Array.isArray(c)&&c[0]==='send').length,expected==='sent'?1:0);
 }
 const {calls,x}=setup();let n=0;x.db.authorize=async()=>++n===1?owner:null;
 assert.equal((await drainLeadMagnetJobs({...base,LEAD_MAGNET_OWNER_NURTURE_PILOT_ENABLED:'true'},x)).results[0].outcome,'cancelled');
 assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'));
});

test('explicit public production delivery preserves both DB authorizations and supports non-owner recipients',async()=>{
 const publicEnv={...enabled,VISHAR_ENVIRONMENT:'production',LEAD_MAGNET_PUBLIC_ENABLED:'true'};
 for(const candidate of [job,{...job,step:3,unsubscribe_token:unsub},{...job,step:7,unsubscribe_token:unsub},{...job,step:14,unsubscribe_token:unsub},{...job,step:21,unsubscribe_token:unsub},{...job,step:30,unsubscribe_token:unsub}]){
  const {calls,x}=setup();let count=0;x.db.authorize=async()=>{count++;return candidate};
  assert.equal((await drainLeadMagnetJobs(publicEnv,x)).results[0].outcome,'sent');assert.equal(count,2);assert.equal(calls.filter(c=>Array.isArray(c)&&c[0]==='send').length,1);
 }
 const {calls,x}=setup();let count=0;x.db.authorize=async()=>++count===1?{...job,step:3,unsubscribe_token:unsub}:null;
 assert.equal((await drainLeadMagnetJobs(publicEnv,x)).results[0].outcome,'cancelled');assert.ok(!calls.some(c=>Array.isArray(c)&&c[0]==='send'));
});

test('D21 uses approved before/fresh pairs, current prices and distinct tracked links',()=>{
 const msg=buildLeadMagnetMessage({...job,step:21,unsubscribe_token:unsub},seq);
 for(const amount of ['£140','£980','£1,960','£3,920','£8,820']){
  assert.ok(msg.body.includes(amount));assert.ok(msg.html.includes(amount));
 }
 for(const link of ['day21_calculator','day21_estimate']){
  assert.ok(msg.body.includes(link));assert.ok(msg.html.includes(link));
 }
 const srcs=[...msg.html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(srcs,[
  'https://vishartattoo.com/assets/lead-magnets/cover-up-email-alien-upper-before.jpg',
  'https://vishartattoo.com/assets/lead-magnets/cover-up-email-alien-upper-fresh.jpg',
  'https://vishartattoo.com/assets/lead-magnets/cover-up-email-alien-forearm-before.jpg',
  'https://vishartattoo.com/assets/lead-magnets/cover-up-email-alien-forearm-fresh.jpg',
 ]);
 assert.doesNotMatch(msg.html,/data:image|sleeve-healed|#preview-unsubscribe/);
 assert.match(msg.html,/mid-December/);
 assert.match(msg.html,/mid-January/);
 for(const format of [msg.body,msg.html])assert.match(format,/In my next email, I’ll show you both of these cover-ups again/);
 assert.throws(()=>buildLeadMagnetMessage({...job,step:21},seq));
});


test('D30 renders the six approved comparison images, real opt-out and tracked CTA',()=>{
 const msg=buildLeadMagnetMessage({...job,step:30,unsubscribe_token:unsub,first_name:'<img src=x>&"\''},seq);
 assert.equal(msg.subject,'Will my old tattoo show through again?');
 assert.match(msg.html,/&lt;img src=x&gt;&amp;&quot;&#39;/);
 assert.doesNotMatch(msg.html,/<img src=x>|data:image|#preview-unsubscribe|\{\{[a-z_]+\}\}/);
 assert.ok(msg.html.includes('href="https://api.vishartattoo.com/api/lead-magnets/unsubscribe?t='+unsub+'"'));
 assert.match(msg.body,new RegExp(unsub));
 assert.ok(msg.html.includes('day30_assessment')&&msg.body.includes('day30_assessment'));
 assert.match(msg.html,/<meta content="width=device-width,initial-scale=1" name="viewport"/);
 assert.match(msg.html,/<table[^>]+role="presentation"/);
 const srcs=[...msg.html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(srcs,['full-before','full-healed','upper-before','upper-healed','forearm-before','forearm-healed'].map(x=>'https://vishartattoo.com/assets/lead-magnets/cover-up-email-day30-alien-'+x+'.jpg'));
 assert.throws(()=>buildLeadMagnetMessage({...job,step:30},seq));
});
