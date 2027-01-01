import assert from 'node:assert/strict';
import {CLEF_REPLY_MODEL,CLEF_REPLY_QUESTIONS,CLEF_REPLY_ENQUIRY_QUESTIONS,
  clefReplyEnquiryPlan,selectClefReplyEnquiryShadow,normalizeClefReply,pendingStudioFollowup} from '../../workers/lib/ai/clef-reply-state-candidate.js';

// Synthetic expected outcomes/decoder vectors only; no model invocation or
// measured classification claim. Text labels define the future eval intent.
const fixtures=[
  ['EN clear pricing','How much would a new sleeve cost?','new_enquiry',.94,.03],
  ['RU explicit project/location','Где находится ваша студия? Хочу тату.','new_enquiry',.94,.03,'new_contact'],
  ['EN unknown/new contact greeting','Hi','potential_enquiry',.5,.5,'new_contact'],
  ['RU unknown/new contact greeting','Привет','potential_enquiry',.5,.5,'new_contact'],
  ['EN unknown/new contact location','Where are you based?','potential_enquiry',.94,.03,'new_contact'],
  ['EN known client routine greeting','Hi','no_new_enquiry',.5,.5,'known_client'],
  ['RU known appointment location','Куда мне приехать завтра на сеанс?','existing_request',.94,.03,'known_client'],
  ['EN cover-up referral','My friend needs a cover-up; do you do those?','new_enquiry',.94,.03],
  ['RU existing client new project','Для другой руки хочу новый проект, сколько стоит?','new_enquiry',.94,.03],
  ['EN existing project change','Can we move my booked appointment to Friday?','existing_request',.94,.03],
  ['RU existing design change','Можно изменить эскиз для моей записи?','existing_request',.94,.03],
  ['RU possible intent','Возможно, потом захочу рукав.','potential_enquiry',.1,.9],
  ['EN routine confirmation','Friday is confirmed, thanks!','no_new_enquiry',.05,.95],
  ['RU standalone emoji','👍','review',.5,.5],
  ['EN ambiguous followup','And the other one?','review',.5,.5],
];
const textGate={mode:'shadow',admitted:true,currentExactEvent:true,eventKind:'inbound_text',relationship:'known_client',incumbentReplyState:'reply_required'};
const noul=n=>({type:'noul',noul:n});
const keys=['new_enquiry','existing_request','potential_enquiry','no_new_enquiry'];
const result=(state,r=.95,c=.05)=>({model:CLEF_REPLY_MODEL,answers:{reply_needed:noul(r),closure:noul(c),
  ...Object.fromEntries(keys.map(k=>[k,noul(state==='review'?.5:k===state?.95:.05)]))}});
assert.equal(clefReplyEnquiryPlan({}),null);
assert.equal(clefReplyEnquiryPlan({...textGate,eventKind:'verified_provider_reaction'}),null);
const plan=clefReplyEnquiryPlan(textGate);
assert.deepEqual(Object.keys(plan.questions).sort(),Object.keys(CLEF_REPLY_ENQUIRY_QUESTIONS).sort());
assert.equal(Object.keys(plan.questions).length,6);
assert.deepEqual(plan.questions.reply_needed,CLEF_REPLY_QUESTIONS.reply_needed);
for(const [label,_text,expected,r,c,relationship='known_client'] of fixtures){
  const wire=result(expected,r,c);
  const scope={...textGate,relationship};
  assert.equal(clefReplyEnquiryPlan(scope).relationship,relationship,label);
  const selected=selectClefReplyEnquiryShadow({...scope,candidateResult:wire});
  assert.equal(selected.writerReplyState,'reply_required',label);
  assert.equal(selected.shadow.enquiryState,expected,label);
  assert.equal(selected.shadow.replyState,normalizeClefReply({model:wire.model,answers:{reply_needed:wire.answers.reply_needed,closure:wire.answers.closure}}),label);
}
const reaction=selectClefReplyEnquiryShadow({...textGate,eventKind:'verified_provider_reaction',candidateResult:result('new_enquiry')});
assert.equal(reaction.shadow.enquiryState,'no_new_enquiry');
assert.equal(reaction.shadow.model,null);
assert.equal(reaction.shadow.replyState,null);
assert.equal(reaction.writerReplyState,'reply_required');
assert.equal(selectClefReplyEnquiryShadow({...textGate,eventKind:undefined}).shadow.enquiryState,'review');
assert.equal(selectClefReplyEnquiryShadow({...textGate,currentExactEvent:false}).shadow,null);
assert.equal(selectClefReplyEnquiryShadow({...textGate,mode:'replace'}).shadow,null);
for(const corrupt of [
  x=>delete x.answers.potential_enquiry,
  x=>x.answers.unexpected=noul(.95),
  x=>x.answers.new_enquiry={type:'text',noul:.95},
  x=>x.answers.new_enquiry=noul('0.95'),
  x=>x.answers.new_enquiry=noul(Infinity),
]){
  const wire=result('new_enquiry');corrupt(wire);
  const v=selectClefReplyEnquiryShadow({...textGate,candidateResult:wire}).shadow;
  assert.equal(v.replyState,'reply_required');
  assert.equal(v.enquiryState,'review');assert.equal(v.enquiryStatus,'invalid');
}
const conflict=result('new_enquiry');conflict.answers.no_new_enquiry=noul(.99);
assert.equal(selectClefReplyEnquiryShadow({...textGate,candidateResult:conflict}).shadow.enquiryState,'review');
const wrong=result('new_enquiry');wrong.model='@cf/cloudflare/clef-flash';
assert.equal(selectClefReplyEnquiryShadow({...textGate,candidateResult:wrong}).shadow.replyState,'unclear');
assert.equal(selectClefReplyEnquiryShadow({...textGate,candidateResult:wrong}).shadow.enquiryState,'review');
const legacy=result('new_enquiry');delete legacy.answers.reply_needed;
assert.equal(selectClefReplyEnquiryShadow({...textGate,candidateResult:legacy}).shadow.replyState,'unclear');
assert.equal(selectClefReplyEnquiryShadow({...textGate,candidateResult:null}).shadow.enquiryState,'review');
const unknownIdentity=selectClefReplyEnquiryShadow({...textGate,relationship:'unknown',candidateResult:result('no_new_enquiry')});
assert.equal(unknownIdentity.shadow.enquiryState,'review');
assert.equal(unknownIdentity.shadow.enquiryStatus,'upstream_unknown');
assert.equal(unknownIdentity.shadow.replyState,'reply_required');
assert.equal(clefReplyEnquiryPlan({...textGate,admitted:false,relationship:'new_contact'}),null);
assert.equal(clefReplyEnquiryPlan({...textGate,relationship:undefined}).relationship,'unknown');

// Failure modes of the combined synthetic batch (contract v1), now guarded.
const pick=(text,state,extra={},r=.05,c=.95)=>{
  const {shadow}=selectClefReplyEnquiryShadow({...textGate,relationship:'new_contact',text,candidateResult:result(state,r,c),...extra});
  return [shadow.replyState,shadow.replyStatus,shadow.enquiryState,shadow.enquiryStatus];
};
// A thumbs-up text the model closed stays open, whoever sent it.
for(const relationship of ['new_contact','known_client','unknown'])
  for(const text of ['👍','👍🏽!','❤️❤️','1️⃣','🇬🇧']) {
    const [reply,status,enquiry]=pick(text,'no_new_enquiry',{relationship});
    assert.deepEqual([reply,status,enquiry],['unclear','server_rule','review'],text);
  }
assert.equal(pick('Thanks 👍','no_new_enquiry')[0],'no_reply_needed');
assert.equal(pick('12','no_new_enquiry')[0],'no_reply_needed');
assert.equal(pick('👍','review',{},.95,.05)[0],'reply_required');
// New contact: a bare greeting or whereabouts question is potential, even when the model gave nothing.
for(const text of ['Hi','Hi 👋','Hello!','Привет','Добрый день','Where are you based?','Hi, where is your studio?','Здравствуйте, где вы находитесь?'])
  for(const state of ['review','no_new_enquiry','existing_request'])
    assert.deepEqual(pick(text,state).slice(2),['potential_enquiry','server_rule'],text);
assert.deepEqual(pick('Hi','review',{candidateResult:null}).slice(2),['potential_enquiry','server_rule']);
// Nothing wider than that: a longer message keeps the model's answer, and a clear new project stays one.
for(const text of ['Hi, thanks, see you','Where are you based? I want a sleeve','Where are you from originally, mate','Привет, спасибо, всё'])
  assert.deepEqual(pick(text,'review').slice(2),['review','abstained'],text);
assert.equal(pick('Hi','new_enquiry').at(2),'new_enquiry');
assert.equal(pick('For my other arm, a new piece?','new_enquiry',{relationship:'known_client'}).at(2),'new_enquiry');
assert.deepEqual(pick('Hi','review',{relationship:'unknown'}).slice(2),['review','upstream_unknown']);
assert.deepEqual(pick('Hi','review',{relationship:'known_client'}).slice(2),['review','abstained']);
// A location question is an existing request only with a confirmed booking.
const booked={relationship:'known_client',confirmedBooking:true};
for(const text of ['Where are you based?','Куда мне приехать завтра на сеанс?','How do I get to the studio tomorrow?'])
  assert.deepEqual(pick(text,'review',booked).slice(2),['existing_request','server_rule'],text);
assert.deepEqual(pick('Where are you based?','review',{relationship:'known_client'}).slice(2),['review','abstained']);
console.log('PASS: 15 EN/RU synthetic vectors, combined six-question plan, independent reply preservation, reaction admission and fail-open validation.');

// v4: explicit existing enquiry location and outstanding studio promise hold attention.
assert.deepEqual(pick('Whereabouts are you located?','review',{relationship:'existing_enquiry',contextComplete:false}).slice(2),['existing_request','server_rule']);
const promised=[{speaker:'client',text:'Can we change the design?'},{speaker:'studio',text:'I’ll have a think and get back to you.'},{speaker:'client',text:'Thanks.'}];
assert.equal(pendingStudioFollowup(promised),true);
assert.deepEqual(pick('Thanks.','no_new_enquiry',{relationship:'existing_enquiry',studioFollowupPending:true}),['unclear','server_rule','review','server_rule']);
assert.equal(pendingStudioFollowup([{speaker:'studio',text:'I checked the design, all settled.'},{speaker:'client',text:'Thanks'}]),false);
assert.equal(clefReplyEnquiryPlan(textGate).contract,'clef-reply-enquiry.2027-01-01-v4.2-attention');
console.log('PASS v4 promise and existing-enquiry location guards');

 // Paid real replay exposed a contradictory closure for an unconfirmed booking.
const awaitingBooking={relationship:'existing_enquiry',confirmedBooking:false,contextComplete:true};
assert.deepEqual(pick('Brilliant','existing_request',awaitingBooking,.049,.8307),['unclear','server_rule','existing_request','classified']);
assert.deepEqual(pick('Brilliant','existing_request',{...awaitingBooking,confirmedBooking:true},.049,.8307),['no_reply_needed','classified','existing_request','classified']);
assert.deepEqual(pick('Thank you','no_new_enquiry',awaitingBooking,.049,.8307),['no_reply_needed','classified','no_new_enquiry','classified']);
console.log('PASS: unconfirmed existing booking kept under review, routine and confirmed unchanged.');
