import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMuseWriteBinding as resolve, resolveMuseAdmissionGrant as admit} from './binding.mjs';

const principal = {authenticated:true,provider:'muse',credentialId:'synthetic-a'};
const grant = {
  credentialId:'synthetic-a',provider:'muse',artistRef:'artist-a',accountRef:'account-a',
  enabled:true,revoked:false,authorization:'owner-approved',right:'m08:write',
  notBeforeMs:100,expiresMs:200,bindingEpoch:1,providerAccountId:'stable-1',policy:{account_ref:'account-a',definitions:{views:'views-v1'}},
};
const run = (changes = {}) => resolve({principal,grants:[grant],nowMs:150,...changes});
const denied = {ok:false,code:'not-authorized'};

test('pins independent artist and account to the authenticated registry row', () => {
  const result = run({accountRef:'account-b', artistRef:'artist-b', policy:{account_ref:'account-b'}});
  assert.deepEqual(result, {ok:true,scope:{provider:'muse',artist_ref:'artist-a',account_ref:'account-a'},policy:grant.policy});
  result.policy.definitions.views = 'other';
  assert.equal(grant.policy.definitions.views,'views-v1');
  assert.equal(run({grants:[{...grant,accountRef:'account-b'}]}).ok,false);
});

test('refuses unauthenticated, unrelated and ambiguous principal identities', () => {
  for (const p of [null,{...principal,authenticated:'true'},{...principal,authenticated:false},
    {...principal,credentialId:'other'},{...principal,provider:'different'}]) assert.deepEqual(run({principal:p}),denied);
  assert.deepEqual(run({grants:[grant,{...grant,enabled:false}]}),denied);
  assert.deepEqual(run({grants:Array(33).fill(grant)}),denied);
});

test('honors inclusive opening and exclusive expiration using trusted time', () => {
  assert.deepEqual(run({nowMs:99}),denied);
  assert.equal(run({nowMs:100}).ok,true);
  assert.equal(run({nowMs:199}).ok,true);
  assert.deepEqual(run({nowMs:200}),denied);
  for (const t of [NaN, Infinity, '150', 150.5]) assert.deepEqual(run({nowMs:t}),denied);
});

test('fails closed after revocation, disabling, absent approval or wrong right', () => {
  for (const change of [
    {revoked:true},{revoked:undefined},{enabled:false},{authorization:'pending'},
    {right:'m08:read'},{provider:'different'},{artistRef:'../../artist'},
    {accountRef:''},{policy:null},{policy:{account_ref:'account-b'}},
  ]) assert.deepEqual(run({grants:[{...grant,...change}]}),denied);
});

test('maps wire and storage account aliases only through one verified registry pair', () => {
 const row={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',storage_account:'warehouse-a',provider_account_id:'stable-1'};
 const owner={...row,active:true,binding_epoch:1,effective_from_ms:100};
 const options={principal,grants:[grant],nowMs:150,accountMappings:[row],ownership:[owner]};
 const good=admit(options);
 assert.deepEqual(good,{provider:'muse',artist:'artist-a',account:'warehouse-a',active:true,
   permission:'muse:admit',expires_at:200,policy:grant.policy});
 assert.equal(good.policy.account_ref,'account-a');
 for(const accountMappings of [undefined,[],[{}],[{...row,verified:false}],[{...row,artist_ref:'artist-b'}],
  [{...row,account_ref:'account-b'}],[{...row,storage_account:'bad key'}],
  [row,{...row,storage_account:'warehouse-b'}],[row,{...row,account_ref:'account-b'}],[row,row]]) {
  assert.equal(admit({...options,accountMappings}),null);
 }
 for(const grants of [[{...grant,revoked:true}],[{...grant,expiresMs:150}],[{...grant,policy:{account_ref:'account-b'}}]])
  assert.equal(admit({...options,grants}),null);
 assert.equal(admit({...options,accountMappings:[row,{...row,artist_ref:'artist-b',account_ref:'account-b'}]}).account,'warehouse-a');
});

test('malformed or missing trusted adapter output is an authorization denial', () => {
 for (const value of [null, undefined, false, 0, 'unavailable', [], {}]) {
  assert.deepEqual(resolve(value), denied);
  assert.equal(admit(value), null);
 }
});

test('admission requires one current verified owner for the stable provider account', () => {
 const a={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',
   storage_account:'warehouse-a',provider_account_id:'stable-1'};
 const b={...a,artist_ref:'artist-b', storage_account:'warehouse-b'};
 const own=(row, epoch) => ({...row,active:true,binding_epoch:epoch,effective_from_ms:120});
 const check=(row, epoch, ownership) => admit({principal,nowMs:150,
   grants:[{...grant,artistRef:row.artist_ref,bindingEpoch:epoch,providerAccountId:row.provider_account_id}],accountMappings:[a,row===a?b:row],ownership});
 assert.equal(check(a,1,[own(a,1)])?.account,'warehouse-a');
 assert.equal(check(a,1,[own(b,2)]),null);
 assert.equal(check(b,2,[own(b,2)])?.account,'warehouse-b');
 assert.equal(check(a,1,[own(a,3)]),null,'A→B→A must not revive first grant');
 assert.equal(check(a,3,[own(a,3)])?.account,'warehouse-a');
 assert.equal(check(a,1,[own(a,1),own(b,2)]),null,'ambiguous stable identity');
 assert.equal(check(a,1,[]),null);
 for (const fields of [
   {verified:false},{active:false},{binding_epoch:'1'},{effective_from_ms:151},
   {account_ref:'not-account-a'},{storage_account:'not-warehouse-a'},
 ]) assert.equal(check(a,1,[{...own(a,1),...fields}]),null);
 const other={...b,provider_account_id:'stable-2'};
 assert.equal(check(other,1,[own(a,1),own(other,1)])?.account,'warehouse-b','same alias, distinct provider identity');
});

test('reuse of the same artist alias and epoch cannot switch an unchanged grant to another provider account', () => {
 const a={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',
   storage_account:'warehouse-a',provider_account_id:'stable-1'};
 const b={...a,storage_account:'warehouse-b',provider_account_id:'stable-2'};
 const run=(row, grantFor=grant) => admit({principal,grants:[grantFor],nowMs:150,accountMappings:[row],
   ownership:[{...row,active:true,binding_epoch:1,effective_from_ms:120}]});
 assert.equal(run(a)?.account,'warehouse-a');
 assert.equal(run(b),null);
 assert.equal(run(a,{...grant,providerAccountId:undefined}),null);
 assert.equal(run(b,{...grant,providerAccountId:'stable-2'})?.account,'warehouse-b');
});


test('trusted snapshot preserves stable account and epoch even when both aliases are reused', async () => {
 const {resolveMuseAdmissionSnapshot} = await import('./binding.mjs');
 const row={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',
   storage_account:'warehouse-a',provider_account_id:'stable-1'};
 const get=(mapping,epoch,start,currentGrant)=>({principal,nowMs:150,grants:[currentGrant],
   accountMappings:[mapping],ownership:[{...mapping,active:true,binding_epoch:epoch,effective_from_ms:start}]});
 const a=get(row,1,120,grant);
 const b=get({...row,provider_account_id:'stable-2'},2,140,
   {...grant,providerAccountId:'stable-2',bindingEpoch:2});
 const one=resolveMuseAdmissionSnapshot(a);
 const two=resolveMuseAdmissionSnapshot(b);
 assert.deepEqual(one.grant,admit(a));
 assert.deepEqual(two.grant,one.grant);
 assert.deepEqual(one.provenance,{version:1,provider:'muse',providerAccountId:'stable-1',
   bindingEpoch:1,effectiveFromMs:120,artistRef:'artist-a',accountRef:'account-a',storageAccount:'warehouse-a'});
 assert.deepEqual(two.provenance,{...one.provenance,providerAccountId:'stable-2',bindingEpoch:2,effectiveFromMs:140});
 assert.ok(Object.isFrozen(one.provenance));
 a.ownership[0].effective_from_ms=150;
 assert.equal(one.provenance.effectiveFromMs,120);
 assert.equal(resolveMuseAdmissionSnapshot({...b,grants:[grant]}),null);
 assert.equal(resolveMuseAdmissionSnapshot({...b,ownership:[]}),null);
});


test('receipt replay requires a complete matching storage binding snapshot', async () => {
 const {sameMuseReceiptBinding,resolveMuseAdmissionSnapshot} = await import('./binding.mjs');
 const row={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',
   storage_account:'warehouse-a',provider_account_id:'stable-1'};
 const snapshot=resolveMuseAdmissionSnapshot({principal,grants:[grant],nowMs:150,
   accountMappings:[row],ownership:[{...row,active:true,binding_epoch:1,effective_from_ms:120}]});
 const current=snapshot.provenance;
 const saved=JSON.parse(JSON.stringify(current));
 const {providerAccountId,...legacy}=saved;
 assert.equal(sameMuseReceiptBinding(current,saved),true);
 assert.equal(sameMuseReceiptBinding(current,Object.fromEntries(Object.entries(saved).reverse())),true);
 for(const stored of [null, [], legacy, {...saved,version:2}, {...saved,provider:'other'},
   {...saved,providerAccountId:providerAccountId+'-next'}, {...saved,bindingEpoch:2},
   {...saved,effectiveFromMs:121}, {...saved,artistRef:'artist-b'},
   {...saved,accountRef:'different-wire'}, {...saved,storageAccount:'different-storage'},
   {...saved,extra:'unexpected'},
 ]) assert.equal(sameMuseReceiptBinding(current,stored),false);
 assert.equal(sameMuseReceiptBinding(legacy,legacy),false);
});
