// Local synthetic browser test: leg facets, two-finger camera and no accidental picks.
// Usage: node scripts/test-calculator-camera-facets.mjs <served root, e.g. dist> [chromium|webkit]
// PLAYWRIGHT_MODULE optionally overrides the Playwright import. No network, analytics or form requests are allowed.
const pwm=await import(process.env.PLAYWRIGHT_MODULE||'playwright'),pw=pwm.default||pwm;
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(process.argv[2]||'dist'),engine=process.argv[3]||'chromium';
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.glb':'model/gltf-binary','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg'};
// Asset budget: pricing + calculator JS/CSS decoded bytes stay under the standing limit.
let budget=0;for(const f of ['assets/js/tattoo-pricing.js','assets/js/tattoo-calculator.js','assets/css/tattoo-calculator.css'])budget+=(await fs.readFile(path.join(root,f))).length;
assert.ok(budget<75000,'asset budget '+budget);console.log('PASS asset budget',budget,'< 75000');
const server=createServer(async(q,s)=>{try{let f=path.resolve(root,'.'+decodeURIComponent(new URL(q.url,'http://x').pathname));if(!f.startsWith(root))throw 0;if((await fs.stat(f)).isDirectory())f=path.join(f,'index.html');s.writeHead(200,{'content-type':mime[path.extname(f)]||'application/octet-stream'});s.end(await fs.readFile(f));}catch{s.writeHead(404);s.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
const type=pw[engine],browser=await type.launch(engine==='chromium'?{args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{});
const blocked=[];let ok=0;const pass=m=>{ok++;console.log('PASS',m);};
const synthetic=/setPointerCapture|releasePointerCapture|object can not be found|No active pointer/i;
async function open(url,viewport={width:390,height:844}){
 const ctx=await browser.newContext({...pw.devices['iPhone 14'],viewport});
 await ctx.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==origin||r.request().method()!=='GET'){blocked.push(r.request().method()+' '+u.href.slice(0,80));return r.abort();}return r.continue();});
 // Capture the real onPick callback so tests drive exactly what a tap on a mesh region sends.
 await ctx.addInitScript(()=>{let f;window.__picks=[];Object.defineProperty(window,'VisharCalculator3D',{configurable:true,get:()=>f,set(v){f=Object.assign((host,o)=>{const p=o.onPick;window.__pick=(a,s,fc)=>p(a,s,fc);return v(host,{...o,onPick:(...a)=>{window.__picks.push(a);p(...a);}});},v);}});});
 const page=await ctx.newPage();page.errors=[];page.on('pageerror',e=>page.errors.push(e.message));
 await page.goto(origin+url);const d=page.getByRole('button',{name:'Decline',exact:true});if(await d.isVisible().catch(()=>false))await d.click();
 return page;
}
const model=p=>p.locator('.calc-webgl[data-ready="true"]');
const settled=async p=>{await model(p).waitFor({timeout:40000});await p.locator('.calc-webgl[data-detail="high"]').waitFor({timeout:60000});await p.waitForTimeout(300);};// compare vertex counts only after the high-detail swap
const read=async p=>{await p.waitForTimeout(120);const m=model(p);return {sel:+(await m.getAttribute('data-selected-vertices')),total:+(await m.getAttribute('data-vertex-count')),hl:JSON.parse(await m.getAttribute('data-highlighted-regions')),label:await p.evaluate(()=>document.querySelector('.calc-selection strong')?.textContent||''),price:await p.evaluate(()=>document.querySelector('.calc-result')?.textContent||'')};};
const reset=async p=>{await p.evaluate(()=>document.getElementById('calc-reset').click());await p.waitForTimeout(100);};
const combineOn=async p=>{const b=p.locator('.calc-combine',{hasText:'Add another area'});if(await b.count())await b.click();};
const pick=async(p,a,s,f)=>{await p.evaluate(([a,s,f])=>window.__pick(a,s,f),[a,s,f]);};
const bases=h=>Object.keys(h).map(k=>k.split('|')[0]).sort();
const sidesOf=h=>[...new Set(Object.keys(h).map(k=>k.split('|')[1]))];

// ---- 1. leg facets
let page=await open('/tattoo-price-calculator/');await settled(page);
for(const side of ['right','left']){
 await reset(page);await combineOn(page);
 await pick(page,'outer_thigh',side,'outer');await pick(page,'knee',side,'outer');await pick(page,'calf',side,'outer');
 const strip=await read(page);
 assert.deepEqual(bases(strip.hl),['calf','knee','thigh'],'outer strip regions '+JSON.stringify(strip.hl));
 assert.deepEqual(sidesOf(strip.hl),[side],'only the chosen leg');
 // Explicit wraparound: whole parts chosen from the placement list, not by tapping a facet.
 await reset(page);await combineOn(page);
 await page.getByText('Choose another body area',{exact:true}).click();
 for(const v of ['leg|thigh','leg|knee','leg|calf']){await page.locator('#calc-placement-list').evaluate(e=>{e.closest('details').open=true});await page.locator('#calc-placement-list').selectOption(v);await page.waitForTimeout(80);}
 await page.getByRole('button',{name:side==='left'?'Left':'Right',exact:true}).click();const wrap=await read(page);
 assert.ok(strip.sel>0&&strip.sel<wrap.sel*0.6,'strip must be a fraction of the wraparound: '+strip.sel+' vs '+wrap.sel);
 assert.equal(strip.price,wrap.price,'prices must not depend on facets');
 pass(side+' leg: outer thigh+knee+calf = one strip ('+strip.sel+' vs wrap '+wrap.sel+' vertices), same price '+strip.price);
 // four facets of one part add up to its explicit wrap, each facet distinct
 for(const part of [['outer_thigh','thigh',['front','back','inner','outer']],['knee','knee',['front','back','inner','outer']]]){
  await reset(page);await pick(page,part[0],side,'front');const sizes={};
  for(const f of part[2]){await reset(page);await pick(page,part[0],side,f);sizes[f]=(await read(page)).sel;}
  assert.ok(part[2].every(f=>sizes[f]>0),part[1]+' facets non-empty '+JSON.stringify(sizes));
  if(part[1]==='knee'){await reset(page);await page.getByText('Choose another body area',{exact:true}).click();await page.locator('#calc-placement-list').evaluate(e=>{e.closest('details').open=true});await page.locator('#calc-placement-list').selectOption('leg|knee');await page.getByRole('button',{name:side==='left'?'Left':'Right',exact:true}).click();const all=(await read(page)).sel;
   assert.equal(Object.values(sizes).reduce((a,b)=>a+b,0),all,'knee facets sum to the explicit whole knee');}
  pass(side+' '+part[1]+' facets '+JSON.stringify(sizes)+(part[1]==='knee'?' sum equals whole knee':''));
 }
}
// facet switch keeps the part; same facet again removes it
await reset(page);await combineOn(page);await pick(page,'outer_thigh','right','outer');const o1=await read(page);await pick(page,'inner_thigh','right','inner');const i1=await read(page);
assert.deepEqual(bases(i1.hl),['thigh']);assert.notDeepEqual(o1.hl,i1.hl);await pick(page,'inner_thigh','right','inner');const gone=await read(page);assert.equal(gone.sel,0);
pass('tapping another facet switches it; tapping the same facet clears it');
// 2D tap and reset behaviour stay whole-part (no facet stored)
await reset(page);await page.getByRole('button',{name:'2D',exact:true}).click();await page.locator('.calc-figure .hit[data-area="outer_thigh"][data-side="right"]').first().dispatchEvent('click');
assert.match(await page.evaluate(()=>document.querySelector('.calc-selection strong').textContent),/Thigh/);pass('2D map selection unchanged');
assert.deepEqual(page.errors,[]);await page.context().close();

// ---- 2. old saved forms (no facet field) read as a whole-part wrap in the booking dialog
page=await open('/booking/');
const oldProject={areas:[{region:'leg',placements:['thigh','knee','calf'],work:['new'],side:'right',scale:'area',coverage:'unsure',surface:'unsure',other:''}],styles:['black_grey']};
await page.evaluate(()=>document.getElementById('booking-calculator-open').click());await settled(page);
await page.evaluate(p=>document.getElementById('booking-calculator-dialog').dispatchEvent(new CustomEvent('vishar-calculator-open',{detail:{project:p}})),oldProject);
const old=await read(page);assert.deepEqual(bases(old.hl),['calf','knee','thigh']);assert.ok(old.sel>0);
await page.waitForTimeout(100);pass('old saved leg form opens as before ('+old.sel+' vertices, no facet field, form payload untouched)');
const payload=await page.evaluate(()=>JSON.stringify(window.TattooPricing.booking({areas:[{region:'leg',placements:['thigh','knee'],work:['new'],side:'right',scale:'area',coverage:'unsure',surface:'unsure',other:''}],styles:['black_grey']}).project));
assert.ok(!/facet/i.test(payload),'no facet field leaks into the estimate payload');pass('estimate payload carries no facet field');
assert.deepEqual(page.errors,[]);await page.context().close();

// ---- 3. camera gestures and picks
page=await open('/tattoo-price-calculator/');await settled(page);
const cv=model(page);await cv.scrollIntoViewIfNeeded();await page.waitForTimeout(300);
const box=async()=>cv.boundingBox();const target=async()=>(await cv.getAttribute('data-camera-target')||'0,.84,0').split(',').map(Number);
const picks=()=>page.evaluate(()=>window.__picks.length);const shot=async()=>(await cv.screenshot()).toString('base64');
const dist=t=>Math.hypot(t[0],t[1]-.84,t[2]);
// real tap works (centre of the torso)
let b=await box();await page.touchscreen.tap(b.x+b.width*.5,b.y+b.height*.3);await page.waitForTimeout(150);assert.equal(await picks(),1,'a plain tap picks once');pass('plain tap still selects');
const before=await picks();
if(engine==='chromium'){
 const cdp=await page.context().newCDPSession(page);
 const touch=(type,pts)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y],id)=>({x,y,id}))});
 const cx=b.x+b.width*.5,cy=b.y+b.height*.5;
 // one finger rotates
 const s0=await shot();await touch('touchStart',[[cx,cy]]);for(let i=1;i<=10;i++)await touch('touchMove',[[cx+i*9,cy]]);await touch('touchEnd',[]);await page.waitForTimeout(200);
 assert.notEqual(await shot(),s0,'one finger rotates');assert.equal(await picks(),before,'drag must not pick');pass('one-finger drag rotates, no pick');
 // drag that returns to its origin is still a drag
 await touch('touchStart',[[cx,cy]]);for(let i=1;i<=6;i++)await touch('touchMove',[[cx+i*5,cy]]);for(let i=6;i>=0;i--)await touch('touchMove',[[cx+i*5,cy]]);await touch('touchEnd',[]);await page.waitForTimeout(150);
 assert.equal(await picks(),before,'round-trip drag must not pick');pass('drag returning to its origin does not pick');
 // two fingers: pan (same direction) moves the target, stays inside the bounded radius
 const t0=await target();for(let i=1;i<=12;i++)await touch(i===1?'touchStart':'touchMove',[[cx-30,cy+i*8],[cx+30,cy+i*8]]);await touch('touchEnd',[]);await page.waitForTimeout(200);
 const t1=await target();assert.notDeepEqual(t1,t0,'two-finger pan moves the target');assert.equal(await picks(),before,'pan must not pick');
 for(let k=0;k<6;k++){for(let i=1;i<=12;i++)await touch(i===1?'touchStart':'touchMove',[[cx-30,cy-i*14],[cx+30,cy-i*14]]);await touch('touchEnd',[]);}
 await page.waitForTimeout(250);const t2=await target();assert.ok(dist(t2)<=.98+1e-3,'pan target stays within the body radius: '+dist(t2));pass('two-finger pan moves and is bounded (|target-centre|='+dist(t2).toFixed(3)+' <= 0.98), no pick');
 // pinch zoom does not pick and does not disturb the selection
 await page.evaluate(()=>document.getElementById('calc-reset').click());await page.waitForTimeout(100);await page.touchscreen.tap(cx,b.y+b.height*.3);await page.waitForTimeout(150);const sel0=await read(page),n0=await picks();
 const s1=await shot();for(let i=1;i<=12;i++)await touch(i===1?'touchStart':'touchMove',[[cx-10-i*4,cy],[cx+10+i*4,cy]]);await touch('touchEnd',[]);await page.waitForTimeout(250);
 assert.notEqual(await shot(),s1,'pinch zooms');assert.equal(await picks(),n0,'pinch must not pick');assert.equal((await read(page)).sel,sel0.sel,'selection unchanged by pinch');pass('pinch zooms without picking or changing the selection');
 // cancel: no pick; next tap works
 await touch('touchStart',[[cx,b.y+b.height*.3]]);await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});await page.waitForTimeout(150);assert.equal(await picks(),n0,'touchcancel must not pick');
 await page.touchscreen.tap(cx,b.y+b.height*.3);await page.waitForTimeout(150);assert.equal(await picks(),n0+1,'tap after cancel works');pass('touchcancel does not pick; next tap does');
 // page scroll outside the canvas works, over the canvas does not scroll the page
 await page.evaluate(()=>window.scrollTo(0,0));await page.waitForTimeout(100);const y0=await page.evaluate(()=>scrollY);
 const hb=await page.locator('.calc-intro').boundingBox();const hx=hb.x+hb.width/2,hy=hb.y+hb.height/2;await touch('touchStart',[[hx,hy+60]]);for(let i=1;i<=14;i++)await touch('touchMove',[[hx,hy+60-i*14]]);await touch('touchEnd',[]);await page.waitForTimeout(400);
 assert.ok(await page.evaluate(()=>scrollY)>y0,'page scrolls from outside the canvas');
 await cv.scrollIntoViewIfNeeded();await page.waitForTimeout(200);b=await box();const y1=await page.evaluate(()=>scrollY);
 await touch('touchStart',[[b.x+b.width/2,b.y+b.height*.6]]);for(let i=1;i<=10;i++)await touch('touchMove',[[b.x+b.width/2,b.y+b.height*.6-i*12]]);await touch('touchEnd',[]);await page.waitForTimeout(200);
 assert.equal(await page.evaluate(()=>scrollY),y1,'a gesture on the canvas does not scroll the page');pass('page scrolls outside the canvas; gestures on the canvas do not scroll it');
}else{
 // Playwright WebKit has no multi-touch API: exercise the pointer-event guards with synthetic touch pointers.
 const fire=(seq)=>page.evaluate(seq=>{const c=document.querySelector('.calc-webgl'),r=c.getBoundingClientRect();for(const [t,id,x,y,pr] of seq)c.dispatchEvent(new PointerEvent(t,{pointerId:id,pointerType:'touch',isPrimary:pr,clientX:r.x+r.width*x,clientY:r.y+r.height*y,bubbles:true,cancelable:true,buttons:t==='pointerup'?0:1}));},seq);
 const n=await picks();
 await fire([['pointerdown',1,.5,.3,true],['pointerdown',2,.6,.3,false],['pointerup',2,.6,.3,false],['pointerup',1,.5,.3,true]]);assert.equal(await picks(),n,'second finger suppresses the pick');
 await fire([['pointerdown',3,.5,.3,true],['pointermove',3,.58,.3,true],['pointermove',3,.5,.3,true],['pointerup',3,.5,.3,true]]);assert.equal(await picks(),n,'round-trip drag does not pick');
 await fire([['pointerdown',4,.5,.3,true],['pointercancel',4,.5,.3,true],['pointerup',4,.5,.3,true]]);assert.equal(await picks(),n,'pointercancel does not pick');
 pass('WebKit (synthetic pointers): pinch, round-trip drag and cancel never pick; real tap picked above');
}
// pause + cleanup: pagehide removes the canvas
await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:false})));await page.waitForTimeout(150);
assert.equal(await page.locator('.calc-webgl').count(),0,'canvas removed on pagehide');pass('pagehide disposes the viewer');
const real=page.errors.filter(e=>!synthetic.test(e));assert.deepEqual(real,[],'page errors: '+real.join('|'));
await page.context().close();
assert.deepEqual(blocked,[],'no external or non-GET request may be attempted: '+blocked.join(','));pass('network guard: no external/analytics/POST request was attempted');
await browser.close();server.close();console.log(engine+': '+ok+' checks passed');
