// Isolated synthetic adapter around the reviewed-to-be journal reducer.
// This is not installed CRM code. Receipt/authentication is a host prerequisite.
import {journalTransition,inspectJournal} from './admitted-journal-model.mjs';
const fields=['actorId','artistId','sessionId','jobId'];
const valid=v=>typeof v==='string'&&v.length>0&&v.length<=512;
const keyFor=s=>fields.every(k=>valid(s?.[k]))?JSON.stringify(fields.map(k=>s[k])):null;
const unavailable=()=>({outcome:'unavailable'});
export function createAdmittedJournalStore(indexedDB,name){
  function open(){return new Promise((resolve,reject)=>{
    let abandoned=false;
    const req=indexedDB.open(name,1);
    req.onupgradeneeded=e=>{if(abandoned||e.oldVersion!==0){req.transaction.abort();return;}req.result.createObjectStore('admitted-attempts');};
    req.onblocked=()=>{abandoned=true;reject(Error('blocked'));};
    req.onerror=()=>reject(Error('unavailable'));
    req.onsuccess=()=>{const db=req.result;if(abandoned){db.close();return;}db.onversionchange=()=>db.close();resolve(db);};
  });}
  async function execute(scope,request,observation){
    let key,command,view,scopeCopy,db;
    try{
      // Snapshot before any asynchronous open; caller mutation after submission
      // cannot silently change the record or receipt. Host still must recheck
      // current authenticated epoch after the transaction before using result.
      scopeCopy=structuredClone(scope);key=keyFor(scopeCopy);if(!key)return unavailable();
      command=request===undefined?undefined:structuredClone(request);
      view=structuredClone(observation);
      db=await open();
      return await new Promise(resolve=>{
        const writing=command!==undefined;
        const tx=writing?db.transaction('admitted-attempts','readwrite',{durability:'strict'}):db.transaction('admitted-attempts','readonly');
        let result=unavailable();
        tx.onabort=()=>resolve(unavailable());tx.onerror=()=>resolve(unavailable());tx.oncomplete=()=>resolve(result);
        if(writing&&tx.durability!=='strict'){tx.abort();return;}
        const store=tx.objectStore('admitted-attempts');const get=store.get(key);
        get.onsuccess=()=>{
          try{
            const prior=get.result;
            if(!writing){result=inspectJournal(scopeCopy,prior);return;}
            const step=journalTransition(scopeCopy,prior,command,view);
            if(step.outcome==='unavailable')return;
            store.put(step.record,key);
            result={outcome:step.outcome,record:step.record};
          }catch{tx.abort();}
        };
      });
    }catch{return unavailable();}finally{db?.close();}
  }
  return Object.freeze({read:scope=>execute(scope),transition:(scope,request,observation)=>execute(scope,request,observation)});
}
