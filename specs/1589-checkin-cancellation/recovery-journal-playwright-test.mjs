// Synthetic persistent-profile browser test, using the CRM's locked Playwright.
// No CRM origin, account, provider, or existing browser profile is contacted.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../../admin/package.json', import.meta.url));
const mode = process.argv[2] ?? 'webkit';
const ephemeral = process.argv.includes('--ephemeral');
assert(['webkit', 'chromium'].includes(mode));
const { [mode]: browserType } = require('playwright-core');
const profile = await mkdtemp(join(tmpdir(), 'vishar-journal-test-'));
const source = await readFile(new URL('./recovery-journal-store.mjs', import.meta.url));
const admittedStore = await readFile(new URL('./admitted-journal-store.mjs', import.meta.url));
const admittedModel = await readFile(new URL('./admitted-journal-model.mjs', import.meta.url));
const confirmationModel = await readFile(new URL('./confirmed-attempt-model.mjs', import.meta.url));
// Bundle the actual typed application controller and transport, with the
// exact canonical IndexedDB store. All RPC responses below are synthetic.
const bundle=await require('esbuild').build({stdin:{
  contents:"export * from './admin/src/lib/scheduled-checkin-cancellation.ts'; export * from './admin/src/lib/scheduled-checkin-controller.ts'; export * from './specs/1589-checkin-cancellation/admitted-journal-store.mjs';",
  resolveDir:fileURLToPath(new URL('../../',import.meta.url)),loader:'ts'
},bundle:true,write:false,format:'esm',platform:'browser',target:'es2022'});
const server = createServer((req, res) => {
  if (req.url === '/journal.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(source); }
  else if (req.url === '/admitted-journal-store.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(admittedStore); }
  else if (req.url === '/admitted-journal-model.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(admittedModel); }
  else if (req.url === '/controller.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(bundle.outputFiles[0].text); }
  else if (req.url === '/confirmed-attempt-model.mjs') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(confirmationModel); }
  else if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Synthetic journal test</title>'); }
  else { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const dbName = 'synthetic-journal-test';
const scope = { actorId: 'actor-a', artistId: 'artist-a', sessionId: 'session-a', jobId: 'job-a' };
const first = { ...scope, operationId: 'attempt-a', revision: 'revision-a' };
const second = { ...scope, operationId: 'attempt-b', revision: 'revision-b' };
let context, browser;
async function launch() {
  if (ephemeral) { browser = await browserType.launch({ headless: true }); context = await browser.newContext(); }
  else context = await browserType.launchPersistentContext(profile, { headless: true });
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
}
async function page() { const p = await context.newPage(); await p.goto(origin); return p; }
async function invoke(p, method, args, name = dbName) {
  return p.evaluate(async ({ method, args, name }) => {
    const { createJournalStore } = await import('/journal.mjs');
    return createJournalStore(indexedDB, name)[method](...args);
  }, { method, args, name });
}
try {
  await launch(); const a = await page(), b = await page();
  assert.deepEqual(await invoke(a, 'read', [scope]), { state: 'missing' });
  const result = await Promise.all([invoke(a, 'reserve', [scope, first]), invoke(b, 'reserve', [scope, second])]);
  if (result.every(x => x.state === 'unavailable')) {
    assert.deepEqual(await invoke(a, 'read', [scope]), { state: 'missing' });
    throw new Error(`${mode}: safe refusal but strict IndexedDB durability is unavailable; product compatibility remains blocked`);
  }
  assert.deepEqual(result.map(x => x.state).sort(), ['conflict', 'stored']);
  const winner = result[0].state === 'stored' ? first : second;
  const loser = winner === first ? second : first;
  assert.deepEqual(await invoke(b, 'read', [scope]), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(a, 'reserve', [scope, loser]), { state: 'conflict' });
  assert.deepEqual(await invoke(b, 'read', [{ ...scope, actorId: 'other' }]), { state: 'missing' });
  console.log(`PASS ${mode} atomic first reservation and scope isolation`);
  if (ephemeral) { await a.close(); await b.close(); }
  else { await context.close(); context = undefined; await launch(); }
  const restored = await page();
  assert.deepEqual(await invoke(restored, 'read', [scope]), { state: 'pending', attempt: winner });
  assert.deepEqual(await invoke(restored, 'reserve', [scope, loser]), { state: 'conflict' });
  console.log(`PASS ${mode} ${ephemeral ? 'page close and reopen (not process persistence)' : 'persistent profile restart'}`);
  // Real IDB transaction aborted after add. Fault injection, not a quota or
  // power-loss simulation. The public primitive must not report stored.
  const abortName = 'synthetic-journal-abort';
  const aborted = await restored.evaluate(async ({ scope, first, name }) => {
    const { createJournalStore } = await import('/journal.mjs');
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) { const request = original.apply(this, args); this.transaction.abort(); return request; };
    try { return await createJournalStore(indexedDB, name).reserve(scope, first); }
    finally { IDBObjectStore.prototype.add = original; }
  }, { scope, first, name: abortName });
  assert.deepEqual(aborted, { state: 'unavailable' });
  assert.deepEqual(await invoke(restored, 'read', [scope], abortName), { state: 'missing' });
  console.log(`PASS ${mode} transaction abort leaves no successful reservation`);
  // An incompatible schema/version must refuse instead of treating it as empty.
  await restored.evaluate(async name => {
    await new Promise((resolve, reject) => { const req = indexedDB.open(name, 2); req.onerror = () => reject(req.error); req.onsuccess = () => { req.result.close(); resolve(); }; });
  }, dbName);
  assert.deepEqual(await invoke(restored, 'read', [scope]), { state: 'unavailable' });
  assert.deepEqual(await invoke(restored, 'reserve', [scope, loser]), { state: 'unavailable' });
  console.log(`PASS ${mode} incompatible journal version fails closed`);
  // A new isolated database is not proof that a previous attempt never existed.
  assert.deepEqual(await invoke(restored, 'read', [scope], 'synthetic-journal-new'), { state: 'missing' });
  console.log(`PASS ${mode} new storage is missing, never authoritative clear`);
  // Full expanded local record and synthetic receipt ordering. The receipts
  // and transport below are test doubles, never server authorization.
  const expandedName='synthetic-admitted-journal';
  const admit={...scope,revision:'rev-1',generation:1,validUntil:100,admissionChallenge:'recovery-1'};
  const next={...scope,revision:'rev-2',generation:2,validUntil:100,admissionChallenge:'recovery-2'};
  const attempt={...admit,operationId:'operation-1'};
  const later={...next,operationId:'operation-2'};
  async function expanded(p,request,observation,name=expandedName){
    return p.evaluate(async ({scope,request,observation,name})=>{
      const {createAdmittedJournalStore}=await import('/admitted-journal-store.mjs');
      const store=createAdmittedJournalStore(indexedDB,name);
      return request?store.transition(scope,request,observation):store.read(scope);
    },{scope,request,observation,name});
  }
  const install={action:'install',receipt:{...admit,outcome:'admitted'},expected:null,challenge:admit.admissionChallenge};
  assert.equal((await expanded(restored,{action:'reserve',attempt},{...admit,eligible:true,clockFresh:true,serverNow:10})).outcome,'unavailable');
  assert.equal((await expanded(restored,install,{...admit,eligible:true,clockFresh:true,serverNow:10})).outcome,'installed');
  const peer=await page();
  const competing={...attempt,operationId:'competing-operation'};
  const race=await Promise.all([expanded(restored,{action:'reserve',attempt},{...admit,eligible:true,clockFresh:true,serverNow:10}),expanded(peer,{action:'reserve',attempt:competing},{...admit,eligible:true,clockFresh:true,serverNow:10})]);
  assert.deepEqual(race.map(x=>x.outcome).sort(),['stored','unavailable']);
  const selected=race.find(x=>x.outcome==='stored').record.attempt;
  assert.deepEqual((await expanded(peer)).record,{schema:2,state:'pending',admission:admit,attempt:selected});
  console.log(`PASS ${mode} expanded admission reservation CAS across tabs`);
  if(ephemeral){await peer.close();await restored.close();}else{await context.close();context=undefined;await launch();}
  const resumed=await page();
  assert.deepEqual((await expanded(resumed)).record.attempt,selected);
  const retire={action:'replaceRetired',epoch:3,expected:selected,refreshId:'refresh-1',receipt:{outcome:'retired_admission',retiredAttempt:selected,currentAdmission:next,refreshId:'refresh-1'}};
  assert.equal((await expanded(resumed,{...retire,receipt:{...retire.receipt,refreshId:'wrong'}},{...next,eligible:true,clockFresh:true,serverNow:10,epoch:3})).outcome,'unavailable');
  assert.equal((await expanded(resumed,retire,{...next,eligible:true,clockFresh:true,serverNow:10,epoch:4})).outcome,'unavailable');
  assert.equal((await expanded(resumed,retire,{...next,eligible:true,clockFresh:true,serverNow:10,epoch:3})).outcome,'retired');
  assert.deepEqual((await expanded(resumed)).record,{schema:2,state:'admitted',admission:next});
  console.log(`PASS ${mode} expanded journal recovery and exact retirement CAS`);
  const calls=await resumed.evaluate(async ({scope,next,later,name})=>{
    const {createAdmittedJournalStore}=await import('/admitted-journal-store.mjs');
    const {runConfirmedAttempt}=await import('/confirmed-attempt-model.mjs');
    const store=createAdmittedJournalStore(indexedDB,name);const calls=[];const view={...later,eligible:true,clockFresh:true,serverNow:10,epoch:1};
    const result=await runConfirmedAttempt(view,{current:()=>view,
      reserve:async attempt=>{calls.push('reserve');const r=await store.transition(scope,{action:'reserve',attempt},view);return r.outcome==='stored'?{state:'stored',attempt:r.record.attempt}:{state:'unavailable'};},
      prepare:async attempt=>{calls.push('prepare');const durable=await store.read(scope);if(durable.record?.attempt.operationId!==attempt.operationId)throw Error('not persisted');throw Error('synthetic lost prepare response');},
      cancel:async()=>{calls.push('cancel');throw Error('unexpected cancel');}});
    return {calls,result,record:(await store.read(scope)).record};
  },{scope,next,later,name:expandedName});
  assert.deepEqual(calls.calls,['reserve','prepare']);assert.equal(calls.result.outcome,'still_uncertain');assert.deepEqual(calls.record.attempt,later);
  assert.equal((await expanded(resumed,retire,{...next,eligible:true,clockFresh:true,serverNow:10,epoch:3})).outcome,'unavailable');
  assert.deepEqual((await expanded(resumed)).record.attempt,later);
  console.log(`PASS ${mode} real durable journal precedes mock transport, lost reply preserves new attempt`);
  // Expiration during an actual IndexedDB commit must not send prepare.
  const expired=await resumed.evaluate(async ({scope,admit,attempt})=>{
    const {createAdmittedJournalStore}=await import('/admitted-journal-store.mjs');
    const {runConfirmedAttempt}=await import('/confirmed-attempt-model.mjs');
    const store=createAdmittedJournalStore(indexedDB,'synthetic-expiring-journal');
    let view={...attempt,eligible:true,epoch:1,clockFresh:true,serverNow:10};
    const installed=await store.transition(scope,{action:'install',receipt:{...admit,outcome:'admitted'},expected:null,challenge:admit.admissionChallenge},view);
    const preExpired=await store.transition(scope,{action:'reserve',attempt},{...view,serverNow:100});
    const calls=[];
    const result=await runConfirmedAttempt(view,{current:()=>view,
      reserve:async a=>{calls.push('reserve');const r=await store.transition(scope,{action:'reserve',attempt:a},view);view={...view,serverNow:100};return {state:r.outcome,attempt:r.record?.attempt};},
      prepare:async()=>{calls.push('prepare');throw Error('unexpected prepare');},
      cancel:async()=>{calls.push('cancel');throw Error('unexpected cancel');}});
    return {installed:installed.outcome,preExpired:preExpired.outcome,calls,result,record:(await store.read(scope)).record};
  },{scope,admit,attempt});
  assert.equal(expired.installed,'installed');assert.equal(expired.preExpired,'unavailable');
  assert.deepEqual(expired.calls,['reserve']);assert.equal(expired.result.outcome,'still_uncertain');
  assert.deepEqual(expired.record.attempt,attempt);
  console.log(`PASS ${mode} admission expiry before or during storage never transmits prepare`);
  const lostName='synthetic-lost-bound-journal';
  const restoreReceipt={outcome:'pending',challenge:'restore-1',currentRevision:'rev-9',originalAttempt:attempt};
  const restoreView={...scope,recovery:'pending',currentRevision:'rev-9',originalAttempt:attempt,serverNow:999};
  const restoreCommand={action:'restoreBound',receipt:restoreReceipt,expected:null,challenge:'restore-1'};
  assert.equal((await expanded(resumed,undefined,undefined,lostName)).outcome,'missing');
  assert.equal((await expanded(resumed,restoreCommand,restoreView,lostName)).outcome,'restored');
  assert.deepEqual((await expanded(resumed,undefined,undefined,lostName)).record,{schema:2,state:'pending',admission:admit,attempt});
  assert.equal((await expanded(resumed,restoreCommand,restoreView,lostName)).outcome,'unavailable');
  console.log(`PASS ${mode} missing journal restores expired own binding with original revision and no fresh admission`);
  const boundReceipt={...attempt,outcome:'safe_to_confirm_again',currentRevision:'rev-9',refreshId:'bound-refresh'};
  const boundView={...scope,currentRevision:'rev-9',epoch:3,settlement:{...attempt,outcome:'safe_to_confirm_again',currentRevision:'rev-9'}};
  const settleCommand={action:'settleBound',expected:attempt,receipt:boundReceipt,refreshId:'bound-refresh',epoch:3};
  assert.equal((await expanded(resumed,settleCommand,{...boundView,settlement:undefined},lostName)).outcome,'unavailable');
  assert.equal((await expanded(resumed,settleCommand,boundView,lostName)).outcome,'settled');
  assert.equal((await expanded(resumed,settleCommand,boundView,lostName)).outcome,'unavailable');
  assert.equal((await expanded(resumed,undefined,undefined,lostName)).record.state,'settled');
  assert.equal((await expanded(resumed,{action:'reserve',attempt},{...admit,eligible:true,clockFresh:true,serverNow:10},lostName)).outcome,'unavailable');
  const freshInstall={action:'install',expected:admit,expectedAttempt:attempt,receipt:{...next,outcome:'admitted'},challenge:next.admissionChallenge};
  assert.equal((await expanded(resumed,freshInstall,{...next,eligible:true,clockFresh:true,serverNow:10,epoch:3},lostName)).outcome,'installed');
  console.log(`PASS ${mode} exact bound settlement persists; only fresh explicit admission re-arms`);
  // Fault-inject an incompatible record in this disposable database only.
  await resumed.evaluate(async ({scope,name})=>{
    await new Promise((resolve,reject)=>{const req=indexedDB.open(name,1);req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result;const tx=db.transaction('admitted-attempts','readwrite');tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>{db.close();reject(tx.error);};tx.objectStore('admitted-attempts').put({schema:99,state:'admitted'},JSON.stringify(['actorId','artistId','sessionId','jobId'].map(k=>scope[k])));};});
  },{scope,name:expandedName});
  assert.deepEqual(await expanded(resumed),{outcome:'unavailable'});
  assert.equal((await expanded(resumed,install,{...admit,eligible:true,clockFresh:true,serverNow:10})).outcome,'unavailable');
  console.log(`PASS ${mode} incompatible expanded record refuses read and replacement`);
  // Keep only synthetic server state outside the browser, as a stand-in for
  // an authenticated service across a page/browser restart.
  async function controllerCase(p,phase,state=null) {
    return p.evaluate(async ({phase,state})=>{
      const {createScheduledCheckinCancellationTransport,createCheckinBrowserController,createAdmittedJournalStore}=await import('/controller.mjs');
      const id=n=>'c1589000-0000-4000-8000-'+String(n).padStart(12,'0');
      const scope={actorId:id(21),artistId:id(2),sessionId:id(6),jobId:phase==='lifecycle'?id(12):id(11)};
      const revision='a'.repeat(64),changed='b'.repeat(64),calls=[];
      let generation=state?.generation??0,admission,bound=state?.bound,terminal=state?.terminal;
      const name='vishar-scheduled-checkin-cancellation-v2';
      const store=createAdmittedJournalStore(indexedDB,name);
      const ok=data=>({data,error:null});
      const client={auth:{getSession:async()=>({data:{session:{user:{id:scope.actorId}}},error:null}),
        onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
        rpc:async(name,args)=>{
          if(name!=='manage_scheduled_checkin_cancellation')throw Error('unexpected endpoint');
          calls.push(args.p_action);
          if(args.p_action==='observe')return ok({...scope,outcome:'observed',scheduledAt:'2026-12-12T10:00:00Z',currentRevision:terminal?changed:revision,currentGeneration:generation,
            serverNow:Date.now(),canRecover:!terminal,recovery:bound&&!terminal?'pending':'clear',
            ...(bound&&!terminal?{originalAttempt:bound}:{}),...(admission&&!bound?{currentAdmission:admission}:{}),
            ...(terminal&&args.p_attempt===terminal.operationId?{settlement:{...terminal,outcome:'cancelled',currentRevision:changed}}:{})});
          if(args.p_action==='recover'){
            admission={...scope,revision,generation:++generation,admissionChallenge:args.p_challenge,validUntil:Date.now()+60000};
            return ok({...admission,outcome:'admitted',challenge:args.p_challenge,serverNow:Date.now()});
          }
          if(args.p_action==='prepare'){
            const persisted=await store.read(scope);
            if(persisted.outcome!=='read'||persisted.record.state!=='pending'||persisted.record.attempt.operationId!==args.p_attempt)throw Error('missing durable reservation');
            bound={...admission,operationId:args.p_attempt};
            if(phase==='lifecycle')window.dispatchEvent(new Event('pagehide'));
            return ok({...bound,outcome:'prepared'});
          }
          if(args.p_action==='cancel'){terminal=bound;throw Error('synthetic lost cancellation response');}
          if(args.p_action==='reconcile'&&terminal)return ok({...terminal,outcome:'cancelled',currentRevision:changed,refreshId:args.p_refresh});
          return ok({outcome:'unavailable'});
        }};
      const transport=createScheduledCheckinCancellationTransport(client);
      const controller=createCheckinBrowserController(transport,indexedDB);
      controller.setScope(scope);
      let result;
      try{
        result=await controller.recover();
        if(phase!=='resume'){
          if(result.state!=='ready')throw Error('controller not armed: '+JSON.stringify(result));
          result=await controller.confirm(result);
        }
        return {result,calls,record:(await store.read(scope)).record,state:{generation,bound,terminal}};
      }finally{controller.dispose();}
    },{phase,state});
  }
  const firstController=await controllerCase(resumed,'lost');
  assert.equal(firstController.result.state,'pending');
  assert.equal(firstController.record.state,'pending');
  assert.deepEqual(firstController.calls,['observe','recover','observe','observe','prepare','cancel']);
  if(ephemeral){await resumed.close();}else{await context.close();context=undefined;await launch();}
  const controllerResumed=await page();
  const restoredController=await controllerCase(controllerResumed,'resume',firstController.state);
  assert.equal(restoredController.result.state,'cancelled');
  assert.equal(restoredController.record.state,'settled');
  assert.deepEqual(restoredController.calls,['observe','reconcile','observe']);
  console.log(`PASS ${mode} actual controller + RPC adapter + durable IndexedDB: lost cancel response, restart, exact settlement without resend`);
  const lifecycle=await controllerCase(controllerResumed,'lifecycle');
  assert.equal(lifecycle.result.state,'pending');
  assert.equal(lifecycle.record.state,'pending');
  assert.deepEqual(lifecycle.calls,['observe','recover','observe','observe','prepare']);
  console.log(`PASS ${mode} actual controller pagehide during prepare preserves journal and refuses cancel`);



} finally {
  await context?.close(); await browser?.close(); server.close(); await rm(profile, { recursive: true, force: true });
}
