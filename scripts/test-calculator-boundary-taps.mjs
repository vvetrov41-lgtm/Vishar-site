// Boundary taps: a finger tap just inside both sides of fragile region borders, per LOD. For every sample:
// ground-truth visible surface (replicated camera + mesh ray) vs the tapped region, highlight, and the request handed to the booking form vs the base build.
// Classes: HIT (surface under the finger is the intended one), BORDER-SNAP (the pixel on the intended side shows the neighbour of the pair: jagged border, app agrees with what is visible),
// JUNCTION (the pixel shows a third region that touches the same border, i.e. a corner where three regions meet), OVERLAPPED (another body part is in front: legitimate occlusion), MISFIRE (a third region at the same depth is under the finger). Independently: PIPELINE = the app caught something other than the visible surface.
// Request parity: for every 3D pick the project handed to the booking form (areas, placements, side, surface, other, styles) and
// the estimate must be byte-identical to the base build (current production). Facets/captions are display state only.
// Usage: node scripts/test-calculator-boundary-taps.mjs <candidate dist> <base dist> [chromium|webkit] [lod: 1|0|both]
// Env: PLAYWRIGHT_MODULE, PER_PAIR (samples per region pair and view, default 3), TAP_PX (offset inside each side, default 2), BOUNDARY_OUT (json report).
const pwm=await import(process.env.PLAYWRIGHT_MODULE||'playwright'),pw=pwm.default||pwm;
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';


import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import crypto from 'node:crypto';
const rootC=path.resolve(process.argv[2]||'dist'),rootB=path.resolve(process.argv[3]||'');const engine=process.argv[4]||'chromium',lodArg=process.argv[5]||'both';
const PER_PAIR=+process.env.PER_PAIR||3,TAP=+process.env.TAP_PX||2;
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.glb':'model/gltf-binary','.svg':'image/svg+xml','.woff2':'font/woff2','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg'};
const serve=async root=>{const s=createServer(async(q,r)=>{try{let f=path.resolve(root,'.'+decodeURIComponent(new URL(q.url,'http://x').pathname));if(!f.startsWith(root))throw 0;if((await fs.stat(f)).isDirectory())f=path.join(f,'index.html');r.writeHead(200,{'content-type':mime[path.extname(f)]||'application/octet-stream'});r.end(await fs.readFile(f));}catch{r.writeHead(404);r.end('nf');}});await new Promise(r=>s.listen(0,'127.0.0.1',r));return {s,origin:'http://127.0.0.1:'+s.address().port};};
const type=pw[engine],browser=await type.launch(engine==='chromium'?{args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{});
const blocked=[];let ok=0;const pass=m=>{ok++;console.log('PASS',m);};const synthetic=/setPointerCapture|releasePointerCapture|object can not be found|No active pointer/i;
async function dialog(origin,lod){
 const ctx=await browser.newContext({...pw.devices['iPhone 14'],viewport:{width:430,height:932}});
 await ctx.route('**/*',r=>{const u=new URL(r.request().url());if(u.origin!==origin||r.request().method()!=='GET'){blocked.push(r.request().method()+' '+u.href.slice(0,80));return r.abort();}return r.continue();});
 await ctx.addInitScript(lod1=>{if(lod1)Object.defineProperty(navigator,'connection',{configurable:true,value:{saveData:true}});window.__applied=null;window.__picks=[];let f;
  Object.defineProperty(window,'VisharCalculator3D',{configurable:true,get:()=>f,set(v){f=Object.assign((host,o)=>{const p=o.onPick;return v(host,{...o,onPick:(...a)=>{window.__picks.push(a);p(...a);}});},v);}});
  document.addEventListener('vishar-calculator-apply',e=>{window.__applied=JSON.stringify(e.detail);e.stopImmediatePropagation();},true);},lod===1);
 const page=await ctx.newPage();page.errors=[];page.on('pageerror',e=>page.errors.push(e.message));
 await page.goto(origin+'/booking/');const d=page.getByRole('button',{name:'Decline',exact:true});if(await d.isVisible().catch(()=>false))await d.click();
 await page.evaluate(()=>document.getElementById('booking-calculator-open').click());
 await page.locator('.calc-webgl[data-ready="true"]').waitFor({timeout:40000});
 if(lod===0)await page.locator('.calc-webgl[data-detail="high"]').waitFor({timeout:60000});
 else assert.equal(await page.locator('.calc-webgl').getAttribute('data-detail'),null,'LOD1 page must not have swapped to the high detail model');
 await page.waitForTimeout(400);return page;
}
const revOf=async root=>(await fs.readdir(path.join(root,'assets/js/calculator3d'))).find(d=>d.startsWith('v4-'));
const revC=await revOf(rootC),revB=await revOf(rootB);
const sha=async f=>crypto.createHash('sha256').update(await fs.readFile(f)).digest('hex');
for(const f of ['male_lod0.glb','male_lod1.glb','male.regions.json'])assert.equal(await sha(path.join(rootC,'assets/js/calculator3d',revC,f)),await sha(path.join(rootB,'assets/js/calculator3d',revB,f)),f+' is byte-identical to the base');
pass('GLB LOD0, LOD1 and the region manifest are byte-identical to the base');
const man=JSON.parse(await fs.readFile(path.join(rootC,'assets/js/calculator3d',revC,'male.regions.json'),'utf8')),rg=new Map(man.regions.map(r=>[r.id,r])),gid=new Map(man.groups.map(g=>[g.id,g]));
const BY_DESIGN=['pelvis','glutes','chest','upper_back'];
const baseOf=id=>gid.get(rg.get(id).group).base;
async function loadGeo(file){
 const buf=await fs.readFile(path.join(rootC,'assets/js/calculator3d',revC,file));const ab=buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength);
 const g=await new Promise((res,rej)=>new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(ab,'',res,rej));
 let src;g.scene.traverse(o=>{if(o.isMesh&&!src)src=o;});src.updateWorldMatrix(true,false);
 const geo=src.geometry,pos=geo.attributes.position,d=geo.attributes._data,idx=geo.index,world=src.matrixWorld.clone();
 const P=[];for(let i=0;i<pos.count;i++){const sc=pos.normalized?1/(pos.array instanceof Int16Array?32767:pos.array instanceof Uint16Array?65535:pos.array instanceof Int8Array?127:255):1;P.push(new THREE.Vector3(pos.getX(i)*sc,pos.getY(i)*sc,pos.getZ(i)*sc).applyMatrix4(world));}
 const fg=new THREE.BufferGeometry();fg.setAttribute('position',new THREE.BufferAttribute(new Float32Array(P.flatMap(v=>[v.x,v.y,v.z])),3));fg.setIndex(new THREE.BufferAttribute(Uint32Array.from({length:idx.count},(_,i)=>idx.getX(i)),1));
 const mesh=new THREE.Mesh(fg,new THREE.MeshBasicMaterial());mesh.updateMatrixWorld(true);
 const reg=i=>Math.round(d.getX(i));
 const raw=i=>pos.getX(i)+','+pos.getY(i)+','+pos.getZ(i);
 return {mesh,P,idx,reg,raw,tri:idx.count/3};
}
function samplesFor(geo,w,h){
 const {P,idx,reg,raw,tri}=geo,weld=new Map(),wid=new Array(P.length);
 const key=v=>Math.round(v.x*1e5)+','+Math.round(v.y*1e5)+','+Math.round(v.z*1e5);
 for(let i=0;i<P.length;i++){const k=raw(i);if(!weld.has(k))weld.set(k,weld.size);wid[i]=weld.get(k);}
 const edges=new Map(),cen=new Array(tri),byReg=new Map();
 for(let t=0;t<tri;t++){const v=[idx.getX(t*3),idx.getX(t*3+1),idx.getX(t*3+2)];cen[t]=P[v[0]].clone().add(P[v[1]]).add(P[v[2]]).multiplyScalar(1/3);const r=reg(v[0]);let L=byReg.get(r);if(!L)byReg.set(r,L=[]);L.push(t);
  for(let e=0;e<3;e++){const a=v[e],b=v[(e+1)%3],ka=wid[a],kb=wid[b],k=ka<kb?ka+'_'+kb:kb+'_'+ka;let E=edges.get(k);if(!E)edges.set(k,E=[]);E.push({t,a,b,c:v[(e+2)%3]});}}
 const pairs=new Map();
 for(const L of edges.values()){if(L.length!==2)continue;const ra=reg(L[0].a),rb=reg(L[1].a);if(ra===rb)continue;const k=ra<rb?ra+'_'+rb:rb+'_'+ra;let q=pairs.get(k);if(!q)pairs.set(k,q=[]);q.push(ra<rb?[L[0],L[1]]:[L[1],L[0]]);}
  geo.adj=new Set([...pairs.keys()].flatMap(k=>{const [a,b]=k.split('_');return [a+'_'+b,b+'_'+a];}));
 const mid=e=>P[e.a].clone().add(P[e.b]).multiplyScalar(.5);
 const out=[],R=.07;
 for(const view of ['front','back']){
  const cam=new THREE.PerspectiveCamera(34,w/h,.05,30);cam.position.set(0,.85,view==='back'?-3.65:3.65);cam.lookAt(0,.84,0);cam.updateMatrixWorld(true);cam.updateProjectionMatrix();
  const toPx=v=>{const p=v.clone().project(cam);return [(p.x+1)/2*w,(1-p.y)/2*h];};
  for(const [k,list] of pairs){
   const mids=list.map(([ea])=>mid(ea)),vis=[];
   list.forEach(([ea,eb],n)=>{
    const M=mids[n],tn=e=>new THREE.Vector3().subVectors(P[e.b],P[e.a]).cross(new THREE.Vector3().subVectors(P[e.c],P[e.a])).normalize(),toCam=cam.position.clone().sub(M).normalize();
    if(tn(ea).dot(toCam)<.4||tn(eb).dot(toCam)<.4)return;
    // local border tangent: principal axis of nearby border midpoints of this pair
    const near=mids.filter(m=>m.distanceTo(M)<R);if(near.length<2)return;
    const c=near.reduce((s,m)=>s.add(m),new THREE.Vector3()).multiplyScalar(1/near.length);let T=new THREE.Vector3(1,.3,.2).normalize();
    for(let it=0;it<12;it++){const nt=new THREE.Vector3();for(const m of near){const d=m.clone().sub(c);nt.add(d.multiplyScalar(d.dot(T)));}if(nt.length()<1e-12)return;T=nt.normalize();}
    const S=toPx(M),S2=toPx(M.clone().add(T.clone().multiplyScalar(.006)));let tx=S2[0]-S[0],ty=S2[1]-S[1];const tl=Math.hypot(tx,ty);if(tl<.2)return;tx/=tl;ty/=tl;let ux=-ty,uy=tx;
    const [ra,rb]=[reg(ea.a),reg(eb.a)];const avg=r=>{const ps=byReg.get(r).filter(t=>cen[t].distanceTo(M)<R*1.5).map(t=>cen[t]);if(!ps.length)return null;const q=ps.reduce((s,m)=>s.add(m),new THREE.Vector3()).multiplyScalar(1/ps.length);return toPx(q);};
    const pa=avg(ra),pb=avg(rb);if(!pa||!pb)return;if((pa[0]-pb[0])*ux+(pa[1]-pb[1])*uy<0){ux=-ux;uy=-uy;}
    if(S[0]<TAP+2||S[1]<TAP+2||S[0]>w-TAP-2||S[1]>h-TAP-2)return;
    vis.push({y:M.y,S,u:[ux,uy],dist:cam.position.distanceTo(M),ra,rb});
   });
   vis.sort((a,b)=>a.y-b.y);const K=Math.min(PER_PAIR,vis.length);
   for(let i=0;i<K;i++)out.push({view,...vis[Math.floor((i+.5)*vis.length/K)]});
  }
 }
 return out;
}
function truth(geo,w,h,view,px){
 const cam=new THREE.PerspectiveCamera(34,w/h,.05,30);cam.position.set(0,.85,view==='back'?-3.65:3.65);cam.lookAt(0,.84,0);cam.updateMatrixWorld(true);cam.updateProjectionMatrix();
 const ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2(px[0]/w*2-1,-(px[1]/h)*2+1),cam);const hit=ray.intersectObject(geo.mesh,false)[0];
 return hit?{id:geo.reg(hit.face.a),dist:hit.distance}:null;
}
const pc0=null;
const lods=lodArg==='both'?[1,0]:[+lodArg];
const report={};
const stats={};
const C=await serve(rootC),B=await serve(rootB);
for(const lod of lods){
 const pc=await dialog(C.origin,lod),pb=await dialog(B.origin,lod);
 const rect=await pc.locator('.calc-webgl').boundingBox(),rectB=await pb.locator('.calc-webgl').boundingBox();
 assert.equal(Math.round(rect.width),Math.round(rectB.width));assert.equal(Math.round(rect.height),Math.round(rectB.height));
 const w=rect.width,h=rect.height;
 const geo=await loadGeo('male_lod'+lod+'.glb');
 const samples=samplesFor(geo,w,h);console.log('LOD'+lod+': canvas '+Math.round(w)+'x'+Math.round(h)+', '+samples.length+' border samples ('+new Set(samples.map(s=>Math.min(s.ra,s.rb)+'_'+Math.max(s.ra,s.rb))).size+' region pairs)');
 const st={none:0,offByPx:0,junction:0,unav:0,taps:0,hit:0,snap:0,overlapped:0,misfire:0,pipeline:[],highlight:[],request:[],pick:[],misfires:[],byPair:{}};
 const tap=async(p,view,x,y)=>p.evaluate(async([view,x,y])=>{document.getElementById('calc-reset').click();if(view==='back')[...document.querySelectorAll('.calc-views button')].find(b=>b.textContent.trim()==='Back').click();await new Promise(r=>setTimeout(r,view==='back'?350:60));const m=document.querySelector('.calc-webgl'),r=m.getBoundingClientRect();m.dataset.lastPick='';window.__picks.length=0;window.__applied=null;
   const o={pointerId:9,isPrimary:true,button:0,buttons:1,pointerType:'touch',clientX:r.left+x,clientY:r.top+y,bubbles:true,cancelable:true};
   m.dispatchEvent(new PointerEvent('pointerdown',o));m.dispatchEvent(new PointerEvent('pointerup',{...o,buttons:0}));
   if(!window.__picks.length)return null;document.getElementById('calc-next').click();
   const lit=JSON.parse(m.dataset.litRegionIds||'{}'),size=JSON.parse(m.dataset.regionSizes||'{}'),id=m.dataset.lastPick?+m.dataset.lastPick:-1;
   return {id,pick:window.__picks.at(-1),own:(lit[id]||0)/Math.max(1,size[id]),applied:window.__applied};
  },[view,x,y]);
 let curView=null;
 for(const s of samples){
  if(s.view!==curView){for(const p of [pc,pb]){await p.evaluate(()=>document.getElementById('calc-reset').click());await p.getByRole('button',{name:s.view==='back'?'Back':'Front',exact:true}).first().click();}curView=s.view;await pc.waitForTimeout(500);await pb.waitForTimeout(100);}
  for(const side of ['a','b']){
   const sign=side==='a'?1:-1,q=[s.S[0]+sign*TAP*s.u[0],s.S[1]+sign*TAP*s.u[1]],want=side==='a'?s.ra:s.rb;
   const gt=truth(geo,w,h,s.view,q);const label=rg.get(s.ra).key+' | '+rg.get(s.rb).key+' ['+s.view+', '+side+', px '+q.map(v=>v.toFixed(1))+']';
   const pairKey=[s.ra,s.rb].sort((a,b)=>a-b).map(i=>rg.get(i).key).join(' | ');st.byPair[pairKey]??={hit:0,snap:0,overlapped:0,misfire:0};
   const c=await tap(pc,s.view,q[0],q[1]),b=await tap(pb,s.view,q[0],q[1]);st.taps++;
   // hit: ground truth vs what the app caught
   if(!gt){st.none++;if(c)st.pipeline.push(label+': tap caught '+rg.get(c.id).key+' but no surface is under the pixel');continue;}
   if(c&&c.id!==gt.id){st.offByPx++;}
   const near=new Set([[1,0],[-1,0],[0,1],[0,-1]].map(([dx,dy])=>truth(geo,w,h,s.view,[q[0]+dx,q[1]+dy])?.id));
   if(!c||(c.id!==gt.id&&!near.has(c.id)))st.pipeline.push(label+': ground-truth '+rg.get(gt.id).key+' vs tapped '+(c?rg.get(c.id).key:'nothing'));
   // intended surface classification
   const other=side==='a'?s.rb:s.ra;
   if(gt.id===want){st.hit++;st.byPair[pairKey].hit++;}
   else if(gt.id===other){st.snap++;st.byPair[pairKey].snap++;}
   else if(gt.dist<s.dist-.012){st.overlapped++;st.byPair[pairKey].overlapped++;}
   else if(geo.adj.has(gt.id+'_'+want)||geo.adj.has(gt.id+'_'+other)){st.junction++;st.byPair[pairKey].junction=(st.byPair[pairKey].junction||0)+1;}
   else{st.misfire++;st.byPair[pairKey].misfire++;st.misfires.push(label+': intended '+rg.get(want).key+' caught third region '+rg.get(gt.id).key+' ('+((gt.dist-s.dist)*1000).toFixed(1)+' mm)');}
   if(!c)continue;
   const unav=['palm','sole'].includes(rg.get(c.id).facet);if(unav)st.unav++;
   // highlight: the caught surface is lit
   if(!unav&&c.own<.5&&!BY_DESIGN.includes(baseOf(c.id)))st.highlight.push(label+': caught '+rg.get(c.id).key+' only '+Math.round(c.own*100)+'% lit');
   // zone/request/price: same pick and identical booking project + estimate as the base build
   if(!b||JSON.stringify(c.pick)!==JSON.stringify(b.pick))st.pick.push(label+': candidate pick '+JSON.stringify(c.pick)+' base '+JSON.stringify(b?.pick));
   const rq=async(p,x)=>x?.applied?p.evaluate(a=>{const e=window.TattooPricing.estimate(JSON.parse(a));return JSON.stringify([a,e&&[e.price,e.time,e.numeric],window.TattooPricing.booking(JSON.parse(a))]);},x.applied):null;
   const rc=await rq(pc,c),rb=await rq(pb,b);if(unav){if(rc!==null)st.request.push(label+': palm/sole produced a request');}else if(rc!==rb)st.request.push(label+': request/estimate differs from base');
  }
 }
 console.log('  taps '+st.taps+': HIT '+st.hit+', BORDER-SNAP '+st.snap+', JUNCTION '+st.junction+', exactly the replica surface except '+st.offByPx+' within 1 px, NO-SURFACE (just outside the silhouette; the app caught nothing either) '+st.none+', OVERLAPPED '+st.overlapped+', MISFIRE '+st.misfire+'; pipeline mismatches '+st.pipeline.length+', highlight '+st.highlight.length+', pick vs base '+st.pick.length+', request vs base '+st.request.length);
 for(const k of ['misfires','pipeline','highlight','pick','request'])for(const m of st[k].slice(0,8))console.log('   '+k+': '+m);
 report['lod'+lod]={canvas:[w,h],samples:samples.length,taps:st.taps,hit:st.hit,snap:st.snap,junction:st.junction,none:st.none,overlapped:st.overlapped,misfire:st.misfire,misfires:st.misfires,pipeline:st.pipeline,highlight:st.highlight,pick:st.pick,request:st.request,byPair:st.byPair};
 assert.deepEqual(st.pipeline,[],'LOD'+lod+': tapped region differs from the visible surface under the finger');
 assert.deepEqual(st.pick,[],'LOD'+lod+': picked zone differs from the base');
 assert.deepEqual(st.request,[],'LOD'+lod+': booking project / estimate differs from the base');
 assert.deepEqual(st.highlight,[],'LOD'+lod+': a caught surface is not highlighted');
 assert.equal(st.misfire,0,'LOD'+lod+': '+st.misfire+' visible surfaces were mis-caught');
 pass('LOD'+lod+': '+st.taps+' taps just inside both sides of '+Object.keys(st.byPair).length+' borders: '+st.hit+' hit, '+st.snap+' border-snap (pixel shows the neighbour), '+st.junction+' junction (a third region meeting the same corner within the tap offset), '+st.overlapped+' overlapped (legitimate), 0 mis-caught; highlight, zone, request and price equal the base');
 assert.deepEqual(pc.errors.filter(e=>!synthetic.test(e)),[]);await pc.context().close();await pb.context().close();
}
if(process.env.BOUNDARY_OUT)await fs.writeFile(process.env.BOUNDARY_OUT,JSON.stringify(report,null,1));
assert.deepEqual(blocked,[],'no external or non-GET request: '+blocked.join(','));pass('network guard clean');
await browser.close();C.s.close();B.s.close();console.log(engine+': '+ok+' checks passed');
