import { createConsentCoordinator } from './measurement-consent-coordinator.mjs';
import { createWorkerConsentJournal } from './measurement-consent-worker-journal.mjs';
import { attachConsentPort } from './measurement-consent-port.mjs';
import { validate } from './measurement-consent.mjs';

// Dormant entry point. Serve only from the authoritative apex origin.
export function installConsentWorker(scope) {
  if (scope.location.origin !== 'https://vishartattoo.com') return false;
  const endpoint = new URL('/api/measurement-consent',scope.location.origin);
  async function request(options={}) {
    const response=await scope.fetch(endpoint,{credentials:'include',cache:'no-store',redirect:'error',...options});
    if (!response.ok) throw Error('Consent authority unavailable');
    const body=await response.json();
    if (body?.ok!==true) throw Error('Consent authority rejected request');
    return body;
  }
  const journal=createWorkerConsentJournal({indexedDB:scope.indexedDB,locks:scope.navigator?.locks});
  const coordinator=createConsentCoordinator({
    journal,
    read:async()=>validate((await request()).choice),
    write:async choice=>{await request({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(choice)})},
  });
  scope.onconnect=event=>{for(const port of event.ports)attachConsentPort(port,coordinator)};
  return true;
}
