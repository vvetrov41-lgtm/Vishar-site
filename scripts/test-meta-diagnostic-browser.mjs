// Offline cross-branch compatibility test: real public booking UI, real
// diagnostic validation, synthetic persistence. No live Meta or CRM access.
// The test-only HTTP adapter supplies a fixture credential; this is NOT a
// production browser handoff, a real enquiry, or proof of Meta deduplication.
import assert from 'node:assert/strict';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from '../admin/node_modules/playwright-core/index.mjs';
import { handleDiagnosticIntake } from '../workers/routes/meta-booking-diagnostics.js';
import { buildMetaDiagnosticPayload } from '../workers/lib/meta-diagnostic-payload.js';
import { DIAGNOSTIC_EMAIL, DIAGNOSTIC_FIELD } from '../workers/lib/diagnostic-booking-validation.js';

const publicRoot=path.resolve(process.argv[2]||'');
const pinned='c0e1bd6a1f3e380a93cd98961a4ff0b5734d35a6';
assert.equal(execFileSync('git',['-C',publicRoot,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),pinned);
const tmp=await mkdtemp(path.join(os.tmpdir(),'meta-diagnostic-browser-'));
const ORIGIN='https://vishartattoo.com', datasetId='2246231750105085';
const artistId='11111111-1111-4111-8111-111111111111';
const bookingSourceId='22222222-2222-4222-8222-222222222222';
const sourceUrl=ORIGIN+'/booking/';
const token='a'.repeat(64);
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2'};
let browser,server,base,active;
try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-keyout',path.join(tmp,'key.pem'),'-out',path.join(tmp,'cert.pem')],{stdio:'ignore'});
  server=createServer({key:await readFile(path.join(tmp,'key.pem')),cert:await readFile(path.join(tmp,'cert.pem'))},async(req,res)=>{
    const send=(status,body,type='application/json')=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store'});res.end(body);};
    try{
      const url=new URL(req.url,base);
      if(req.method==='POST'&&url.pathname==='/test-intake'){
        assert(active);
        const chunks=[];let size=0;
        for await(const chunk of req){size+=chunk.length;assert(size<12*1024*1024);chunks.push(chunk);}
        const form=await new Request(base+'/test-intake',{method:'POST',headers:{'content-type':req.headers['content-type']},body:Buffer.concat(chunks)}).formData();
        if(form.get('preflight')==='1')return send(200,JSON.stringify({ok:true,preflight:{id:'',status:'ok',messages:[]}}));
        const eventId=form.get('idempotencyKey');
        active.submissions.push(eventId);
        assert.match(eventId,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
        assert.equal(form.get('email'),DIAGNOSTIC_EMAIL);
        // Only this local test adapter injects the fixture credential.
        assert(!form.has(DIAGNOSTIC_FIELD));
        form.set(DIAGNOSTIC_FIELD,token);
        // The loopback browser fixture must prove it supplied its own exact
        // booking URL; translate only this known local origin to the canonical
        // first-party source as the test adapter already does for Origin.
        if(form.has('metaAdsSourceUrl')){
          assert.equal(form.get('metaAdsSourceUrl'),base+'/booking/');
          form.set('metaAdsSourceUrl',sourceUrl);
        }
        const now=Math.floor(Date.now()/1000);
        const grant={diagnosticOnly:true,eventId,sourceKey:'vladimir-website',origin:ORIGIN,artistId,bookingSourceId,datasetId,graphApiVersion:'v26.0',testEventCode:'TEST12345',sourceUrl,issuedAt:now-10,expiresAt:now+600};
        const response=await handleDiagnosticIntake(new Request(ORIGIN+'/internal-test/booking-diagnostic',{method:'POST',headers:{Origin:ORIGIN},body:form}),{META_BOOKING_DIAGNOSTICS_ENABLED:'true',META_DIAGNOSTIC_ISOLATED_DATASET_ID:datasetId},{
          claimRun:async args=>{assert.equal(args.eventId,eventId);assert.equal(args.token,token);return active.reject?null:grant;},
          persistEvidence:async evidence=>{active.evidence.push(evidence);return {...evidence,intakeState:'complete'};}
        });
        const result=await response.json();
        if(response.ok){
          assert.equal(result.eventId,eventId);assert.equal(result.browserLeadAllowed,false);
          if(result.consentGranted){
            const built=await buildMetaDiagnosticPayload({...grant,eventName:'Lead',intakeState:'complete',consentGranted:true,eventTime:now},{artistId,bookingSourceId,datasetId,graphApiVersion:'v26.0',sourceUrl},now);
            active.payloads.push(built);
          }
        }
        return send(response.status,JSON.stringify(result));
      }
      if(req.method!=='GET')return send(405,'{}');
      let file=path.resolve(publicRoot,'.'+decodeURIComponent(url.pathname));
      assert(file.startsWith(publicRoot+path.sep)||file===publicRoot);
      if((await stat(file)).isDirectory())file=path.join(file,'index.html');
      let body=await readFile(file);
      if(file===path.join(publicRoot,'booking/index.html')){
        const original=String(body);
        const marker='<meta name="vishar-booking-endpoint" content="">';
        assert(original.includes(marker));
        body=Buffer.from(original.replace(marker,'<meta name="vishar-booking-endpoint" content="'+base+'/test-intake">'));
      }
      return send(200,body,types[path.extname(file)]||'application/octet-stream');
    }catch(error){if(active&&req.method==='POST')active.errors.push(error.message);return send(req.method==='POST'?500:404,'{}');}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  base='https://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE||'/usr/bin/google-chrome',args:['--no-sandbox','--disable-background-networking','--disable-sync']});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0XkAAAAASUVORK5CYII=','base64');
  for(const scenario of ['granted','denied','rejected']){
    active={reject:scenario==='rejected',submissions:[],evidence:[],payloads:[],errors:[]};
    const context=await browser.newContext({...devices['iPhone 13'],ignoreHTTPSErrors:true,serviceWorkers:'block'});
    try{
      // Strict egress block; Meta/GA/OpenAI scripts are inert local responses.
      await context.route('**/*',route=>{
        const u=new URL(route.request().url());
        if(u.origin===base)return route.continue();
        if(route.request().resourceType()==='script')return route.fulfill({status:200,contentType:'text/javascript',body:''});
        return route.abort();
      });
      await context.addInitScript(consent=>{
        localStorage.setItem('vishar-cookie-consent',consent);
        localStorage.setItem('vishar-meta-ads-consent',consent);
        localStorage.setItem('vishar-meta-ads-consent-version','2026-10-08-capi');
        localStorage.setItem('vishar-openai-ads-consent','denied');
        window.__leads=[];
        setInterval(()=>{
          const original=window.fbq;
          if(!original||original.__wrapped)return;
          const wrapped=function(){if(arguments[2]==='Lead')window.__leads.push(Array.from(arguments));return original.apply(this,arguments);};
          Object.assign(wrapped,original);wrapped.__wrapped=true;window.fbq=wrapped;
        },20);
      },scenario==='denied'?'denied':'granted');
      const page=await context.newPage();
      await page.goto(base+'/booking/?enquiry_form=v2');
      await page.waitForSelector('.ef-choice');
      const scope=page.locator('#enquiry-v2');
      const pick=label=>scope.locator('label.ef-choice',{hasText:new RegExp('^'+label+'$')}).first().click();
      const next=()=>scope.locator('.ef-btn-primary').click();
      const step=title=>page.waitForFunction(t=>document.getElementById('ef-section')?.textContent===t,title);
      await pick('No existing tattoo');await next();await step('Design');
      await pick('Black & Grey realism');
      await scope.getByLabel(/^Your tattoo idea/).fill('Synthetic reference only');
      await scope.getByLabel(/^Exact placement and approximate size/).fill('About 20 cm');
      await scope.locator('[data-image-role="design"] input[type=file]').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:png});
      await page.waitForSelector('#enquiry-v2 [data-image-role="design"] .ef-thumb');
      await next();await step('Discovery');await pick('Instagram');await next();await step('Contact');
      await scope.getByLabel('When would you like to start?').fill('Flexible');
      await scope.getByLabel(/^Full name/).fill('Diagnostic fixture');
      await pick('Email');
      await scope.getByRole('textbox',{name:/^Email/}).fill(DIAGNOSTIC_EMAIL);
      await next();await step('Review');
      assert.equal(await page.evaluate(()=>window.__leads.length),0);
      await scope.locator('.ef-consent').click();await next();
      if(scenario==='rejected'){
        await page.waitForFunction(()=>document.querySelector('#ef-error')?.textContent?.includes('could not be sent'));
        assert.equal(active.evidence.length,0);assert.equal(active.payloads.length,0);
      }else{
        await page.waitForSelector('#enquiry-success:not(.hidden)');
        assert.equal(active.evidence.length,1);
        assert.equal(active.evidence[0].consentGranted,scenario==='granted');
        assert.equal(active.evidence[0].referenceCount,1);
      }
      assert.deepEqual(active.errors,[]);
      assert.equal(active.submissions.length,1);
      const leads=await page.evaluate(()=>window.__leads);
      if(scenario==='granted'){
        assert.equal(leads.length,2);
        assert.equal(active.payloads.length,1);
        const payload=active.payloads[0];
        assert.equal(payload.datasetId,datasetId);
        assert.equal(payload.body.data[0].event_id,active.submissions[0]);
        assert(leads.every(call=>call[4]?.eventID===payload.body.data[0].event_id));
      }else{assert.equal(leads.length,0);assert.equal(active.payloads.length,0);}
      console.log('PASS offline browser compatibility: '+scenario);
    }finally{await context.close();}
  }
}finally{await browser?.close();await new Promise(resolve=>server?server.close(resolve):resolve());await rm(tmp,{recursive:true,force:true});}
