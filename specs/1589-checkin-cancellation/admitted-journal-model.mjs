// Pure journal lifecycle candidate. No RPC, storage, network or CRM mounting.
// The caller must authenticate and validate authoritative server receipts;
// this reducer only specifies an atomic local compare-and-set transition.
const scopeFields = ['actorId','artistId','sessionId','jobId'];
const admissionFields = [...scopeFields,'revision','admissionChallenge'];
const attemptFields = [...admissionFields,'operationId'];
const valid = v => typeof v === 'string' && v.length > 0 && v.length <= 512;
const generation = v => Number.isSafeInteger(v) && v > 0;
const stamp = v => Number.isSafeInteger(v) && v >= 0;
const live = v => v?.clockFresh===true && stamp(v.serverNow) && v.serverNow<v.validUntil;
const eq = (a,b,fields) => Boolean(a && b && fields.every(k=>valid(a[k])&&a[k]===b[k]));
const sameAdmission = (a,b) => eq(a,b,admissionFields) && generation(a.generation) && a.generation===b.generation && stamp(a.validUntil) && a.validUntil===b.validUntil;
const sameAttempt = (a,b) => sameAdmission(a,b)&&eq(a,b,attemptFields);
const pick = (a,fields) => Object.fromEntries([...fields,'generation','validUntil'].map(k=>[k,a[k]]));
const refuse = record => ({record,outcome:'unavailable'});
// Storage reads are validated and projected to allowlisted fields. An unknown
// record format is never accepted as absence and is never silently overwritten.
export function inspectJournal(scope,record) {
  if(!eq(scope,scope,scopeFields))return {outcome:'unavailable'};
  if(record===undefined)return {outcome:'missing'};
  if(record?.schema!==2||!['admitted','pending','settled'].includes(record.state)||
    !eq(record.admission,scope,scopeFields)||!sameAdmission(record.admission,record.admission)||
    (['pending','settled'].includes(record.state)&&(!sameAdmission(record.attempt,record.admission)||!sameAttempt(record.attempt,record.attempt)))||
    (record.state==='admitted'&&record.attempt!=null)||
    (record.state==='settled'&&(!['safe_to_confirm_again','cancelled'].includes(record.settlement?.outcome)||!valid(record.settlement?.currentRevision)))||
    (record.state!=='settled'&&record.settlement!=null))return {outcome:'unavailable'};
  const projected={schema:2,state:record.state,admission:pick(record.admission,admissionFields)};
  if(record.state!=='admitted')projected.attempt=pick(record.attempt,attemptFields);
  if(record.state==='settled')projected.settlement={outcome:record.settlement.outcome,currentRevision:record.settlement.currentRevision};
  return {outcome:'read',record:projected};
}
export function journalTransition(scope,record,request,observation) {
  // Current scope/revision/generation comes from authenticated host observation,
  // not the browser database. Missing record is not an eligible admission.
  if(record!==undefined && inspectJournal(scope,record).outcome!=='read')return refuse(record);
  // An own committed binding may be restored after admission expiry or a
  // changed revision. It remains pending; restoration never prepares/cancels.
  if(request?.action==='restoreBound') {
    const receipt=request.receipt, original=receipt?.originalAttempt;
    if(!eq(scope,observation,scopeFields)||observation.recovery!=='pending'||
      receipt?.outcome!=='pending'||!valid(request.challenge)||request.challenge!==receipt.challenge||
      !valid(receipt.currentRevision)||receipt.currentRevision!==observation.currentRevision||
      !sameAttempt(original,original)||!eq(original,scope,scopeFields)||
      !sameAttempt(original,observation.originalAttempt)||record!==undefined||request.expected!==null)return refuse(record);
    return {record:{schema:2,state:'pending',admission:pick(original,admissionFields),attempt:pick(original,attemptFields)},outcome:'restored'};
  }
  if(request?.action==='settleBound') {
    const receipt=request.receipt, proof=observation?.settlement;
    if(record?.state!=='pending'||!sameAttempt(request.expected,record.attempt)||
      !eq(scope,observation,scopeFields)||!sameAttempt(receipt,record.attempt)||
      !sameAttempt(proof,record.attempt)||!['cancelled','safe_to_confirm_again'].includes(receipt.outcome)||
      proof.outcome!==receipt.outcome||!valid(request.refreshId)||request.refreshId!==receipt.refreshId||
      !valid(receipt.currentRevision)||proof.currentRevision!==receipt.currentRevision||
      observation.currentRevision!==receipt.currentRevision||
      !generation(request.epoch)||request.epoch!==observation.epoch)return refuse(record);
    // Persist terminal proof rather than deleting. Host must independently
    // validate both responses and recheck current epoch after storage.
    return {record:{schema:2,state:'settled',admission:pick(record.admission,admissionFields),
      attempt:pick(record.attempt,attemptFields),settlement:{outcome:receipt.outcome,currentRevision:receipt.currentRevision}},outcome:'settled'};
  }
  if(!eq(scope,observation,scopeFields)||!sameAdmission(observation,observation)||observation.eligible!==true||!live(observation))return refuse(record);
  if(request?.action==='install') {
    // An explicit, matched recovery receipt may install an admission only on
    // missing storage or advance an unused admission by compare-and-set.
    const receipt=request.receipt;
    if(receipt?.outcome!=='admitted'||!sameAdmission(receipt,observation)||request.challenge!==receipt.admissionChallenge)return refuse(record);
    if(record?.state==='pending'||record?.settlement?.outcome==='cancelled')return refuse(record);
    if(record?.state==='settled'&&!sameAttempt(request.expectedAttempt,record.attempt))return refuse(record);
    if(record && (!sameAdmission(request.expected,record.admission)||receipt.generation<=record.admission.generation))return refuse(record);
    if(!record&&request.expected!==null)return refuse(record);
    return {record:{schema:2,state:'admitted',admission:pick(receipt,admissionFields)},outcome:'installed'};
  }
  if(request?.action==='reserve') {
    if(record?.state!=='admitted'||!sameAdmission(record.admission,observation)||!sameAdmission(request.attempt,record.admission)||!sameAttempt(request.attempt,request.attempt))return refuse(record);
    return {record:{schema:2,state:'pending',admission:pick(record.admission,admissionFields),attempt:pick(request.attempt,attemptFields)},outcome:'stored'};
  }
  if(request?.action==='replaceRetired') {
    // Retirement is NOT inferred from a timeout or an empty observation. A
    // server receipt must prove exactly the stored unbound attempt is retired.
    // refreshId is correlation, not a reusable mutation capability; exact CAS
    // plus the authenticated host observation epoch fences a delayed response.
    // This does not settle committed bindings; leave those to the SQL protocol.
    if(record?.state!=='pending'||!sameAttempt(request.expected,record.attempt))return refuse(record);
    const receipt=request.receipt;
    if(receipt?.outcome!=='retired_admission'||!sameAttempt(receipt.retiredAttempt,record.attempt)||
      !sameAdmission(receipt.currentAdmission,observation)||receipt.currentAdmission.generation<=record.admission.generation||
      !valid(request.refreshId)||request.refreshId!==receipt.refreshId||
      !generation(request.epoch)||request.epoch!==observation.epoch)return refuse(record);
    return {record:{schema:2,state:'admitted',admission:pick(receipt.currentAdmission,admissionFields)},outcome:'retired'};
  }
  return refuse(record);
}
