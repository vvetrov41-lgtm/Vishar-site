// Pure journal lifecycle candidate. No RPC, storage, network or CRM mounting.
// The caller must authenticate and validate authoritative server receipts;
// this reducer only specifies an atomic local compare-and-set transition.
const scopeFields = ['actorId','artistId','sessionId','jobId'];
const admissionFields = [...scopeFields,'revision','admissionChallenge'];
const attemptFields = [...admissionFields,'operationId'];
const valid = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const generation = v => Number.isSafeInteger(v) && v > 0;
const eq = (a,b,fields) => Boolean(a && b && fields.every(k=>valid(a[k])&&a[k]===b[k]));
const sameAdmission = (a,b) => eq(a,b,admissionFields) && generation(a.generation) && a.generation===b.generation;
const sameAttempt = (a,b) => sameAdmission(a,b)&&eq(a,b,attemptFields);
const pick = (a,fields) => Object.fromEntries([...fields,'generation'].map(k=>[k,a[k]]));
const refuse = record => ({record,outcome:'unavailable'});
// Storage reads are validated and projected to allowlisted fields. An unknown
// record format is never accepted as absence and is never silently overwritten.
export function inspectJournal(scope,record) {
  if(!eq(scope,scope,scopeFields))return {outcome:'unavailable'};
  if(record===undefined)return {outcome:'missing'};
  if(record?.schema!==1||!['admitted','pending'].includes(record.state)||
    !eq(record.admission,scope,scopeFields)||!sameAdmission(record.admission,record.admission)||
    (record.state==='pending'&&(!sameAdmission(record.attempt,record.admission)||!sameAttempt(record.attempt,record.attempt)))||
    (record.state==='admitted'&&record.attempt!=null))return {outcome:'unavailable'};
  const projected={schema:1,state:record.state,admission:pick(record.admission,admissionFields)};
  if(record.state==='pending')projected.attempt=pick(record.attempt,attemptFields);
  return {outcome:'read',record:projected};
}
export function journalTransition(scope,record,request,observation) {
  // Current scope/revision/generation comes from authenticated host observation,
  // not the browser database. Missing record is not an eligible admission.
  if(!eq(scope,observation,scopeFields)||!sameAdmission(observation,observation)||observation.eligible!==true)return refuse(record);
  if(record!==undefined && inspectJournal(scope,record).outcome!=='read')return refuse(record);
  if(request?.action==='install') {
    // An explicit, matched recovery receipt may install an admission only on
    // missing storage or advance an unused admission by compare-and-set.
    const receipt=request.receipt;
    if(receipt?.outcome!=='admitted'||!sameAdmission(receipt,observation)||request.challenge!==receipt.admissionChallenge)return refuse(record);
    if(record?.state==='pending')return refuse(record);
    if(record && (!sameAdmission(request.expected,record.admission)||receipt.generation<=record.admission.generation))return refuse(record);
    if(!record&&request.expected!==null)return refuse(record);
    return {record:{schema:1,state:'admitted',admission:pick(receipt,admissionFields)},outcome:'installed'};
  }
  if(request?.action==='reserve') {
    if(record?.state!=='admitted'||!sameAdmission(record.admission,observation)||!sameAdmission(request.attempt,record.admission)||!sameAttempt(request.attempt,request.attempt))return refuse(record);
    return {record:{schema:1,state:'pending',admission:pick(record.admission,admissionFields),attempt:pick(request.attempt,attemptFields)},outcome:'stored'};
  }
  if(request?.action==='replaceRetired') {
    // Retirement is NOT inferred from a timeout or an empty observation. A
    // server receipt must prove exactly the stored unbound attempt is retired.
    // This does not settle committed bindings; leave those to the SQL protocol.
    if(record?.state!=='pending'||!sameAttempt(request.expected,record.attempt))return refuse(record);
    const receipt=request.receipt;
    if(receipt?.outcome!=='retired_admission'||!sameAttempt(receipt.retiredAttempt,record.attempt)||
      !sameAdmission(receipt.currentAdmission,observation)||receipt.currentAdmission.generation<=record.admission.generation||
      !valid(request.refreshId)||request.refreshId!==receipt.refreshId)return refuse(record);
    return {record:{schema:1,state:'admitted',admission:pick(receipt.currentAdmission,admissionFields)},outcome:'retired'};
  }
  return refuse(record);
}
