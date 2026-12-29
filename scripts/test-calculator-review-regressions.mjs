// Review regressions (multi-area facets): 1) same-forearm panel->wrap transition keeps the production quote/payload;
// 2) a rejected tap (opposite side) changes neither project, estimate nor highlight. Compared with the base/main build.
// Usage: node scripts/test-calculator-review-regressions.mjs <candidate dist> <base dist> [chromium|webkit]
const pwm=await import(process.env.PLAYWRIGHT_MODULE||'playwright'),pw=pwm.default||pwm;
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const rootC=path.resolve(process.argv[2]||'dist'),rootB=path.resolve(process.argv[3]||'');const engine=process.argv[4]||'chromium';
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.glb':'model/gltf-binary','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg'};
const serve=async root=>{const s=createServer(async(q,r)=>{try{let f=path.resolve(root,'.'+decodeURIComponent(new URL(q.url,'http://x').pathname));if(!f.startsWith(root))throw 0;if((await fs.stat(f)).isDirectory())f=path.join(f,'index.html');r.writeHead(200,{'content-type':mime[path.extname(f)]||'application/octet-stream'});r.end(await fs.readFile(f));}catch{r.writeHead(404);r.end('nf');}});await new Promise(r=>s.listen(0,'127.0.0.1',r));return {s,origin:'http://127.0.0.1:'+s.address().port};};
const type=pw[engine],browser=await type.launch(engine==='chromium'?{args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{});
const blocked=[];let ok=0;const pass=m=>{ok++;console.log('PASS',m);};const synthetic=/setPointerCapture|releasePointerCapture|object can not be found|No active pointer/i;
async function dialog(origin){
 const ctx=await browser.newContext({...pw.devices['iPhone 14']});
 await ctx.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==origin||r.request().method()!=='GET'){blocked.push(r.request().method()+' '+u.href.slice(0,80));return r.abort();}return r.continue();});
 await ctx.addInitScript(()=>{let f;window.__applied=null;Object.defineProperty(window,'VisharCalculator3D',{configurable:true,get:()=>f,set(v){f=Object.assign((host,o)=>{const p=o.onPick;window.__pick=(a,s,fc)=>p(a,s,fc);return v(host,o);},v);}});
  document.addEventListener('vishar-calculator-apply',e=>{window.__applied=JSON.stringify(e.detail);e.stopImmediatePropagation();},true);});
 const page=await ctx.newPage();page.errors=[];page.on('pageerror',e=>page.errors.push(e.message));
 await page.goto(origin+'/booking/');const d=page.getByRole('button',{name:'Decline',exact:true});if(await d.isVisible().catch(()=>false))await d.click();
 await page.evaluate(()=>document.getElementById('booking-calculator-open').click());
 await page.locator('.calc-webgl[data-ready="true"]').waitFor({timeout:40000});await page.locator('.calc-webgl[data-detail="high"]').waitFor({timeout:60000});await page.waitForTimeout(300);
 return page;
}
const C=await serve(rootC),B=await serve(rootB);
const pc=await dialog(C.origin),pb=await dialog(B.origin);

const REPORT=!!process.env.REPORT,fails=[];const chk=(bad,msg)=>{if(!bad.length)return true;if(!REPORT)assert.deepEqual(bad,[],msg+':\n'+bad.join('\n'));console.log('FAIL '+msg+' ('+bad.length+')');for(const b of bad.slice(0,3))console.log('   '+b.slice(0,420));fails.push(msg);return false;};
const reset=async p=>{await p.evaluate(()=>document.getElementById('calc-reset').click());await p.waitForTimeout(60);};
const combineOn=async p=>{const b=p.locator('.calc-combine',{hasText:'Add another area'});if(await b.count())await b.click();await p.waitForTimeout(40);};
const pick=async(p,a,s,f)=>{await p.evaluate(([a,s,f])=>window.__pick(a,s,f),[a,s,f]);await p.waitForTimeout(40);};
const snap=async(p,withLit)=>{await p.evaluate(()=>{window.__applied=null;});await p.locator('#calc-next').click({timeout:3000}).catch(()=>{});await p.waitForTimeout(40);
 const raw=await p.evaluate(()=>window.__applied);const est=raw?await p.evaluate(x=>{const e=window.TattooPricing.estimate(JSON.parse(x));return e?[e.price,e.time,e.numeric,e.sessions||null]:null;},raw):null;
 const booking=raw?await p.evaluate(x=>JSON.stringify(window.TattooPricing.booking(JSON.parse(x))),raw):null;
 const text=await p.evaluate(()=>document.getElementById('calc-estimate')?.textContent||'');
 const lit=withLit?await p.evaluate(()=>document.querySelector('.calc-webgl')?.dataset.litRegionIds||''):'';
 return {raw,est,booking,text,lit};};
const run=async(p,steps,lit)=>{await reset(p);await combineOn(p);for(const s of steps)await pick(p,...s);return snap(p,lit);};
// ---- 1. forearm: two different surfaces of the same forearm (Multiple areas on) = production panel -> wrap
const pairs=[];for(const side of ['left','right']){pairs.push([['outer_forearm',side,'front'],['outer_forearm',side,'back']],[['outer_forearm',side,'front'],['outer_forearm',side,'outer']],[['outer_forearm',side,'outer'],['inner_forearm',side,'inner']],[['inner_forearm',side,'inner'],['outer_forearm',side,'back']],[['outer_forearm',side,'back'],['outer_forearm',side,'back']]);}
const bad1=[];let wraps=0;
for(const steps of pairs){const c=await run(pc,steps,true),b=await run(pb,steps);
 if(JSON.stringify([c.raw,c.est,c.booking])!==JSON.stringify([b.raw,b.est,b.booking]))bad1.push(JSON.stringify(steps)+': candidate '+JSON.stringify([c.raw,c.est]).slice(0,300)+' | main '+JSON.stringify([b.raw,b.est]).slice(0,300));
 if(JSON.parse(c.raw||'null')?.areas?.[0]?.coverage==='wrap')wraps++;}
chk(bad1,'forearm panel->wrap differs from main');
chk(wraps>=6?[]:['wrap transitions reached: '+wraps],'wrap coverage reached');
pass('forearm, two surfaces (Multiple areas): '+pairs.length+' sequences give main\'s exact quote and payload ('+wraps+' with wrap coverage)');
// Upper arm / thigh: NOT changed by this delta. Two different surfaces of the same single part is the deliberate facet switch (owner request, task 2):
// main toggles the part off (empty project, no request), the calculator keeps one panel of the tapped surface. Documented here so any drift is caught.
const facetSwitch=[];for(const [a,b2,f1,f2,part] of [['outer_upper_arm','triceps','front','back','upper_arm'],['outer_thigh','hamstring','front','back','thigh'],['outer_thigh','inner_thigh','outer','inner','thigh']]){const steps=[[a,'left',f1],[b2,'left',f2]];const c=await run(pc,steps),b=await run(pb,steps);const ca=JSON.parse(c.raw||'null')?.areas;
 if(b.raw!==null||!(ca?.length===1&&ca[0].placements.join()===part&&ca[0].coverage==='panel'))facetSwitch.push(JSON.stringify(steps)+' main '+b.raw+' candidate '+c.raw);}
chk(facetSwitch,'documented upper arm / thigh facet switch drifted');pass('upper arm / thigh: documented facet switch unchanged (main removes the part, calculator keeps one panel of the tapped surface)');
// ---- 2. rejected taps change nothing
const bad2=[];let rej=0;
const compound=[[['outer_forearm','left','front'],['elbow','left','front']],[['outer_forearm','left','outer'],['wrist','left','outer']],[['outer_upper_arm','left','front'],['shoulder','left','front']],[['outer_thigh','left','front'],['knee','left','front']],[['outer_thigh','left','outer'],['knee','left','outer'],['ankle','left','outer']]];
const rejecting=[['outer_forearm','right','front'],['elbow','right','outer'],['outer_upper_arm','right','front'],['outer_thigh','right','front'],['knee','right','front']];
for(const base of compound)for(const tap of rejecting){
 // the tapped region must be on the opposite side and the same region family as one of the selected parts, otherwise it is not a rejection
 const c0=await run(pc,base,true);const b0=await run(pb,base);
 await pick(pc,...tap);await pick(pb,...tap);
 const c1=await snap(pc,true),b1=await snap(pb);
 const msg=await pc.evaluate(()=>document.querySelector('p.calc-map-hint[role="status"]')?.textContent||'');
 const rejected=/Choose the same side|separate calculation/.test(msg);
 if(rejected){rej++;
  if(JSON.stringify([c0.raw,c0.est,c0.text])!==JSON.stringify([c1.raw,c1.est,c1.text]))bad2.push(JSON.stringify(base)+' + '+JSON.stringify(tap)+': project/price changed by a rejected tap');
  if(c0.lit!==c1.lit)bad2.push(JSON.stringify(base)+' + '+JSON.stringify(tap)+': highlight changed by a rejected tap ('+c0.lit.length+' -> '+c1.lit.length+')');}
 if(JSON.stringify([c1.raw,c1.est,c1.booking])!==JSON.stringify([b1.raw,b1.est,b1.booking]))bad2.push(JSON.stringify(base)+' + '+JSON.stringify(tap)+': differs from main after the tap');
}
chk(rej>=8?[]:['rejected taps exercised: '+rej],'rejected taps reached');
chk(bad2,'rejected-tap violations');
pass(rej+' rejected taps on an existing compound zone change neither project, price nor highlight, and match main');
// the same rejected tap, then a valid facet tap still behaves: the facet of the selected part survives
await run(pc,[['outer_forearm','left','outer'],['elbow','left','outer']],false);await pick(pc,'outer_forearm','right','outer');const keep=await snap(pc,true);
const after=await run(pc,[['outer_forearm','left','outer'],['elbow','left','outer']],true);chk(keep.lit===after.lit?[]:['highlight after the rejected tap differs from the untouched selection'],'highlight after a rejected tap');
pass('highlight after a rejected tap equals the highlight of the untouched selection');
assert.deepEqual(blocked,[],'no external or non-GET request: '+blocked.join(','));pass('network guard clean');
for(const p of [pc,pb])assert.deepEqual(p.errors.filter(e=>!synthetic.test(e)),[]);
if(REPORT)console.log(engine+': '+fails.length+' failing groups');await browser.close();C.s.close();B.s.close();console.log(engine+': '+ok+' checks passed');
