import test from 'node:test';
import assert from 'node:assert/strict';
import {eligibleSpendOutageAccounts} from './spend-alert-scope.mjs';
const a='act_2128002004809955',b='act_899170029105750';
const failure=(account_id,stage)=>({account_id,status:'failed',stage});
const input=accounts=>({refreshEnabled:true,receiverEnabled:true,httpStatus:503,summary:{status:'partial_failure',accounts}});
test('only a failed collection or delivery for an expected account qualifies',()=>{
 assert.deepEqual(eligibleSpendOutageAccounts(input([failure(a,'collect'),{account_id:b,status:'throttled'}])),[a]);
 assert.deepEqual(eligibleSpendOutageAccounts(input([failure(b,'deliver'),failure(a,'collect')])),[a,b].sort());
});
test('grant, recheck, quota and configuration failures do not imply spend outage',()=>{
 for(const stage of ['configuration','quota','grant','recheck'])assert.deepEqual(eligibleSpendOutageAccounts(input([failure(a,stage)])),[]);
});
test('disabled receiver or refresh and unverified HTTP response never create signals',()=>{
 for(const patch of [{receiverEnabled:false},{refreshEnabled:false},{httpStatus:500},{summary:{status:'disabled'}},{summary:{status:'ok',accounts:[failure(a,'collect')]}}])assert.deepEqual(eligibleSpendOutageAccounts({...input([failure(a,'collect')]),...patch}),[]);
});
test('malformed response, duplicate or unknown account invalidate the whole signal',()=>{
 for(const rows of [[],[failure(a,'collect'),failure(a,'deliver')],[failure(a,'collect'),failure('act_999','deliver')],[failure(a,'collect'),failure(b,'unknown')],[{account_id:a,status:'applied'}],[failure(a,'collect'),null]])assert.deepEqual(eligibleSpendOutageAccounts(input(rows)),[]);
});
