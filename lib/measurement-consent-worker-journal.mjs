// Durable journal for the apex SharedWorker. Resolve writes only after commit.
export function createWorkerConsentJournal({ indexedDB, locks }) {
  let opening;
  function database() {
    if (!opening) {
      const attempt = new Promise((resolve,reject)=>{
      const request=indexedDB.open('vishar-measurement-consent-v1',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('journal');
      let abandoned=false;
      request.onsuccess=()=>{if(abandoned)request.result.close();else resolve(request.result)};
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>{abandoned=true;reject(new Error('Journal blocked'))};
      });
      opening=attempt;
      attempt.catch(()=>{if(opening===attempt)opening=undefined});
    }
    return opening;
  }
  async function transaction(mode,value) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('journal',mode);
      const store=tx.objectStore('journal');
      const request=mode==='readonly'?store.get('state'):store.put(value,'state');
      tx.oncomplete=()=>resolve(request.result);
      tx.onerror=()=>reject(tx.error);
      tx.onabort=()=>reject(tx.error||new Error('Journal aborted'));
    });
  }
  return Object.freeze({
    async pending(){try{return await transaction('readonly')!=='clear'}catch{return true}},
    begin:()=>transaction('readwrite','pending'),
    finish:()=>transaction('readwrite','clear'),
    async exclusive(task){
      if (!locks || typeof locks.request!=='function') return null;
      try{return await locks.request('vishar-measurement-consent-v1',{mode:'exclusive'},task)}catch{return null}
    },
  });
}
