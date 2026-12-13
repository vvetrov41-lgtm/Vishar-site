// Presentation boundary for the CRM inbound review panel. Not authorization.
const channels = ['gmail','whatsapp','instagram'];
const categories = ['new_enquiry','potential_client','existing_client','business_operations','personal','marketing_spam','uncertain'];
const plain = x => x && typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype;
const failure = reason => ({state:'unavailable',reason,rows:[],emptyConfirmed:false});
export function inboxView(snapshot, artistId) {
  if (typeof artistId !== 'string' || !artistId || !plain(snapshot) || snapshot.artist_id !== artistId)
    return failure('scope_unverified');
  if (!Array.isArray(snapshot.rows) || !plain(snapshot.coverage) || snapshot.rows.length > 200)
    return failure('invalid_snapshot');
  const seen = new Set();
  const rows = [];
  for (const row of snapshot.rows) {
    if (!plain(row) || row.artist_id !== artistId || !channels.includes(row.channel) ||
        typeof row.id !== 'string' || !row.id || seen.has(row.id)) return failure('invalid_row');
    seen.add(row.id);
    const suggestion = row.decision_state === 'shadow_suggestion' && categories.includes(row.category) && row.category !== 'uncertain';
    rows.push({id:row.id,channel:row.channel,category:suggestion?row.category:'uncertain',
      reviewRequired:!suggestion,visible:true});
  }
  const coverage = channels.map(channel=>({channel,state:['fresh','partial','unavailable'].includes(snapshot.coverage[channel])?snapshot.coverage[channel]:'unavailable'}));
  const complete = snapshot.complete === true && coverage.every(c=>c.state==='fresh');
  return {state:complete?'ready':'partial',rows,coverage,emptyConfirmed:complete && rows.length===0};
}
