import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDecision, categories } from './decision-candidate.mjs';
const scope = {available:true,current:true};
const candidate = overrides => ({version:1,category:'new_enquiry',confidence:0.96,mixed_intent:false,reason_code:'tattoo_request',...overrides});
test('all categories stay visible in shadow mode',()=>{
  const reasons = ['tattoo_request','price_interest','client_context','business_context','personal_context','promotion','ambiguous'];
  categories.forEach((category,i)=>{
    const output=evaluateDecision(candidate({category,reason_code:reasons[i]}),scope);
    assert.equal(output.visible,true);
    assert.equal(output.state,category==='uncertain'?'pending_review':'shadow_suggestion');
  });
});
test('outage and unverified/stale decisions fail open for visibility',()=>{
  for(const context of [{},{available:true},{current:true},{available:true,current:false}]){
    assert.equal(evaluateDecision(candidate(),context).state,'pending_review');
    assert.equal(evaluateDecision(candidate(),context).visible,true);
  }
});
test('mixed and low confidence are reviewable',()=>{
  for(const overrides of [{mixed_intent:true},{confidence:0.899},{category:'uncertain',reason_code:'ambiguous'}]){
    assert.equal(evaluateDecision(candidate(overrides),scope).state,'pending_review');
  }
});
test('reject malformed or action-bearing outputs',()=>{
  for(const bad of [null,[],{},candidate({confidence:NaN}),candidate({confidence:Infinity}),candidate({confidence:-1}),candidate({confidence:1.01}),candidate({confidence:'0.99'}),candidate({version:2}),candidate({category:'delete'}),candidate({mixed_intent:'false'}),candidate({reason_code:'send an email'}),candidate({action:'send'}),candidate({category:'personal'})]){
    assert.deepEqual(evaluateDecision(bad,scope).visible,true);
    assert.equal(evaluateDecision(bad,scope).state,'pending_review');
  }
});
test('price-only lead remains visible',()=>{
  assert.equal(evaluateDecision(candidate({category:'potential_client',reason_code:'price_interest'}),scope).category,'potential_client');
});

test('null, malformed and inherited context cannot suppress visibility',()=>{
  for (const context of [null, false, 0, '', [], 'available', Object.create({available:true,current:true}), {available:'true',current:true},{available:true,current:null}]) {
    assert.equal(evaluateDecision(candidate(),context).state,'pending_review');
    assert.equal(evaluateDecision(candidate(),context).visible,true);
  }
});
