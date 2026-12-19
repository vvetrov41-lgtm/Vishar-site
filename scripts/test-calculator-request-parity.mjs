// Request parity: for every 3D pick the project handed to the booking form (areas, placements, side, surface, other, styles) and
// the estimate must be byte-identical to the base build (current production). Facets/captions are display state only.
// Usage: node scripts/test-calculator-request-parity.mjs <candidate dist> <base dist> [chromium|webkit]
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
const bases=async root=>{const rev=(await fs.readdir(path.join(root,'assets/js/calculator3d'))).find(d=>d.startsWith('v4-'));const src=await fs.readFile(path.join(root,'assets/js/calculator3d',rev,'viewer.js'),'utf8');const m=src.match(/\{head:\{label:"Head".*?ankle:\{[^}]*\}\}/s);return {B:new Function('return '+m[0])(),man:JSON.parse(await fs.readFile(path.join(root,'assets/js/calculator3d',rev,'male.regions.json'),'utf8'))};};
const bc=await bases(rootC),bb=await bases(rootB);
assert.deepEqual(bc.B,bb.B,'viewer -> calculator area table is identical to the base');
assert.deepEqual(bc.man.regions,bb.man.regions);pass('viewer area table and region manifest are identical to the base (same taps send the same area/side/facet)');
const man=bc.man,groups=new Map(man.groups.map(g=>[g.id,g])),CENTRE=['head','neck','chest','upper_back','abdomen','pelvis'];
const picks=[];
for(const r of man.regions){const g=groups.get(r.group),def=bc.B[g.base],area=typeof def.area==='string'?def.area:(def.area[r.facet]||def.area['*']);
 for(const side of g.side==='l'?['left']:g.side==='r'?['right']:CENTRE.includes(g.base)?['left','right']:[null])picks.push([area,side,r.facet,r.key]);}
const apply=async(p,steps,multi)=>{
 await p.evaluate(()=>document.getElementById('calc-reset').click());await p.waitForTimeout(60);
 if(multi){const b=p.locator('.calc-combine',{hasText:'Add another area'});if(await b.count())await b.click();}
 for(const [a,s,f] of steps)await p.evaluate(([a,s,f])=>window.__pick(a,s,f),[a,s,f]);
 await p.evaluate(()=>{window.__applied=null;});await p.locator('#calc-next').click({timeout:3000}).catch(()=>{});await p.waitForTimeout(30);
 const raw=await p.evaluate(()=>window.__applied);if(!raw)return {applied:null};
 const est=await p.evaluate(x=>{const e=window.TattooPricing.estimate(JSON.parse(x));return e?{price:e.price,time:e.time,numeric:e.numeric,sessions:e.sessions||null}:null;},raw);
 const booking=await p.evaluate(x=>JSON.stringify(window.TattooPricing.booking(JSON.parse(x))),raw);
 return {applied:raw,est,booking};
};
const diffs=[];let n=0,withRequest=0,unav=0;
for(const mode of ['single','multi']){
 for(const [a,s,f,k] of picks){
  if(f==='palm'||f==='sole'){const c=await apply(pc,[[a,s,f]],mode==='multi');unav++;if(c.applied)diffs.push(mode+' '+k+': palm/sole produced a request '+c.applied.slice(0,200));continue;}const c=await apply(pc,[[a,s,f]],mode==='multi'),b=await apply(pb,[[a,s,f]],mode==='multi');n++;if(c.applied)withRequest++;
  if(JSON.stringify(c)!==JSON.stringify(b))diffs.push(mode+' '+k+' ('+a+'/'+s+'/'+f+'): base '+JSON.stringify(b).slice(0,260)+' | candidate '+JSON.stringify(c).slice(0,260));}
}
assert.deepEqual(diffs,[],'request differs from base for '+diffs.length+' picks');
pass(unav+' palm/sole picks (single and multi) produce no project and no request (deliberate departure from the base)');
pass('single and multi: '+n+' picks give the identical booking project, estimate and booking payload as the base ('+withRequest+' with a request)');
// two-tap sequences on distinct parts: identical; same-part sequences are the deliberate facet switch (reported, not compared)
const PART={shoulder:'shoulder',outer_upper_arm:'upper_arm',triceps:'upper_arm',inner_bicep:'inner_bicep',elbow:'elbow',outer_forearm:'forearm',inner_forearm:'forearm',wrist:'wrist',chest:'chest',collarbone:'collarbone',sternum:'sternum',ribs:'ribs',stomach:'stomach',hip:'hip',shoulder_blade:'shoulder_blade',lower_back:'lower_back',spine:'spine',throat:'throat',nape:'nape',head:'head',hand:'hand',fingers:'fingers',outer_thigh:'thigh',hamstring:'thigh',inner_thigh:'thigh',knee:'knee',shin:'shin',calf:'calf',ankle:'ankle',foot:'foot'};
const sets=[[['shoulder','front'],['shoulder','back'],['outer_upper_arm','front'],['triceps','back'],['outer_upper_arm','outer'],['inner_bicep','inner'],['elbow','front'],['elbow','outer'],['outer_forearm','front'],['inner_forearm','inner'],['outer_forearm','outer'],['wrist','front'],['wrist','inner'],['hand','back'],['fingers','fingers']],
 [['chest','all'],['collarbone','all'],['sternum','all'],['ribs','all'],['stomach','all'],['hip','all'],['shoulder_blade','all'],['lower_back','all'],['spine','all'],['throat','front'],['nape','back'],['head','all']],
 [['outer_thigh','front'],['hamstring','back'],['inner_thigh','inner'],['outer_thigh','outer'],['knee','front'],['knee','outer'],['shin','front'],['calf','back'],['ankle','front'],['ankle','outer'],['foot','top']]];
let seq=0,same=0;const sdiff=[];
for(const [si,set] of sets.entries())for(let i=0;i<set.length;i++)for(let j=i+1;j<set.length;j++){
 const side=si===2?'right':'left',A=set[i],Bt=set[j];if(PART[A[0]]===PART[Bt[0]]){same++;continue;}
 const c=await apply(pc,[[A[0],side,A[1]],[Bt[0],side,Bt[1]]],true),b=await apply(pb,[[A[0],side,A[1]],[Bt[0],side,Bt[1]]],true);seq++;
 if(JSON.stringify(c)!==JSON.stringify(b))sdiff.push(A+' + '+Bt+': base '+JSON.stringify(b).slice(0,200)+' | candidate '+JSON.stringify(c).slice(0,200));}
assert.deepEqual(sdiff,[],'sequence request differs from base for '+sdiff.length);
pass(seq+' two-tap sequences on distinct parts give identical requests ('+same+' same-part pairs are the deliberate facet switch and are not compared)');
assert.deepEqual(pc.errors.filter(e=>!synthetic.test(e)),[]);
assert.deepEqual(blocked,[],'no external or non-GET request: '+blocked.join(','));pass('network guard clean');
await browser.close();C.s.close();B.s.close();console.log(engine+': '+ok+' checks passed');
