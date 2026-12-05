import assert from 'node:assert/strict';
import {prepareCreativeObservationBindings as prepare} from './prepare-creative-observation-bindings.mjs';

const account='act_12345',other='act_98765';
const fixture={account,identity:{account_id:account,artist_id:'a1111111-1111-4111-8111-111111111111',verified_at:'2026-12-01T00:00:00.000001Z',timezone:'Europe/London'},grant:{account_id:account,actor_id:'b1111111-1111-4111-8111-111111111111',timezone:'Europe/London',currency:'GBP',connected:true,credential_current:true,ads_read:true},provider:{account_id:account,timezone:'Europe/London',currency:'GBP'},ads:[{account_id:account,id:'123456',verified:true},{account_id:account,id:'234567',verified:true}]};
const r=prepare(fixture);
assert.equal(r.receiver[account].key,r.producer[account].key);
assert.equal(r.receiver[account].verified_at,r.producer[account].verified_at);
assert.deepEqual(r.producer[account].ad_ids,['123456','234567']);
assert.notEqual(r.receiver[account].key,prepare(fixture).receiver[account].key);
for(const change of [
 f=>f.identity.account_id=other,f=>f.identity.verified_at='2026-12-01',
 f=>f.grant.account_id=other,f=>f.grant.connected=false,f=>f.grant.ads_read=false,
 f=>f.grant.credential_current=false,f=>f.provider.timezone='Africa/Cairo',
 f=>f.provider.account_id=other,f=>f.ads[0].account_id=other,
 f=>f.ads[0].verified=false,f=>f.ads[1].id=f.ads[0].id,f=>f.ads.push(f.ads[0]),
 f=>f.ads=[]
]){
 const f=structuredClone(fixture);change(f);assert.throws(()=>prepare(f));
}
const longId='1234567890123456789012345';
const longFixture=structuredClone(fixture);longFixture.ads[0].id=longId;
assert.equal(prepare(longFixture).producer[account].ad_ids[0],longId);
for(const id of [123456,Number('12345678901234567890'),null,{},['123456']]){
 const f=structuredClone(fixture);f.ads[0].id=id;
 assert.throws(()=>prepare(f),/ad_membership_not_verified/);
}
assert.throws(()=>prepare(fixture,()=> 'weak'));
console.log('Creative observation scoped provisioning fixtures passed');
