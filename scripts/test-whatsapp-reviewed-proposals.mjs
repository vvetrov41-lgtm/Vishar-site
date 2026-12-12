import assert from 'node:assert/strict';
import { ALLOWED_RPCS } from '../workers/lib/supabase.js';
import { __testing, maintainWhatsappTemplateProposals, maintainReadableBookingEvidence } from '../workers/lib/whatsapp-reviewed-proposals.js';
import { bindingNameFor } from '../workers/lib/provider-routing.js';

assert.ok(ALLOWED_RPCS.has('service_claim_whatsapp_template_proposals'));
assert.ok(ALLOWED_RPCS.has('service_record_whatsapp_template_proposal'));
const artists = [
  ['a1111111-1111-4111-8111-111111111111',
    'https://vishartattoo.com/arrival/7f2bc57edcd447adbe549e36a5a1830f/',
    'https://vishartattoo.com/faq/'],
  ['a2222222-2222-4222-8222-222222222222',
    'https://www.kristinavishar.com/arrival/8be014526ee14b7190c8c559c59624ea/',
    'https://www.kristinavishar.com/faq/'],
];
const names = {
  booking_tattoo:'booking_card_tattoo_v2',
  booking_consultation:'booking_card_consultation_v2',
  booking_video:'booking_card_video_consultation_v2',
  reminder_72h:'vishar_lifecycle_reminder_72h_v3',
  reminder_24h:'vishar_lifecycle_reminder_24h_v3',
  reminder_consultation:'vishar_lifecycle_consultation_v4',
};
for (const [artist_id,arrival_guide_url,preparation_guide_url] of artists) {
  for (const [kind,template_name] of Object.entries(names)) {
    const target={
      artist_id,arrival_guide_url,preparation_guide_url,kind,template_name,
      template_language:'en_GB',
    };
    const definition=__testing.definition(target);
    assert.equal(definition.category,'UTILITY');
    assert.equal(definition.name,template_name);
    const body=definition.components.find(c=>c.type==='BODY');
    const buttons=definition.components.find(c=>c.type==='BUTTONS')?.buttons||[];
    assert.ok(body?.text.startsWith('Hi {{1}},'));
    assert.ok(body.text.length<1024);
    assert.ok(!body.text.includes("it's Vladimir"));
    assert.ok(!body.text.includes('Artist:'));
    assert.ok(!body.text.includes('York House'));
    assert.ok(__testing.matches({
      ...definition,id:'1234567890123',status:'APPROVED',
    },definition));
    assert.equal(buttons.length,({
      booking_tattoo:2,booking_consultation:1,booking_video:0,
      reminder_72h:2,reminder_24h:1,reminder_consultation:2,
    })[kind]);
    if(kind.startsWith('booking_')) {
      assert.ok(buttons.every(x=>x.type==='URL'));
      assert.ok(!body.text.includes('Please confirm'));
      assert.ok(!body.text.includes('Need another time'));
    } else {
      assert.ok(buttons.every(x=>x.type==='QUICK_REPLY'));
    }
    if(kind==='booking_tattoo') {
      assert.deepEqual(buttons.map(x=>x.text),['Get directions','How to prepare']);
      assert.ok(body.text.includes('Remaining')===false); // label is price/date-dependent
      assert.ok(body.text.includes('Deposit received'));
    }
    if(kind==='booking_video') {
      assert.ok(body.text.includes("I'll video call you on WhatsApp"));
      assert.ok(!body.text.includes('Studio'));
    }
    if(kind==='reminder_72h') {
      assert.deepEqual(buttons.map(x=>x.text),['Confirm attendance','Need another time']);
    }
    if(kind==='reminder_24h') {
      assert.deepEqual(buttons.map(x=>x.text),['Need another time']);
      assert.ok(body.text.includes(arrival_guide_url));
    }
    if(kind==='reminder_consultation') {
      assert.deepEqual(buttons.map(x=>x.text),['Confirm consultation','Need another time']);
      assert.ok(!body.text.includes('York House'));
    }
    const tampered=structuredClone(definition);
    tampered.components[0].text+='\\nConfirm now';
    assert.equal(__testing.matches({...definition,components:tampered.components},definition),false);
    if (buttons.length) {
      const wrong=structuredClone(definition);
      wrong.components.at(-1).buttons[0].text='Unapproved action';
      assert.equal(__testing.matches({...definition,components:wrong.components},definition),false);
    }
    const wrongHost={...target,arrival_guide_url:'https://attacker.example/arrival/7f2bc57edcd447adbe549e36a5a1830f/'};
    assert.throws(()=>__testing.definition(wrongHost));
  }
}
// Stage a single Vladimir-only 72h candidate. The previous v3 identity stays
// intact; real attendance/reschedule actions occupy button indices 0 and 1,
// while a static FAQ URL is the third button.
const reminder72hCandidate=__testing.definition({
  artist_id:artists[0][0],
  arrival_guide_url:artists[0][1],
  preparation_guide_url:artists[0][2],
  kind:'reminder_72h_button',
  template_name:'vishar_lifecycle_reminder_72h_v4',
  template_language:'en_GB',
});
const buttons72h=reminder72hCandidate.components.find(c=>c.type==='BUTTONS').buttons;
assert.deepEqual(buttons72h.map(x=>[x.type,x.text]),[
  ['QUICK_REPLY','Confirm attendance'],
  ['QUICK_REPLY','Need another time'],
  ['URL','How to prepare'],
]);
assert.equal(buttons72h[2].url,'https://vishartattoo.com/faq/');
assert.equal(reminder72hCandidate.components[0].text.includes('Preparation guide: https://'),false);
assert.ok(__testing.matches({
  ...reminder72hCandidate,id:'1234567890123',status:'PENDING',
},reminder72hCandidate));
const changedFaq=structuredClone(reminder72hCandidate);
changedFaq.components.at(-1).buttons[2].url='https://different.example/faq/';
assert.equal(__testing.matches(changedFaq,reminder72hCandidate),false);

// Vladimir's new v5 reminder is client-facing only. Confirmation and button
// selection remain internal logic; Meta v4 remains unchanged until promotion.
const clean24Target={
  artist_id:artists[0][0],
  arrival_guide_url:artists[0][1],
  preparation_guide_url:artists[0][2],
  kind:'reminder_24h_clean',
  template_name:'vishar_lifecycle_reminder_24h_v5',
  template_language:'en_GB',
};
const clean24=__testing.definition(clean24Target);
const cleanBody=clean24.components.find(c=>c.type==='BODY').text;
const cleanButtons=clean24.components.find(c=>c.type==='BUTTONS').buttons;
assert.equal(cleanBody,[
  'Hi {{1}},',
  '',
  'Just a reminder that your tattoo session starts tomorrow at {{2}}.',
  '',
  'Please check the arrival instructions before coming.',
  '',
  'See you tomorrow!',
].join('\n'));
assert.deepEqual(cleanButtons.map(b=>[b.type,b.text]),[
  ['URL','Arrival instructions'],['QUICK_REPLY','Need another time'],
]);
assert.equal(cleanButtons[0].url,artists[0][1]);
assert.ok(!/already confirmed|confirm again|other button|no need to reply/i.test(cleanBody));
assert.ok(__testing.matches({...clean24,id:'1234567890123',status:'PENDING'},clean24));
assert.throws(()=>__testing.definition({
  ...clean24Target,artist_id:artists[1][0],
  arrival_guide_url:artists[1][1],preparation_guide_url:artists[1][2],
}));
const old24=__testing.definition({
  ...clean24Target,
  kind:'reminder_24h_button',template_name:'vishar_lifecycle_reminder_24h_v4',
});
assert.ok(old24.components[0].text.includes('Your booking is already confirmed'));

// Replacement Meta templates have new identities: no editing previously approved URL buttons.
for (const [kind,template_name] of [
  ['booking_consultation_directions','booking_card_consultation_v3'],
  ['reminder_consultation_directions','vishar_lifecycle_consultation_v6'],
]) {
  const target={
    artist_id:artists[0][0],arrival_guide_url:artists[0][1],
    preparation_guide_url:artists[0][2],kind,template_name,
    template_language:'en_GB',
  };
  const expected=__testing.definition(target);
  const body=expected.components[0].text;
  const buttons=expected.components.at(-1).buttons;
  assert.equal(expected.name,template_name);
  assert.equal(expected.category,'UTILITY');
  assert.deepEqual(buttons.map(b=>b.text),
    kind==='booking_consultation_directions'
    ? ['Get directions'] : ['Get directions','Need another time']);
  assert.equal(buttons[0].type,'URL');
  assert.equal(buttons[0].url,'https://maps.app.goo.gl/zfTRAJ4MXEHcHf3S6?g_st=ic');
  assert.ok(!buttons[0].url.includes('/arrival/'));
  assert.ok(body.includes('York House'));
  assert.ok(!body.includes('Exhibition House'));
  assert.ok(!body.includes('private studio'));
  assert.ok(!body.includes('Confirm consultation'));
  assert.ok(!body.includes('Please confirm'));
  assert.ok(__testing.matches({...expected,status:'PENDING',id:'1234567890123'},expected));
  const wrong=structuredClone(expected);
  wrong.components.at(-1).buttons[0].url=artists[0][1];
  assert.equal(__testing.matches(wrong,expected),false);
  assert.throws(()=>__testing.definition({...target,artist_id:artists[1][0],
    arrival_guide_url:artists[1][1],preparation_guide_url:artists[1][2]}));
}
console.log('Reviewed Meta template identities and York House-only consultation buttons passed.');
console.log('12 reviewed WhatsApp templates plus one Vladimir-only 72h three-button candidate passed.');


// An optional cash preference belongs ONLY to Vladimir's new tattoo card.
// The approved v2 copy and both URL buttons stay byte-identical.
const cashTarget={
  artist_id:artists[0][0],
  arrival_guide_url:artists[0][1],
  preparation_guide_url:artists[0][2],
  kind:'booking_tattoo_cash',
  template_name:'booking_card_tattoo_cash_v3',
  template_language:'en_GB',
};
const cashCard=__testing.definition(cashTarget);
const cashText=cashCard.components.find(x=>x.type==='BODY').text;
const cashButtons=cashCard.components.find(x=>x.type==='BUTTONS').buttons;
assert.ok(cashText.includes("A little note: cash payment is preferred, if that's convenient for you. Thank you!"));
assert.ok(cashText.indexOf('Deposit received: {{4}}')<cashText.indexOf('A little note:'));
assert.deepEqual(cashButtons.map(x=>[x.type,x.text]),[
  ['URL','Get directions'],['URL','How to prepare'],
]);
assert.ok(__testing.matches({...cashCard,id:'1234567890123',status:'PENDING'},cashCard));
const oldTattoo=__testing.definition({...cashTarget,kind:'booking_tattoo',template_name:'booking_card_tattoo_v2'});
assert.ok(!oldTattoo.components[0].text.includes('cash payment is preferred'));
assert.throws(()=>__testing.definition({...cashTarget,artist_id:artists[1][0]}));
assert.throws(()=>__testing.definition({...cashTarget,kind:'booking_consultation'}));
const fakeCash=structuredClone(cashCard);
fakeCash.components[0].text=fakeCash.components[0].text.replace('cash payment is preferred','cash payment is required');
assert.equal(__testing.matches(fakeCash,cashCard),false);

// Vladimir's first (72h) reminder requests cash only when convenient.
// Keep the already approved v4 byte-identical with the same action buttons.
const reminder72CashTarget={
  artist_id:artists[0][0],
  arrival_guide_url:artists[0][1],
  preparation_guide_url:artists[0][2],
  kind:'reminder_72h_cash',
  template_name:'vishar_lifecycle_reminder_72h_v5',
  template_language:'en_GB',
};
const reminder72Cash=__testing.definition(reminder72CashTarget);
const reminder72CashText=reminder72Cash.components[0].text;
const reminder72CashButtons=reminder72Cash.components.at(-1).buttons;
const reminder72V4=__testing.definition({
  ...reminder72CashTarget,
  kind:'reminder_72h_button',
  template_name:'vishar_lifecycle_reminder_72h_v4',
});
const cashSentence="A little note: cash payment is preferred, if that's convenient for you. Thank you!";
assert.ok(reminder72CashText.includes(cashSentence));
assert.ok(!reminder72V4.components[0].text.includes(cashSentence));
assert.ok(reminder72CashText.indexOf(cashSentence)>reminder72CashText.indexOf('non-refundable'));
assert.deepEqual(reminder72CashButtons,reminder72V4.components.at(-1).buttons);
assert.deepEqual(reminder72CashButtons.map(x=>[x.type,x.text]),[
  ['QUICK_REPLY','Confirm attendance'],
  ['QUICK_REPLY','Need another time'],
  ['URL','How to prepare'],
]);
assert.equal(reminder72Cash.components[0].example.body_text[0].length,2);
assert.ok(__testing.matches({...reminder72Cash,id:'1234567890123',status:'PENDING'},reminder72Cash));
const alteredCash=structuredClone(reminder72Cash);
alteredCash.components[0].text=alteredCash.components[0].text.replace('preferred','required');
assert.equal(__testing.matches(alteredCash,reminder72Cash),false);
assert.throws(()=>__testing.definition({
  ...reminder72CashTarget,
  artist_id:artists[1][0],
  arrival_guide_url:artists[1][1],
  preparation_guide_url:artists[1][2],
}));


 // Client-facing copy replacement. Old provider identities must remain unchanged.
 for (const [kind,template_name,oldKind,oldName] of [
   ['booking_tattoo_cash_clean','booking_card_tattoo_cash_v4','booking_tattoo_cash','booking_card_tattoo_cash_v3'],
   ['booking_consultation_clean','booking_card_consultation_v4','booking_consultation_directions','booking_card_consultation_v3'],
   ['reminder_consultation_clean','vishar_lifecycle_consultation_v7','reminder_consultation_directions','vishar_lifecycle_consultation_v6'],
   ['reminder_consultation_video_clean','vishar_lifecycle_consultation_video_v2','reminder_consultation_video','vishar_lifecycle_consultation_video_v1'],
 ]) {
   const target={artist_id:artists[0][0],arrival_guide_url:artists[0][1],
     preparation_guide_url:artists[0][2],kind,template_name,template_language:'en_GB'};
   const clean=__testing.definition(target);
   const old=__testing.definition({...target,kind:oldKind,template_name:oldName});
   const body=clean.components[0];
   assert.ok(!/already confirmed|confirm again|everything is confirmed|no need to reply/i.test(body.text));
   assert.ok(/confirmed/i.test(old.components[0].text));
   assert.deepEqual(body.text.match(/\{\{\d+\}\}/g),old.components[0].text.match(/\{\{\d+\}\}/g));
   assert.deepEqual(body.example,old.components[0].example);
   assert.deepEqual(clean.components.slice(1),old.components.slice(1));
   assert.ok(__testing.matches({...clean,status:'PENDING',id:'1234567890123'},clean));
   assert.equal(__testing.matches(old,clean),false);
   assert.throws(()=>__testing.definition({...target,artist_id:artists[1][0],
     arrival_guide_url:artists[1][1],preparation_guide_url:artists[1][2]}));
   if (kind==='booking_tattoo_cash_clean') assert.ok(body.text.includes('cash payment is preferred'));
   if (kind==='booking_consultation_clean') assert.ok(body.text.includes('York House'));
   if (kind==='reminder_consultation_video_clean') {
     assert.ok(body.text.includes("I'll video call you on WhatsApp"));
     assert.ok(!body.text.includes('Studio:'));
   }
 }
 console.log('Clean WhatsApp replacement identities preserve placeholder arity, buttons and old provider contracts.');

// Dormant v5 candidates. No provider submission or dispatch is exercised.
for (const [kind,count] of [
  ['booking_tattoo_cash_single_v5',1],
  ['booking_tattoo_cash_pair_v5',2],
]) {
  const target={...cashTarget,kind,template_name:kind.replace('booking_tattoo','booking_card_tattoo')};
  const candidate=__testing.definition(target);
  const body=candidate.components[0];
  const example=body.example.body_text[0];
  assert.equal(candidate.category,'UTILITY');
  assert.equal(candidate.language,'en_GB');
  assert.deepEqual(candidate.components.slice(1),cashCard.components.slice(1));
  assert.equal(body.text.match(/^• /gm).length,count);
  assert.equal(example.length,count+4);
  assert.deepEqual(body.text.match(/\{\{\d+\}\}/g),example.map((_,i)=>'{{'+(i+1)+'}}'));
  assert.ok(example.every(x=>!/[\r\n\t]/.test(x)));
  const render=params=>body.text.replace(/\{\{(\d+)\}\}/g,(_,i)=>params[Number(i)-1]);
  const preview=render(example);
  assert.ok(preview.includes(count===2?'Your tattoo sessions are confirmed for:':'Your tattoo session is confirmed for:'));
  assert.ok(preview.includes('\n\nPayment details:\nTotal cost: '));
  assert.ok(preview.includes('\nDeposit received: '));
  assert.ok(preview.includes('\nRemaining balance: '));
  assert.ok(preview.includes('Cash payment is preferred, if convenient for you.'));
  assert.equal(preview.includes('per session'),count===2);
  if(count===2) {
    assert.ok(preview.includes('10:00–17:00\n• Sunday'));
    assert.ok(preview.includes('Remaining balance: £1,400 (£700 per session)'));
    const unequal=render(['Alex','Saturday, 23 January 2027, 10:00–17:00 (£650 due)','Sunday, 24 January 2027, 11:00–18:00 (£750 due)','£1,800','£400','£1,400']);
    assert.ok(unequal.includes('£650 due)\n• Sunday'));
    assert.ok(unequal.includes('11:00–18:00 (£750 due)'));
    assert.ok(unequal.includes('Remaining balance: £1,400\n'));
    assert.ok(!unequal.includes('per session'));
  }
  assert.ok(__testing.matches({...candidate,id:'1234567890123',status:'PENDING'},candidate));
  assert.equal(__testing.matches(cashCard,candidate),false);
  assert.throws(()=>__testing.definition({...target,artist_id:artists[1][0],arrival_guide_url:artists[1][1],preparation_guide_url:artists[1][2]}));
}
console.log('Dormant readable v5 single and paired WhatsApp proposal definitions passed.');

// Larger groups use fixed numbered lines, not newline-containing values.
for(let count=3;count<=12;count++){
  const kind='booking_tattoo_cash_group_'+count+'_v5';
  const target={...cashTarget,kind,template_name:kind.replace('booking_tattoo','booking_card_tattoo')};
  const def=__testing.definition(target);
  const body=def.components[0];
  const example=body.example.body_text[0];
  assert.equal(example.length,count+4);
  assert.deepEqual(body.text.match(/\{\{\d+\}\}/g),example.map((_,i)=>'{{'+(i+1)+'}}'));
  assert.deepEqual(def.components.slice(1),cashCard.components.slice(1));
  assert.equal(body.text.match(/^• Session \d+: /gm).length,count);
  assert.ok(example.every(x=>x.trim()&&!/[\r\n\t]| {5}/.test(x)));
  const render=params=>body.text.replace(/\{\{(\d+)\}\}/g,(_,i)=>params[Number(i)-1]);
  for(const unequal of [false,true]){
    const params=example.slice();
    if(unequal){
      for(let i=1;i<=count;i++)params[i]+=' (£'+(700+i)+' due)';
      params[count+2]='£'+(200*count-count*(count+1)/2).toLocaleString('en-GB');
      params[count+3]='£'+(700*count+count*(count+1)/2).toLocaleString('en-GB');
    }
    const rendered=render(params);
    assert.ok(new TextEncoder().encode(rendered).length<=1024);
    assert.equal(rendered.match(/^• Session \d+: /gm).length,count);
    assert.ok(!rendered.includes('{{'));
  }
  assert.ok(__testing.matches({...def,id:'1234567890123',status:'PENDING'},def));
  assert.throws(()=>__testing.definition({...target,artist_id:artists[1][0],arrival_guide_url:artists[1][1],preparation_guide_url:artists[1][2]}));
}
assert.throws(()=>__testing.definition({...cashTarget,kind:'booking_tattoo_cash_group_13_v5',template_name:'booking_card_tattoo_cash_group_13_v5'}));
console.log('All 12 dormant booking arities, static rows, byte bounds and artist boundaries passed.');

// Separate, read-only authority maintenance. No real provider or DB call.
{
 const target={...cashTarget,integration_key:'vladimir-staging',kind:'booking_tattoo_cash_pair_v5',
  template_name:'booking_card_tattoo_cash_pair_v5',waba_id:'10001',phone_number_id:'10002',
  credential_generation:'11111111-1111-4111-8111-111111111111',authority_epoch:'1',
  claim_id:'22222222-2222-4222-8222-222222222222',claim_expires_at:new Date(Date.now()+300000).toISOString()};
 const expected={...__testing.definition(target),id:'10003',status:'APPROVED'};
 const creds={wabaId:'10001',phoneNumberId:'10002',credentialGeneration:target.credential_generation,accessToken:'unit-test-meta-placeholder'};
 const env={WHATSAPP_READABLE_BOOKING_READBACK_ENABLED:'true',SUPABASE_URL:'https://synthetic.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY:'unit-test-service-role-placeholder',
  [bindingNameFor('whatsapp',target.integration_key)]:JSON.stringify(creds)};
 const partial=(cursor='cursor-1')=>({data:[],paging:{next:'https://untrusted.example/never-follow',cursors:{after:cursor}}});
 const dup=structuredClone(expected);dup.components.push(dup.components[0]);
 const cases=[
  {label:'later page',pages:[partial(),{data:[expected]}],approved:1},
  {label:'duplicate across pages',pages:[{...partial(),data:[expected]},{data:[expected]}],failed:1},
  {label:'missing cursor',pages:[{data:[],paging:{next:'https://untrusted.example/'}}],failed:1},
  {label:'repeat cursor',pages:[partial(),partial()],failed:1},
  {label:'bounded',pages:Array.from({length:10},(_,i)=>partial('cursor-'+i)),failed:1},
  {label:'absent never creates',pages:[{data:[]}],failed:1},
  {label:'duplicate components',pages:[{data:[dup]}],failed:1},
  {label:'oversized page',pages:[{data:Array(101).fill(expected)}],failed:1},
  {label:'malformed paging',pages:[{data:[expected],paging:'bad'}],failed:1},
  {label:'phone later page',phones:[partial(),{data:[{id:'10002'}]}],approved:1},
  {label:'wrong phone',phones:[{data:[{id:'20002'}]}],failed:1},
  {label:'duplicate phone',phones:[{data:[{id:'10002'},{id:'10002'}]}],failed:1},
  {label:'pending',pages:[{data:[{...expected,status:'PENDING'}]}],checked:1},
  {label:'paused',pages:[{data:[{...expected,status:'PAUSED'}]}],checked:1},
  {label:'stale record',record:false,stale:1},
  {label:'lost acknowledgement',recordError:true,failed:1},
  {label:'wrong generation',credentials:{...creds,credentialGeneration:'33333333-3333-4333-8333-333333333333'},failed:1,noGraph:true},
  {label:'wrong artist',target:{...target,artist_id:artists[1][0]},failed:1,noGraph:true,noRecord:true},
  {label:'expired claim',target:{...target,claim_expires_at:new Date(0).toISOString()},failed:1,noGraph:true,noRecord:true},
  {label:'bad epoch',target:{...target,authority_epoch:1},failed:1,noGraph:true,noRecord:true},
  {label:'flag absent',off:true,noGraph:true,noRecord:true},
 ];
 for(const c of cases){
  let phone=0,template=0,claims=0;const receipts=[];
  const db={rpc:async(name,args)=>{
   if(name==='service_claim_readable_booking_evidence'){claims++;return [c.target??target];}
   assert.equal(name,'service_record_readable_booking_evidence',c.label);
   receipts.push(args);
   if(c.recordError)throw Error('lost response');
   return c.record??true;
  }};
  const fetchImpl=async(raw,init)=>{
   const u=new URL(raw);assert.equal(u.origin,'https://graph.facebook.com',c.label);
   assert.equal(init.method,'GET',c.label);assert.equal(init.redirect,'manual');
   const isPhone=u.pathname.endsWith('/phone_numbers');
   assert.match(u.pathname,/\/10001\/(phone_numbers|message_templates)$/);
   const pages=isPhone?(c.phones??[{data:[{id:'10002'}]}]):(c.pages??[{data:[expected]}]);
   const n=isPhone?phone++:template++;
   assert.ok(n<pages.length,c.label);
   if(n>0)assert.equal(u.searchParams.get('after'),pages[n-1].paging.cursors.after);
   return Response.json(pages[n]);
  };
  const result=await maintainReadableBookingEvidence({...env,
   ...(c.off?{WHATSAPP_READABLE_BOOKING_READBACK_ENABLED:undefined}:{}),
   [bindingNameFor('whatsapp',target.integration_key)]:JSON.stringify(c.credentials??creds)
  },{db,fetchImpl});
  assert.equal(claims,c.off?0:1,c.label);
  assert.equal(result.approved,c.approved??0,c.label);
  assert.equal(result.checked,c.checked??c.approved??0,c.label);
  assert.equal(result.failed,c.failed??0,c.label);assert.equal(result.stale,c.stale??0,c.label);
  if(c.noGraph)assert.equal(phone+template,0,c.label);
  assert.equal(receipts.length,c.noRecord?0:1,c.label);
  if(receipts.length){
   assert.equal(receipts[0].p_claim_id,target.claim_id);
   assert.equal(receipts[0].p_authority_epoch,'1');
   assert.equal(receipts[0].p_credential_generation,target.credential_generation);
   assert.ok(!JSON.stringify(receipts).includes(creds.accessToken));
   if(c.failed&&!c.recordError)assert.equal(receipts[0].p_status,'UNKNOWN');
  }
 }
 let oldCalls=0;
 const old=await maintainWhatsappTemplateProposals(env,{fetchImpl:async(raw)=>{
  oldCalls++;assert.match(raw,/service_claim_whatsapp_template_proposals$/);
  return Response.json([target]);
 }});
 assert.equal(oldCalls,1);assert.equal(old.failed,1);
 console.log('21 fenced readback cases and legacy v5 exclusion passed; zero real provider requests.');
}
