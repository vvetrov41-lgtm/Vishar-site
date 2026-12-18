// Single-owner message protocol. Run only inside the authoritative apex worker.
// Ports carry preferences, never identifiers or arbitrary fetch requests.
export function attachConsentPort(port, coordinator) {
  port.onmessage = async ({data}) => {
    if (!data || !Number.isSafeInteger(data.id) || data.id < 1) return;
    let choice = null;
    try {
      if (data.op === 'refresh') choice = await coordinator.refresh();
      else if (data.op === 'save') choice = await coordinator.save(data.choice);
      else return;
    } catch {}
    port.postMessage({id:data.id,choice});
  };
  port.start?.();
}
export function createConsentPortClient(port, {timeoutMs=3000}={}) {
  let id=0, generation=0, closed=false;
  const pending=new Map();
  function finish(key,value) {
    const entry=pending.get(key);
    if (!entry) return;
    pending.delete(key);
    clearTimeout(entry.timer);
    entry.resolve(entry.generation===generation && !closed ? value : null);
  }
  port.onmessage=({data})=>{
    if (data && Number.isSafeInteger(data.id)) finish(data.id,data.choice??null);
  };
  function close() {
    closed=true;
    for (const key of pending.keys()) finish(key,null);
    port.close?.();
  }
  port.onmessageerror=close;
  port.start?.();
  function request(op,choice) {
    if (closed) return Promise.resolve(null);
    if (op==='save') {
      generation++;
      for (const key of pending.keys()) finish(key,null);
    }
    const key=++id;
    return new Promise(resolve=>{
      const timer=setTimeout(()=>finish(key,null),timeoutMs);
      pending.set(key,{resolve,timer,generation});
      try {port.postMessage({id:key,op,choice});} catch {finish(key,null);}
    });
  }
  return Object.freeze({refresh:()=>request('refresh'),save:choice=>request('save',choice),close});
}
