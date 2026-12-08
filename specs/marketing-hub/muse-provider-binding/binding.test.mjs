import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMuseWriteBinding as resolve, resolveMuseAdmissionGrant as admit} from './binding.mjs';

const principal = {authenticated:true,provider:'muse',credentialId:'synthetic-a'};
const grant = {
  credentialId:'synthetic-a',provider:'muse',artistRef:'artist-a',accountRef:'account-a',
  enabled:true,revoked:false,authorization:'owner-approved',right:'m08:write',
  notBeforeMs:100,expiresMs:200,policy:{account_ref:'account-a',definitions:{views:'views-v1'}},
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
 const row={verified:true,provider:'muse',artist_ref:'artist-a',account_ref:'account-a',storage_account:'warehouse-a'};
 const options={principal,grants:[grant],nowMs:150,accountMappings:[row]};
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
