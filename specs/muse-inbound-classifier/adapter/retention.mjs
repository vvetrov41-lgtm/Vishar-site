// Logical data minimization for scoped synthetic deliveries only.
// Do not claim physical erasure from SQLite WAL, filesystem or backups.
// Keep bounded decision/replay metadata; original message remains in CRM.
import {audit,nowIso} from './db.mjs';
import {bumpGeneration} from './intake.mjs';
export function scrubScopedPayload(db,dedupKey){
 const row=db.prepare('SELECT t.payload_json FROM tasks t JOIN crm_admissions a ON a.dedup_key=t.dedup_key WHERE t.dedup_key=?').get(dedupKey);
 if(!row)throw Error('scope_denied');
 const payload=JSON.parse(row.payload_json);
 db.prepare('UPDATE tasks SET payload_json=?,redactions_json=NULL WHERE dedup_key=?')
 .run(JSON.stringify({context_fresh:payload.context_fresh===true}),dedupKey);
 db.prepare('DELETE FROM provider_map WHERE dedup_key=?').run(dedupKey);
}
// Explicit local maintenance candidate, no timer or endpoint. Expired
// unconfirmed work remains visible as stale in CRM; never claim completion.
// The caller must supply an approved retention interval and bounded batch.
export function sweepScopedRetention(db,{maxAgeHours,limit=20}={}){
 if(!Number.isInteger(maxAgeHours)||maxAgeHours<24||maxAgeHours>720||
 !Number.isInteger(limit)||limit<1||limit>50)throw Error('invalid_retention_policy');
 const now=nowIso(),cutoff=new Date(Date.parse(now)-maxAgeHours*3600000).toISOString();
 db.exec('BEGIN IMMEDIATE');
 try{
  const rows=db.prepare("SELECT t.dedup_key,t.status FROM tasks t JOIN crm_admissions a ON a.dedup_key=t.dedup_key WHERE t.created_at<=? AND (t.redactions_json IS NOT NULL OR json_extract(t.payload_json,'$.text') IS NOT NULL OR EXISTS(SELECT 1 FROM provider_map p WHERE p.dedup_key=t.dedup_key)) AND (t.status<>'claimed' OR t.lease_until<=?) ORDER BY t.created_at,t.dedup_key LIMIT ?").all(cutoff,now,limit);
  let stale=0;
  for(const row of rows){
   scrubScopedPayload(db,row.dedup_key);
   if(!['done','revoked','stale','superseded'].includes(row.status)){
    db.prepare("UPDATE tasks SET status='stale',result_json=NULL,routing=NULL,routing_reason=NULL,claimed_by=NULL,lease_until=NULL,phase=NULL,updated_at=? WHERE dedup_key=?").run(now,row.dedup_key);
    audit(db,row.dedup_key,row.status,'stale','retention');stale++;
   }
  }
  if(stale)bumpGeneration(db);
  db.exec('COMMIT');
  return {scrubbed:rows.length,stale};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
