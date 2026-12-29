// Before any canary resolution/consume, admit only an exact already-authenticated
// owner test tuple, in a bounded private configuration window. The existing
// database owner/object/one-use permit still decides; this grants no authority.
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA = /^[a-f0-9]{64}$/;
const validId = x=>typeof x==='string'&&x.length===36&&ID.test(x);
export async function photoCanaryScope(env,actor,args,clock=()=>Date.now()) {
  try {
    if (env?.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED!=='true'||env?.MCP_PRIVATE_IMAGE_PREVIEW_ENABLED!=='false'||!actor||!validId(actor.userId)||typeof actor.clientId!=='string'||!actor.clientId||actor.clientId.length>256||!args||!['enquiry','project','message'].includes(args.source)||!validId(args.parent_id)||!validId(args.image_id)) return null;
    // This config contains no raw IDs, accepts at most two exact digests and is
    // absent on the ordinary deployment. An explicit original must not decode.
    if(args.representation==='original'||typeof env.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE!=='string'||env.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE.length>512) return null;
    const token=env.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE;
    const scope=JSON.parse(token), now=clock();
    if(!scope||Object.keys(scope).sort().join(',')!=='expiresMs,issuedMs,subjects,v'||scope.v!==1||!Number.isSafeInteger(now)||!Number.isSafeInteger(scope.issuedMs)||!Number.isSafeInteger(scope.expiresMs)||scope.issuedMs>now||now>=scope.expiresMs||scope.expiresMs-scope.issuedMs>30*60*1000||!Array.isArray(scope.subjects)||scope.subjects.length<1||scope.subjects.length>2||scope.subjects.some(x=>typeof x!=='string'||x.length!==64||!SHA.test(x))||new Set(scope.subjects).size!==scope.subjects.length)return null;
    const tuple=JSON.stringify(['vishar-photo-canary-scope-v1',actor.userId.toLowerCase(),actor.clientId,args.source,args.parent_id.toLowerCase(),args.image_id.toLowerCase()]);
    const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(tuple)))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const stillAllowed=()=>{
      try {
        const current=clock();
        return env.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_ENABLED==='true'&&env.MCP_PRIVATE_IMAGE_PREVIEW_ENABLED==='false'&&env.MCP_PRIVATE_IMAGE_PREVIEW_CANARY_SCOPE===token&&Number.isSafeInteger(current)&&current>=now&&current<scope.expiresMs;
      } catch { return false; }
    };
    return scope.subjects.includes(digest)&&stillAllowed()?{stillAllowed}:null;
  }catch{return null;}
}
