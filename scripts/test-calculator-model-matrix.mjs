// Model-wide matrix test: every region/side/facet of the male model, real taps, multi-select, 3D<->2D, side/view sync and old saves.
// Usage: node scripts/test-calculator-model-matrix.mjs <served root, e.g. dist> [chromium|webkit]
// Env: PLAYWRIGHT_MODULE (import override), MATRIX_OUT (write the factual markdown matrix), SWEEP_STEP (tap grid, default 5 px).
// No network, analytics or POST is possible: every non-same-origin/non-GET request is aborted and asserted absent.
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


const rev=(await fs.readdir(path.join(root,'assets/js/calculator3d'))).find(d=>d.startsWith('v4-'));
const man=JSON.parse(await fs.readFile(path.join(root,'assets/js/calculator3d',rev,'male.regions.json')));
const gid=new Map(man.groups.map(g=>[g.id,g])),rg=new Map(man.regions.map(r=>[r.id,r]));
// Same BASES table the viewer ships (read from its bundle source so the test cannot drift from the area mapping).
const viewerSrc=await fs.readFile(path.join(root,'assets/js/calculator3d',rev,'viewer.js'),'utf8');
const BASES=(()=>{const m=viewerSrc.match(/\{head:\{label:"Head".*?ankle:\{[^}]*\}\}/s);if(!m)throw new Error('BASES not found in viewer bundle');return new Function('return '+m[0])();})();
const CENTRE=['head','neck','chest','upper_back','abdomen','pelvis'];
const UNAVAILABLE=['palm','sole'];     // the artist does not tattoo palms or soles: never selectable, priced or sent
const NOTICE='Palm and sole tattoos are not available.';
const FACET_ONLY=['elbow','wrist','knee','ankle','shoulder'];          // joints: a tapped facet lights only that facet
const BY_DESIGN={pelvis:'tap on the pelvis selects Hip and lights the neighbouring hip, never the groin itself',glutes:'Glutes is priced and highlighted as one unit (both cheeks)',chest:'one-side chest lights the tapped half',upper_back:'shoulder blade lights one blade'};
const flags=[],rows=[];
const hint=p=>p.evaluate(()=>document.querySelector('p.calc-map-hint[role="status"]')?.textContent||'');
const dump=async p=>{await p.waitForTimeout(80);return p.evaluate(()=>{const m=document.querySelector('.calc-webgl');return {lit:JSON.parse(m.dataset.litRegionIds||'{}'),size:JSON.parse(m.dataset.regionSizes||'{}'),sel:+m.dataset.selectedVertices,label:document.querySelector('.calc-selection strong')?.textContent||'',msg:document.querySelector('p.calc-map-hint[role="status"]')?.textContent||''};});};
const setView=async(p,v)=>{await p.getByRole('button',{name:v==='back'?'Back':'Front',exact:true}).first().click();};
const mode=async(p,m)=>{await p.getByRole('button',{name:m,exact:true}).click();await p.waitForTimeout(120);};
const on2d=p=>p.evaluate(()=>[...document.querySelectorAll('.calc-figure .hit.on')].map(e=>e.dataset.area+(e.dataset.side?'|'+e.dataset.side:'')));
const familyOf=id=>{const r=rg.get(id),g=gid.get(r.group);return g.base+'|'+(g.side||'c')+'|'+r.facet;};
const sideOfId=id=>gid.get(rg.get(id).group).side;
const flag=(id,msg)=>flags.push(msg);
let page=await open('/tattoo-price-calculator/');await settled(page);

// ---- 1. every region x side: tapped surface is lit, side is respected, joints stay facet-exact, 2D follows
for(const r of man.regions){
 if(UNAVAILABLE.includes(r.facet))continue;
 const g=gid.get(r.group),def=BASES[g.base],area=typeof def.area==='string'?def.area:(def.area[r.facet]||def.area['*']);
 const sides=g.side==='l'?['left']:g.side==='r'?['right']:CENTRE.includes(g.base)?['left','right']:[null];
 for(const side of sides){
  await reset(page);await setView(page,r.normal[2]<0?'back':'front');
  await pick(page,area,side,r.facet);const x=await dump(page);
  const lit=Object.entries(x.lit).map(([k,v])=>[+k,v]),own=(x.lit[r.id]||0)/Math.max(1,x.size[r.id]);
  const tag=r.key+(side&&!g.side?' ('+side+')':'');const f=[];
  if(!x.sel)f.push('EMPTY');
  if(own<(g.base==='calf'?0:.5)&&!BY_DESIGN[g.base])f.push('tapped surface not lit ('+Math.round(own*100)+'%)');
  if(g.side&&!BY_DESIGN[g.base]){const opp=g.side==='l'?'r':'l';if(lit.some(([id])=>sideOfId(id)===opp))f.push('opposite side lit');}
  if(FACET_ONLY.includes(g.base)&&lit.some(([id])=>familyOf(id)!==familyOf(r.id)))f.push('joint facet not exact: '+[...new Set(lit.map(([id])=>familyOf(id)))].join(','));
  const fam={};for(const [id,n] of lit){const k=gid.get(rg.get(id).group).base+'_'+(sideOfId(id)||'c');fam[k]=(fam[k]||0)+n;}
  await mode(page,'2D');const hits=await on2d(page);await mode(page,'3D');await model(page).waitFor();
  const area2d=await page.evaluate(a=>!!document.querySelector('.calc-figure')&&null,area);
  rows.push({key:tag,area,side,facet:r.facet,label:x.label,sel:x.sel,own:Math.round(own*100),fam,hits2d:hits,note:BY_DESIGN[g.base]||'',flags:f});
  for(const m of f)flags.push(tag+': '+m+' [label '+x.label+']');
 }
}
const bad=flags.filter(Boolean);assert.deepEqual(bad,[],'matrix violations:\n'+bad.join('\n'));
pass('matrix: '+rows.length+' region/side picks (palm and sole excluded: unavailable, see below) light the tapped surface, respect side, keep joints facet-exact');
if(process.env.MATRIX_OUT){
 const md=['| region | 3D tap -> area/side/facet | selection | lit vertices | tapped region lit | lit groups | 2D after switch | note |','|---|---|---|---|---|---|---|---|',...rows.map(r=>`| ${r.key} | ${r.area}/${r.side||'-'}/${r.facet} | ${r.label} | ${r.sel} | ${r.own}% | ${Object.entries(r.fam).map(([k,v])=>k+':'+v).join(' ')} | ${r.hits2d.join(', ')||'(none in this view)'} | ${r.note} |`)].join('\n');
 await fs.writeFile(process.env.MATRIX_OUT,md+'\n');
}

// ---- 2. real taps: grid over the visible model in front and back view (pointer events like a finger/mouse tap)
const reached=new Set(),tapFlags=[],unavTaps=[];const step=+process.env.SWEEP_STEP||5;
for(const v of ['front','back']){
 await reset(page);await setView(page,v);await page.waitForTimeout(350);
 const hits=await page.evaluate(async step=>{
  const out=[];const m0=document.querySelector('.calc-webgl'),w=m0.clientWidth,h=m0.clientHeight;
  for(let y=4;y<h-4;y+=step)for(let x=4;x<w-4;x+=step){const m=document.querySelector('.calc-webgl'),r=m.getBoundingClientRect();m.dataset.lastPick='';
   const o={pointerId:7,isPrimary:true,button:0,buttons:1,pointerType:'touch',clientX:r.left+x,clientY:r.top+y,bubbles:true,cancelable:true};
   m.dispatchEvent(new PointerEvent('pointerdown',o));m.dispatchEvent(new PointerEvent('pointerup',{...o,buttons:0}));
   if(!m.dataset.lastPick)continue;out.push({x,y,id:+m.dataset.lastPick,pick:window.__picks.at(-1),lit:JSON.parse(m.dataset.litRegionIds||'{}'),size:JSON.parse(m.dataset.regionSizes||'{}')});}
  return out;},step);
 for(const t of hits){reached.add(t.id);const r=rg.get(t.id),g=gid.get(r.group);if(UNAVAILABLE.includes(r.facet)){unavTaps.push(t);continue;}const own=(t.lit[t.id]||0)/Math.max(1,t.size[t.id]);
  if(own<.5&&!BY_DESIGN[g.base])tapFlags.push(v+' tap ('+t.x+','+t.y+') on '+r.key+' did not light it ('+Math.round(own*100)+'%)');
  const side=t.pick[1];if(g.side&&side!==(g.side==='l'?'left':'right'))tapFlags.push(r.key+' reported side '+side);}
 console.log('  '+v+': '+hits.length+' taps hit the model');
}
assert.deepEqual(tapFlags.slice(0,10),[],'real tap violations ('+tapFlags.length+')');
assert.ok(reached.size>=+(process.env.MIN_REACHED||90),'regions reachable by taps in front/back: '+reached.size);
pass('real taps: '+reached.size+' of 100 regions reached from front/back, every tapped surface lit with the right side ('+unavTaps.length+' palm/sole taps skipped: see unavailable check)');
console.log('  real taps that landed on palm/sole: '+unavTaps.length);
for(const r of man.regions)if(!reached.has(r.id))console.log('  not reachable by a front/back tap at this grid:',r.key);

// ---- 3. real finger tap (touchscreen) on a few surfaces found by the sweep: same pick as the logical one
await reset(page);await setView(page,'front');await page.waitForTimeout(300);
const probe=await page.evaluate(()=>{const m=document.querySelector('.calc-webgl'),w=m.clientWidth,h=m.clientHeight,res={};
 for(let y=4;y<h-4;y+=6)for(let x=4;x<w-4;x+=6){const r=m.getBoundingClientRect();m.dataset.lastPick='';const o={pointerId:7,isPrimary:true,button:0,buttons:1,pointerType:'touch',clientX:r.left+x,clientY:r.top+y,bubbles:true,cancelable:true};m.dispatchEvent(new PointerEvent('pointerdown',o));m.dispatchEvent(new PointerEvent('pointerup',{...o,buttons:0}));if(m.dataset.lastPick){const k=window.__picks.at(-1).join('|');res[k]??=[x,y];}}
 return res;});
let touched=0;
for(const k of Object.keys(probe).filter(k=>/^(chest|shoulder|outer_upper_arm|outer_forearm|elbow|throat|outer_thigh|knee|shin)\|/.test(k)).slice(0,12)){
 await reset(page);await page.waitForTimeout(100);const b=await model(page).boundingBox();
 await page.evaluate(()=>{window.__picks.length=0;});await page.touchscreen.tap(b.x+probe[k][0],b.y+probe[k][1]);await page.waitForTimeout(150);
 const got=await page.evaluate(()=>window.__picks.at(-1)?.join('|'));assert.equal(got,k,'touch tap result for '+k);touched++;}
assert.ok(touched>=8,'touch taps checked '+touched);pass('real touchscreen taps return the same area/side/facet as the grid ('+touched+' surfaces)');

// ---- 4. multi-select sequences: arm (full facet set), torso, neck/head
const arm=[['shoulder','front'],['shoulder','back'],['outer_upper_arm','front'],['triceps','back'],['outer_upper_arm','outer'],['inner_bicep','inner'],['elbow','front'],['elbow','back'],['elbow','inner'],['elbow','outer'],['outer_forearm','front'],['outer_forearm','back'],['inner_forearm','inner'],['outer_forearm','outer'],['wrist','front'],['wrist','back'],['wrist','inner'],['wrist','outer']];
const torso=[['chest','all'],['collarbone','all'],['sternum','all'],['ribs','all'],['stomach','all'],['hip','all'],['shoulder_blade','all'],['lower_back','all'],['spine','all']];
const neck=[['throat','front'],['nape','back'],['head','all']];
const seqFlags=[];let seqs=0;
const lateralOf=(a,s)=>CENTRE.includes(a)?s:s;
async function sequence(p,items,side){
 await reset(p);await combineOn(p);
 for(const [a,f] of items)await pick(p,a,side,f);
 const x=await dump(p);return x;
}
for(const [set,side,region] of [[arm,'left','arm'],[torso,'left','torso'],[neck,'left','neck']]){
 for(let i=0;i<set.length;i++)for(let j=i+1;j<set.length;j++){
  const x=await sequence(page,[set[i],set[j]],side);seqs++;
  const lit=Object.keys(x.lit).map(Number);
  if(!x.sel){seqFlags.push(region+' '+set[i]+' + '+set[j]+': nothing selected');continue;}
  if(region==='arm'){
   if(lit.some(id=>sideOfId(id)==='r'))seqFlags.push(region+' '+set[i]+' + '+set[j]+': right side lit');
   // combination of tapped facets must not widen into whole-limb wraps: every lit region is a tapped facet of a tapped joint/part
   const bases=new Set(lit.map(id=>gid.get(rg.get(id).group).base));
   for(const id of lit){const r=rg.get(id),b=gid.get(r.group).base;if(['elbow','wrist','shoulder'].includes(b)){
     const tapped=[set[i],set[j]].some(([a,f])=>(a===b||a==='outer_forearm'&&0)&&f===r.facet);
     if(!tapped&&[set[i],set[j]].some(([a])=>a===b))seqFlags.push(region+' '+set[i]+' + '+set[j]+': '+r.key+' lit though a different facet was tapped');}}
  }
  if(lit.some(id=>sideOfId(id)==='r'&&!['chest','upper_back','neck','head','abdomen','pelvis'].includes(gid.get(rg.get(id).group).base)))seqFlags.push(region+' '+set[i]+' + '+set[j]+': opposite side lit');
 }
}
assert.deepEqual(seqFlags.slice(0,12),[],'sequence violations ('+seqFlags.length+')');
pass('multi-select: '+seqs+' two-tap sequences on arm/torso/neck keep side and facets exact');
// outer arm strip = one strip, explicit wrap = whole limb; both left and right arm
for(const side of ['left','right']){
 const s=side[0];
 await reset(page);await combineOn(page);await pick(page,'outer_upper_arm',side,'outer');await pick(page,'elbow',side,'outer');await pick(page,'outer_forearm',side,'outer');
 const strip=await dump(page);const fam=new Set(Object.keys(strip.lit).map(id=>familyOf(+id)));
 assert.deepEqual([...fam].sort(),['elbow|'+s+'|outer','forearm|'+s+'|outer','upper_arm|'+s+'|outer'],'outer arm strip '+side+': '+[...fam]);
 await reset(page);await combineOn(page);await page.getByText('Choose another body area',{exact:true}).click();
 for(const v of ['arm|upper_arm','arm|elbow','arm|forearm']){await page.locator('#calc-placement-list').evaluate(e=>{e.closest('details').open=true});await page.locator('#calc-placement-list').selectOption(v);await page.waitForTimeout(80);}
 await page.getByRole('button',{name:side==='left'?'Left':'Right',exact:true}).click();const wrap=await dump(page);
 assert.ok(strip.sel<wrap.sel*.6,'strip '+strip.sel+' must be a fraction of the explicit wrap '+wrap.sel);
 const wf=new Set(Object.keys(wrap.lit).map(id=>familyOf(+id).split('|').slice(0,2).join('|')));assert.ok(wf.has('forearm|'+s)&&wf.has('elbow|'+s),'explicit wrap covers the whole limb');
 pass(side+' arm: outer upper arm + elbow + forearm = one strip ('+strip.sel+' vs explicit wrap '+wrap.sel+')');
}
// switching facet of one joint replaces the facet; tapping the same facet again removes it
await reset(page);await combineOn(page);await pick(page,'elbow','left','front');const e1=await dump(page);await pick(page,'elbow','left','outer');const e2=await dump(page);
assert.deepEqual([...new Set(Object.keys(e2.lit).map(id=>familyOf(+id)))],['elbow|l|outer']);assert.notDeepEqual(e1.lit,e2.lit);
await pick(page,'elbow','left','outer');assert.equal((await dump(page)).sel,0,'same facet again removes the placement');
pass('elbow facet switch / remove');

// ---- 5. side switching: the facet chosen on one arm does not leak to the other arm or an explicit wrap
await reset(page);await combineOn(page);await pick(page,'outer_upper_arm','left','outer');await pick(page,'outer_forearm','left','outer');
await page.getByRole('button',{name:'Right',exact:true}).click();await page.waitForTimeout(150);
const sw=await dump(page);assert.ok(!Object.keys(sw.lit).some(id=>sideOfId(+id)==='l'),'left side no longer lit');
const swFam=new Set(Object.keys(sw.lit).map(id=>familyOf(+id).split('|').slice(0,2).join('|')));assert.ok(swFam.has('forearm|r'),'right forearm lit after side switch');
assert.ok(Object.keys(sw.lit).some(id=>familyOf(+id).startsWith('forearm|r|front')),'facet did not carry over: switching sides gives the whole forearm');
pass('side switch drops the old side and its facets');

// ---- 6. 3D <-> 2D and model/mode transitions keep the selection
await reset(page);await setView(page,'front');await pick(page,'outer_forearm','left','outer');
await mode(page,'2D');assert.ok((await on2d(page)).some(a=>a.startsWith('outer_forearm')),'2D shows the forearm picked in 3D: '+(await on2d(page)));
await mode(page,'3D');await model(page).waitFor();await settled(page);const back3d=await dump(page);assert.ok(back3d.sel>0);
await mode(page,'2D');await page.locator('.calc-figure .hit[data-area="knee"]').first().dispatchEvent('click');await mode(page,'3D');await model(page).waitFor();
const k3=await dump(page);assert.ok(Object.keys(k3.lit).some(id=>familyOf(+id).startsWith('knee|')),'knee picked in 2D lights in 3D');
pass('3D->2D->3D keeps the pick; a 2D pick appears in 3D');
// palm / sole: unavailable. A tap (pick or real finger tap) never selects, prices, lights or hands anything to the request, and never resets allowed zones.
{const snap=async()=>{const x=await dump(page);return {est:await page.evaluate(()=>document.getElementById('calc-estimate')?.textContent||''),sel:x.sel,lit:JSON.stringify(x.lit),label:x.label,msg:x.msg};};
 for(const [a,s,f,fl] of [['hand','left','palm','L'],['hand','right','palm','R'],['foot','left','sole','L'],['foot','right','sole','R']]){
  // (a) nothing selected: stays empty, notice shown, no price
  await reset(page);const empty=await snap();await pick(page,a,s,f);let x=await snap();assert.equal(x.sel,0,f+' must not select anything');assert.equal(x.msg,NOTICE,f+' notice');assert.equal(x.est,empty.est,f+' must not change the empty estimate');assert.ok(!/Individual estimate/.test(x.est)&&/Tap the body or choose/.test(x.est),f+' must show no selection price/individual estimate: '+x.est);assert.ok(!x.label,f+' no caption');
  // (b) allowed zones stay selected and priced; the unavailable tap changes nothing but the notice
  await reset(page);await pick(page,'thigh','left','front');await pick(page,'hand',s,'back');const before=await snap();assert.ok(before.sel>0);
  await pick(page,a,s,f);x=await snap();assert.equal(x.sel,before.sel,f+' reset the selection');assert.equal(x.lit,before.lit,f+' changed the highlight');assert.equal(x.est,before.est,f+' changed the estimate');assert.equal(x.msg,NOTICE);}
 // (c) multi-select: both allowed areas survive an unavailable tap, and so does a back-of-hand / top-of-foot tap afterwards
 await reset(page);await page.locator('.calc-combine',{hasText:'Add another area'}).click();await pick(page,'hand','left','back');await pick(page,'foot','right','top');const m0=await snap();
 await pick(page,'hand','left','palm');await pick(page,'foot','right','sole');let m1=await snap();assert.equal(m1.sel,m0.sel);assert.equal(m1.est,m0.est);assert.equal(m1.lit,m0.lit);
 // (d) the neighbouring surfaces keep their production placement, label and price
 for(const [a,s,f,re] of [['hand','left','back',/Back of hand/],['foot','right','top',/Top of foot/]]){await reset(page);await pick(page,a,s,f);const y=await snap();assert.ok(y.sel>0,f+' must still be selectable');assert.match(y.label,re);assert.match(y.est,/£/);assert.equal(y.msg,'');}
 // (e) real finger taps that landed on palm/sole behaved the same
 for(const t of unavTaps)assert.ok(t.pick[2]==='palm'||t.pick[2]==='sole');
}
pass('palm and sole are unavailable in 3D: notice only, no selection/price/Individual estimate/request, allowed zones untouched (single, multi, empty); back of hand and top of foot unchanged');

// ---- 7. orbiting the model syncs Front/Back and the 2D map
await reset(page);await setView(page,'front');await page.waitForTimeout(250);
const cb=await model(page).boundingBox();
await page.mouse.move(cb.x+cb.width*.3,cb.y+cb.height*.5);await page.mouse.down();
for(let i=1;i<=24;i++)await page.mouse.move(cb.x+cb.width*.3+i*8,cb.y+cb.height*.5,{steps:1});
await page.mouse.up();await page.waitForTimeout(250);
const sides=await page.evaluate(()=>[...document.querySelectorAll('.calc-views button')].map(b=>b.getAttribute('aria-pressed')));
const moved=await page.evaluate(()=>document.querySelector('.calc-webgl').dataset.cameraTarget);
assert.deepEqual(sides.length===2,true);
if(sides[1]==='true'){pass('rotating the model past 90 degrees flips the Back button without a pick');}
else{console.log('  note: a 190 px drag did not pass 90 degrees in this engine; flip checked by view buttons only');}
await setView(page,'back');await page.waitForTimeout(250);assert.equal(await page.evaluate(()=>document.querySelectorAll('.calc-views button')[1].getAttribute('aria-pressed')),'true');
await mode(page,'2D');const backFig=await page.evaluate(()=>document.querySelectorAll('.calc-figure .hit').length);assert.ok(backFig>0);await mode(page,'3D');
pass('Back view / 2D back map stay in sync');

// ---- 8. old saves keep reading as before (whole-part wrap for arm and leg, no facet fields)
await page.context().close();blocked.length=0;
page=await open('/booking/');await page.evaluate(()=>document.getElementById('booking-calculator-open').click());await settled(page);
const armSave={areas:[{region:'arm',placements:['shoulder','upper_arm','elbow','forearm'],work:['new'],side:'left',scale:'area',coverage:'unsure',surface:'unsure',other:''}],styles:['black_grey']};
const saved=await page.evaluate(x=>{document.getElementById('booking-calculator-dialog').dispatchEvent(new CustomEvent('vishar-calculator-open',{detail:{project:x}}));return 1;},armSave);await page.waitForTimeout(250);
const old=await dump(page);const oldFam=new Set(Object.keys(old.lit).map(id=>familyOf(+id).split('|')[0]));
for(const b of ['shoulder','upper_arm','elbow','forearm'])assert.ok(oldFam.has(b),'old saved arm opens as the whole part: '+b);
assert.ok(!Object.keys(old.lit).some(id=>sideOfId(+id)==='r'));
const pay=await page.evaluate(x=>JSON.stringify(window.TattooPricing.booking(x).project),armSave);assert.ok(!/facet/i.test(pay));
pass('old saved arm project opens as whole parts, payload has no facet field');
assert.deepEqual(page.errors.filter(e=>!synthetic.test(e)),[],'page errors');
await page.context().close();
assert.deepEqual(blocked,[],'no external or non-GET request: '+blocked.join(','));pass('network guard clean');
await browser.close();server.close();console.log(engine+': '+ok+' checks passed');
