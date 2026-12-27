// Candidate only. No endpoint, credentials, service binding or activation.
// Caller must use the existing authenticated CRM owner session, verified server-side.
import { parseGeoHubExport, mergeGeoHubExport } from './marketing-geo-import.mjs';
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const need = (ok,why) => { if(!ok) throw new Error(why); };
const key = e => JSON.stringify([e.property,e.source,e.record.run_id]);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST=/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
export async function importGeoCandidate(input,{actorId,artistId,rpc,now=Date.now,expectedProperty,expectedWeek}) {
  need(UUID.test(actorId)&&UUID.test(artistId)&&typeof rpc==='function','not_authenticated');
  const document=await parseGeoHubExport(input);
  need(expectedProperty===undefined||document.property===expectedProperty,'property_not_selected');
  need(expectedWeek===undefined||document.period.start===expectedWeek,'week_not_selected');
  // The week has to be closed in UTC, not merely shaped as a week.
  need(document.period.end < new Date(now()).toISOString().slice(0,10),'week_not_closed');
  need(document.records.length>0,'no_measurements');
  const domains=document.records[0].domains;
  need(document.records.every(r=>same(r.domains,domains)),'domain_not_admitted');
  const scope={p_actor:actorId,p_artist:artistId,p_property:document.property};
  // No arbitrary property/artist selection: the database verifies owner and its registry.
  const snapshot=await rpc('marketing_geo_snapshot_candidate',{...scope,p_project:document.profile,p_domains:domains});
  need(snapshot&&snapshot.artist_id===artistId&&snapshot.property===document.property
    &&snapshot.project===document.profile&&/^(0|[1-9][0-9]*)$/.test(snapshot.generation)
    &&Array.isArray(snapshot.domains)&&snapshot.domains.length>0&&snapshot.domains.every(h=>typeof h==='string'&&HOST.test(h))
    &&same(snapshot.domains,[...new Set(snapshot.domains)].sort())
    &&Array.isArray(snapshot.entries)&&snapshot.entries.length<=5000,'not_admitted');
  need(document.records.every(r=>same(r.domains,snapshot.domains)),'domain_not_admitted');
  const held=new Map(snapshot.entries.map(e=>[key(e),e]));
  need(held.size===snapshot.entries.length,'invalid_snapshot');
  const {held:next,...counts}=await mergeGeoHubExport(held,document,{artistId,admission:snapshot});
  // Always make one CAS call, including a replay; it rechecks actor and property under lock.
  // Never automatically retry an uncertain commit; exact resend is safe after readback.
  const result=await rpc('marketing_geo_commit_candidate',{...scope,p_generation:snapshot.generation,p_entries:[...next.values()]});
  const generation=(BigInt(snapshot.generation)+BigInt(counts.added+counts.replaced>0?1:0)).toString();
  need(result&&same(Object.keys(result).sort(),['added_rows','generation','generation_before','property','superseded_rows'])
    &&result.property===document.property&&result.generation_before===snapshot.generation&&result.generation===generation
    &&result.added_rows===counts.added+counts.replaced&&result.superseded_rows===counts.replaced,'commit_unconfirmed');
  return {...counts,property:document.property,generation};
}
