import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {test} from 'node:test';
import {parseProtectedPayload,parseDbPin,targetMetadataSql} from './private-photo-scope-switch-operator.mjs';
import {pushBranches,filterMatches} from './check-release-ref-routing.mjs';

test('exact outer refs isolate owner scope; placeholder, extra fields and noncanonical secret fail closed',()=>{
 const refs=['on','off'].map(s=>'release/private-crm-rc1800-backend-auth-photo-owner-scope-'+s);
 for(const ref of refs){
  const actual=readdirSync('.github/workflows').filter(n=>/\.ya?ml$/.test(n)&&filterMatches(pushBranches(readFileSync('.github/workflows/'+n,'utf8')),ref)).sort();
  assert.deepEqual(actual,['private-photo-scope-switch.yml','whatsapp-production-onboarding-validation.yml']);
 }
 assert.throws(()=>parseDbPin({run:null,source:null,ledger:null}),/receipt_db_apply_not_pinned/);
 const u='00000000-0000-4000-8000-000000000001';
 const payload={actor_profile_id:u,expiresMs:1800000030000,image_id:u,issuedMs:1800000000000,oauth_client_id:u,parent_id:u,source:'enquiry',target_mode:'owner_selected_existing',target_receipt:'a'.repeat(64),user_id:u};
 assert.deepEqual(parseProtectedPayload(JSON.stringify(payload),'on'),payload);
 assert.throws(()=>parseProtectedPayload(JSON.stringify(payload,null,2),'on'),/payload_not_canonical/);
 assert.throws(()=>parseProtectedPayload(JSON.stringify({...payload,z:true}),'on'),/payload_fields/);
 const query=targetMetadataSql(payload);
 for(const needle of ['gc.can_manage_crm','gc.binding_mode=\'profile\'','gpt_profile_artist_contexts','artist_state','capability_from_grant','oauth_consents','auth.refresh_tokens','not b.public'])assert.ok(query.includes(needle));
});
