// Candidate for the existing Worker projection, not a new provider call.
// The receipt is computed from the exact serialized envelope passed to runTask.
// It carries no message body, provider credential, or client identity.
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest(
  'SHA-256', new TextEncoder().encode(value))), b => b.toString(16).padStart(2,'0')).join('');

export async function projectedTimelineReceipt(serialized) {
  if (typeof serialized !== 'string' || serialized.length > 11000) return null;
  let data;
  try { data=JSON.parse(serialized)?.untrusted_crm_data; } catch { return null; }
  const rows=data?.timeline;
  if (!Array.isArray(rows) || rows.length<1 || rows.length>20) return null;
  const result=[];
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    if (!row || typeof row.source!=='string' || !row.source || row.source.length>32 ||
        typeof row.occurred_at!=='string' || !row.occurred_at || row.occurred_at.length>40 ||
        (row.direction!=null && !['inbound','outbound'].includes(row.direction)) ||
        (row.text!=null && (typeof row.text!=='string' || row.text.length>1000))) return null;
    result.push({position:i+1,source:row.source,direction:row.direction??null,
      occurred_at:row.occurred_at,sha256:typeof row.text==='string'?await digest(row.text):null});
  }
  return result;
}

// No second inference, no extra provider disclosure. Only exact service RPC
// capture and completion receipts can become authoritative; missing/invalid
// capture leaves the existing summary and advisory classification unchanged.
export async function captureReplyEvent(rpc,job,serialized) {
  const timeline=await projectedTimelineReceipt(serialized);
  if (!timeline || !job?.job_id || !job?.lease_token) return null;
  try {
    const result=await rpc('service_capture_reply_event_v1',{p_job_id:job.job_id,
      p_lease_token:job.lease_token,p_timeline:timeline});
    return result?.status==='captured' && typeof result.capture_id==='string' ? result.capture_id : null;
  } catch { return null; }
}
export async function recordReplyEvent(rpc,job,captureId,completed,replyState) {
  if (completed?.status!=='succeeded' || !captureId ||
      !['reply_required','no_reply_needed'].includes(replyState)) return {status:'not_admitted'};
  try {
    return await rpc('service_record_reply_event_v1',{p_job_id:job.job_id,
      p_capture_id:captureId,p_reply_state:replyState});
  } catch { return {status:'unavailable'}; }
}
