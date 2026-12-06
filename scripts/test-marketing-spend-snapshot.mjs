import assert from 'node:assert/strict';
import {validateMarketingSpendSnapshot as validate} from '../workers/lib/marketing-spend-snapshot.mjs';

const identity={account_id:'act_2128002004809955',currency:'GBP',timezone:'Africa/Cairo'};
const now=Date.parse('2026-12-01T22:05:00.000Z');
const row={date:'2026-12-01',campaign_id:'3001',adset_id:'2001',ad_id:'1001',spend_minor:1276};
const snapshot={version:1,...identity,date_basis:'meta_account_local',since:'2026-12-01',until:'2026-12-02',complete:true,extracted_at:'2026-12-01T22:00:00.000Z',partial_today:true,rows:[row]};
const check=(data= snapshot,expected=identity)=>validate(data,expected,now);
assert.deepEqual(check(),snapshot);
assert.deepEqual(check({...snapshot,rows:[]}).rows,[]);
for(const patch of [{account_id:'act_899170029105750'},{currency:'USD'},{timezone:'Europe/London'},{complete:false},{partial_today:false},{version:2},{until:'2026-12-03'},{since:'2026-02-30'},{since:'2026-10-01'},{extracted_at:'2026-12-01T21:00:00.000Z'},{extracted_at:'2026-12-01T23:00:00.000Z'},{artist_id:'forged'}]){
 assert.throws(()=>check({...snapshot,...patch}),/invalid_marketing_spend_snapshot/);
}
assert.throws(()=>check(snapshot,{...identity,account_id:'act_899170029105750'}),/invalid_marketing_spend_snapshot/);
for(const patch of [{spend_minor:-1},{spend_minor:1.5},{spend_minor:'120'},{spend_minor:null},{spend_minor:Number.MAX_SAFE_INTEGER},{ad_id:1001},{date:'2026-11-30'},{date:'2026-12-03'},{creative_id:'1234'},{email:'test@example.invalid'}]){
 assert.throws(()=>check({...snapshot,rows:[{...row,...patch}]}),/invalid_marketing_spend_snapshot/);
}
assert.throws(()=>check({...snapshot,rows:[row,row]}),/invalid_marketing_spend_snapshot/);
assert.throws(()=>check({...snapshot,rows:[row,{...row,date:'2026-12-02',campaign_id:'3002'}]}),/invalid_marketing_spend_snapshot/);
assert.throws(()=>check({...snapshot,rows:Array.from({length:5001},()=>row)}),/invalid_marketing_spend_snapshot/);
assert.throws(()=>check({...snapshot,rows:Array.from({length:100},(_,i)=>({...row,ad_id:String(1001+i),spend_minor:99999999999999}))}),/invalid_marketing_spend_snapshot/);
const named={...snapshot,version:2,rows:[{...row,campaign_name:'Cover-up test'}]};
assert.deepEqual(check(named),named);
assert.deepEqual(check({...named,rows:[{...row,campaign_name:null}]}).rows,[{...row,campaign_name:null}]);
for(const name of ['', '   ', 'a'.repeat(201), 'bad\nname', 100, {}, []]){
 assert.throws(()=>check({...named,rows:[{...row,campaign_name:name}]}),/invalid_marketing_spend_snapshot/);
}
assert.throws(()=>check({...named,version:1}),/invalid_marketing_spend_snapshot/);
assert.throws(()=>check({...named,version:3}),/invalid_marketing_spend_snapshot/);
console.log('Marketing spend snapshot: all validation checks passed');

// Run the separate additive observation contract regression with the spend checks.
await import('./test-marketing-creative-observations.mjs');
