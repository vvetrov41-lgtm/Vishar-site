// Synthetic paraphrases only. No client data, provider invocation or writer.
import assert from 'node:assert/strict';
import { CLEF_REPLY_MODEL, selectClefReplyEnquiryShadow } from '../../workers/lib/ai/clef-reply-state-candidate.js';
const noul=n=>({type:'noul',noul:n});
const model=(r=.5,c=.5,kind='review')=>({model:CLEF_REPLY_MODEL,answers:{
  reply_needed:noul(r),closure:noul(c),
  ...Object.fromEntries(['new_enquiry','existing_request','potential_enquiry','no_new_enquiry'].map(k=>[k,noul(kind==='review'?.5:k===kind?.95:.05)])),
}});
const base={mode:'shadow',admitted:true,currentExactEvent:true,eventKind:'inbound_text',
  relationship:'existing_enquiry',incumbentReplyState:'reply_required',candidateResult:model()};
function result(text,extra={}){
  const v=selectClefReplyEnquiryShadow({...base,text,...extra});
  assert.equal(v.writerReplyState,'reply_required','incumbent writer is untouched');
  return [v.shadow.replyState,v.shadow.enquiryState,v.shadow.replyStatus,v.shadow.enquiryStatus];
}
const attention=['reply_required','existing_request','server_rule','server_rule'];
// Date ask, payment notice (not proof of funds), and active appointment check.
assert.deepEqual(result('Could you do the 19th of June?'),attention);
assert.deepEqual(result('Good afternoon, I have just made the deposit payment. See you on the 22nd.'),attention);
assert.deepEqual(result('Hello, just double checking all is good for the 18th still 😊',{
  relationship:'known_client',contextComplete:false,
}),attention);
assert.deepEqual(result('Can you confirm we are still on for the 18th?',{
  relationship:'known_client',contextComplete:false,candidateResult:model(.02,.98,'no_new_enquiry'),
}),attention);
// Future deposit is an ongoing request, not completed payment or definite reply.
assert.deepEqual(result("I will send the deposit when I get paid.",{candidateResult:model(.01,.98,'no_new_enquiry')}),
  ['unclear','existing_request','server_rule','server_rule']);
assert.deepEqual(result("I'll pay the deposit on payday.",{candidateResult:model(.01,.98,'no_new_enquiry')}),
  ['unclear','existing_request','server_rule','server_rule']);
// Courtesy after a booking and ambiguous healing dialogue: older context gaps
// still block closure until an actual contiguous provenance/obligation gate.
assert.equal(result('Great, happy holidays and see you then 😊',{relationship:'known_client',contextComplete:false,confirmedBooking:true,candidateResult:model(.01,.98,'no_new_enquiry')})[0],'unclear');
assert.equal(result('I was just trying to make sure it healed well.',{relationship:'known_client',contextComplete:false})[0],'unclear');
// Negative, hypothetical or quoted claims aren't completion notices.
for(const text of ["I have not made the deposit payment.","I might have paid the deposit.","If I have paid the deposit, what happens?",
  "She said I have just made the deposit payment.", "I have just made the payment mistake.", "I haven't sent the payment yet."]){
  assert.notDeepEqual(result(text),attention,text);
}
assert.equal(result('Could you do the 19th of June?',{relationship:'unknown'})[0],'unclear');
assert.equal(result('Could you do the 19th of June?',{relationship:'new_contact'})[1],'review');
assert.equal(result('Could you do the 19th of June?',{candidateResult:model(.95,.05,'new_enquiry')})[1],'new_enquiry','never erase a definite new project');
// New source-only private DB fact; the record RPC rechecks independently.
const terminal={relationship:'known_client',contextComplete:false,confirmedBooking:true,
  authoritativeContextIncomplete:true,terminalBookingClosureProven:true,candidateResult:model(.01,.98,'no_new_enquiry')};
const courtesy='Brilliant! Happy New Year to you too. See you then 👍';
assert.deepEqual(result(courtesy,terminal),['no_reply_needed','no_new_enquiry','server_rule','server_rule']);
assert.equal(result(courtesy,{...terminal,terminalBookingClosureProven:undefined})[0],'unclear');
// Local clipping with a DB-complete claim is not the authoritative exception.
assert.deepEqual(result(courtesy,{...terminal,authoritativeContextIncomplete:false}),['unclear','review','server_rule','server_rule']);
assert.equal(result(courtesy,{...terminal,confirmedBooking:false})[0],'unclear');
assert.equal(result(courtesy,{...terminal,candidateResult:model(.95,.05,'existing_request')})[0],'reply_required');
assert.equal(result(courtesy,{...terminal,candidateResult:model(.01,.98,'new_enquiry')})[1],'new_enquiry');
assert.equal(result('Could you do the 19th of June?',terminal)[0],'reply_required');
assert.equal(result('Is that still okay?',terminal)[0],'unclear');
assert.equal(result('I was just trying to make sure it healed well.',{...terminal,terminalBookingClosureProven:false})[0],'unclear');
console.log('PASS explicit attention, incomplete courtesy, exact proven terminal booking, contradictory request and independent writer');
