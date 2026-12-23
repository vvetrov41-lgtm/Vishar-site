// Pure policy candidate for already classified synthetic evidence. No text
// classifier, provider access, SQL, mutation or authorization implementation.
// The real server must derive all inputs under the final cancellation lock.
const valid = s => typeof s==='string' && s.length>0 && s.length<=512;
const stamp = n => Number.isSafeInteger(n) && n>=0;
const channels = ['email','whatsapp','instagram'];
const keep = reason => ({outcome:'keep_scheduled',reason});
export function evaluateReplyEvidence(occurrence,evidence,context) {
  if(context?.enabled!==true)return keep('disabled');
  if(!occurrence||occurrence.purpose!=='post_session_checkin'||occurrence.state!=='pending'||occurrence.attemptCount!==0||
    occurrence.finalCompleted!==true||occurrence.newerRelevantSession!==false||
    occurrence.canCancel!==true||occurrence.hasDeliveryArtifact!==false||context.locked!==true||
    !['artistId','clientId','sessionId','jobId','revision'].every(k=>valid(occurrence[k]))||
    context.revision!==occurrence.revision||!stamp(occurrence.finishedAt)||!stamp(context.cutoffAt)||
    context.cutoffAt<=occurrence.finishedAt)return keep('occurrence_unverified');
  // An incomplete source may hide a newer concern. No positive assertion is
  // made from a metadata-only or truncated source. Coverage must be derived
  // by the server; this model does not establish it for any channel.
  if(context.coverageComplete!==true||!Array.isArray(evidence))return keep('coverage_unavailable');
  const seen=new Map();
  for(const e of evidence) {
    if(!e||!channels.includes(e.channel)||!valid(e.providerId)||
      !valid(e.artistId)||!valid(e.clientId)||!valid(e.conversationId)||
      e.artistId!==occurrence.artistId||e.clientId!==occurrence.clientId||
      e.linkVerified!==true||e.inboundContact!==true||e.providerTimeVerified!==true||
      e.bodyProvenanceVerified!==true||!stamp(e.providerAt)||
      !valid(e.classifierVersion)||!valid(e.classification)||e.providerAt>=context.cutoffAt)return keep('evidence_unverified');
    const key=JSON.stringify([e.channel,e.providerId]);
    const canonical=JSON.stringify([e.conversationId,e.artistId,e.clientId,e.providerAt,e.classification,e.classifierVersion,e.currentSessionId,e.quoted]);
    if(seen.has(key)&&seen.get(key).canonical!==canonical)return keep('conflicting_duplicate');
    seen.set(key,{canonical,e});
  }
  const relevant=[...seen.values()].map(v=>v.e).filter(e=>e.providerAt>occurrence.finishedAt&&e.providerAt<context.cutoffAt);
  if(relevant.some(e=>e.classification==='concern'||e.classification==='mixed'))return keep('human_followup');
  // Unknown, ambiguous or quoted relevant text prevents automatic suppression
  // even if another reply appears positive. Unrelated verified content is OK.
  if(relevant.some(e=>e.quoted!==false||!['positive','unrelated'].includes(e.classification)))return keep('ambiguous_reply');
  const positives=relevant.filter(e=>e.classification==='positive');
  if(positives.some(e=>e.currentSessionId!==occurrence.sessionId))return keep('session_unverified');
  const positive=positives.sort((a,b)=>b.providerAt-a.providerAt||a.channel.localeCompare(b.channel)||a.providerId.localeCompare(b.providerId))[0];
  if(!positive)return keep('no_qualifying_reply');
  return {outcome:'candidate_skip',reason:'client_already_updated',revision:occurrence.revision,
    evidence:{channel:positive.channel,providerId:positive.providerId,classifierVersion:positive.classifierVersion}};
}
