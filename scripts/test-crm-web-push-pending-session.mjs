import assert from 'node:assert/strict';
import {requestWebPush} from '../admin/src/lib/web-push/request.mjs';
const expected={actorProfileId:'owner',artistId:'artist',sessionId:'session'};
const token='x.'+Buffer.from(JSON.stringify({session_id:'session'})).toString('base64url')+'.signature';
const session={data:{session:{access_token:token}},error:null};
let release,live=true,dispatch=0;
const fetcher=async()=>{dispatch++;return Response.json({accepted:true})};
const p=requestWebPush({getSession:()=>new Promise(resolve=>{release=resolve}),fetcher,method:'POST',body:{action:'register',expected},expected,isCurrent:()=>live});
// Simulate component cleanup while the actual API is awaiting getSession.
live=false;release(session);
await assert.rejects(p,/web_push_stale_session/);
assert.equal(dispatch,0);
live=true;
assert.deepEqual(await requestWebPush({getSession:async()=>session,fetcher,method:'POST',body:{action:'register',expected},expected,isCurrent:()=>live}),{accepted:true});
assert.equal(dispatch,1);
console.log('PASS actual pending getSession/unmount cancels before dispatch; live same-session control dispatches once');
