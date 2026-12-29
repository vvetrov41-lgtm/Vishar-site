// Delta test: leg facets must not outlive the project they were picked for (dialog project swap, multiple-areas toggle, side change).
// Usage: node scripts/test-calculator-facet-lifecycle.mjs <served root, e.g. dist> [chromium|webkit]; PLAYWRIGHT_MODULE overrides the Playwright import. No network, analytics or POST.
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

const mk=(side,parts=['thigh','knee','calf'])=>({areas:[{region:'leg',placements:parts,work:['new'],side,scale:'area',coverage:'unsure',surface:'unsure',other:''}],styles:['black_grey']});
const swap=async(p,proj)=>{await p.evaluate(x=>document.getElementById('booking-calculator-dialog').dispatchEvent(new CustomEvent('vishar-calculator-open',{detail:{project:x}})),proj);return read(p);};
const dialog=async()=>{const p=await open('/booking/');await p.evaluate(()=>document.getElementById('booking-calculator-open').click());await settled(p);return p;};

// reference wraps of saved projects, read in a clean dialog
let page=await dialog();
const wrapR=(await swap(page,mk('right'))).sel,wrapL=(await swap(page,mk('left'))).sel;assert.ok(wrapR>0&&wrapL>0);
await page.context().close();

// ---- A. two synthetic projects in one dialog: a facet picked in project 1 must not narrow saved project 2
page=await dialog();
await reset(page);await combineOn(page);
await pick(page,'outer_thigh','right','outer');await pick(page,'knee','right','outer');await pick(page,'calf','right','outer');
const strip=await read(page);assert.ok(strip.sel>0&&strip.sel<wrapR*0.6,'strip expected before swap: '+strip.sel+' vs '+wrapR);
const swapped=await swap(page,mk('right'));
assert.equal(swapped.sel,wrapR,'saved project 2 must open as the whole-part wrap, got '+swapped.sel+' expected '+wrapR);
assert.deepEqual(bases(swapped.hl),['calf','knee','thigh']);
pass('A: project swap in one dialog clears facets (strip '+strip.sel+' -> saved wrap '+swapped.sel+')');
// second swap to the other leg still a clean wrap
assert.equal((await swap(page,mk('left'))).sel,wrapL);pass('A2: swap to the opposite leg is a clean wrap ('+wrapL+')');

// ---- B. reversible Multiple areas toggle: facets come back with the placements
await reset(page);await combineOn(page);
await pick(page,'outer_thigh','right','outer');await pick(page,'knee','right','outer');await pick(page,'calf','right','outer');
const before=await read(page);
await page.locator('.calc-combine',{hasText:'Multiple areas: on'}).click();await page.waitForTimeout(150);
const off=await read(page);assert.deepEqual(bases(off.hl),['thigh'],'only the first part is kept while off');
await page.locator('.calc-combine',{hasText:'Add another area'}).click();await page.waitForTimeout(150);
const back=await read(page);assert.equal(back.sel,before.sel,'restore brings back the strip: '+back.sel+' vs '+before.sel);assert.deepEqual(back.hl,before.hl);
pass('B1: toggle off/on restores placements and facets (strip '+back.sel+' vertices)');

// ---- C. intentional replacement while off: the old facets must not return
await page.locator('.calc-combine',{hasText:'Multiple areas: on'}).click();await page.waitForTimeout(100);
await pick(page,'outer_thigh','right','front');await page.waitForTimeout(100); // deliberate change while off
await page.locator('.calc-combine',{hasText:'Add another area'}).click();await page.waitForTimeout(150);
const repl=await read(page);assert.notEqual(repl.sel,before.sel,'no stale restore after an intentional replacement');
assert.ok(repl.sel<wrapR*0.6,'the new front facet is a facet, not a leaked wrap: '+repl.sel);
pass('C: intentional replacement is not overwritten by the stash ('+repl.sel+')');

// ---- D. side change: a right-leg facet must not narrow or leak to the left leg, nor to an explicit wrap
await reset(page);await combineOn(page);
await pick(page,'outer_thigh','right','outer');await pick(page,'knee','right','outer');await pick(page,'calf','right','outer');
await page.getByRole('button',{name:'Left',exact:true}).click();await page.waitForTimeout(150);
const left=await read(page);assert.deepEqual(sidesOf(left.hl),['left']);assert.equal(left.sel,wrapL,'left leg is a whole-part wrap after the side switch: '+left.sel+' vs '+wrapL);
await page.getByRole('button',{name:'Right',exact:true}).click();await page.waitForTimeout(150);
assert.equal((await read(page)).sel,wrapR,'switching back does not resurrect the old strip: it is an explicit wrap now');
pass('D: side switch drops facets (left '+left.sel+', right wrap '+wrapR+')');
assert.deepEqual(page.errors.filter(e=>!synthetic.test(e)),[]);await page.context().close();
assert.deepEqual(blocked,[],'no external or non-GET request: '+blocked.join(','));pass('network guard clean');
await browser.close();server.close();console.log(engine+': '+ok+' checks passed');
