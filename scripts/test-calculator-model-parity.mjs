// Local synthetic browser parity: run prepare-calculator-3d.mjs first.
// PLAYWRIGHT_MODULE and PLAYWRIGHT_EXECUTABLE are optional. Arguments: served root, optional JSON output.
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||"playwright");
import {createServer} from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve(process.argv[2]||'.'),result=[];
const output=process.argv[3];
const mime={'.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.glb':'model/gltf-binary','.svg':'image/svg+xml','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{try{let url=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+decodeURIComponent(url.pathname));if(file!==root&&!file.startsWith(root+path.sep))throw Error('outside root');if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({...(process.env.PLAYWRIGHT_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE}:{}),args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
for(const version of ['v2','v4'])for(const lod of [1,0]){
 const context=await browser.newContext({viewport:{width:390,height:844}});
 await context.addInitScript(low=>{if(low)Object.defineProperty(navigator,'connection',{value:{saveData:true},configurable:true});},lod===1);
 await context.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.origin!==origin||r.request().method()!=='GET')return r.abort();
  if(/\/calculator3d\/v4-[a-f0-9]+\/(male_lod[01]\.glb|male\.regions\.json)$/.test(u.pathname)){
   const f=path.basename(u.pathname),bytes=await fs.readFile(path.join(root,'scripts/calculator-models',version,f));
   return r.fulfill({status:200,body:bytes,contentType:mime[path.extname(f)]});
  }
  return r.continue();
 });
 const page=await context.newPage();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin+'/tattoo-price-calculator/');
 const decline=page.getByRole('button',{name:'Decline',exact:true});if(await decline.isVisible())await decline.click();
 const model=page.locator('.calc-webgl[data-ready="true"]');
 await model.waitFor({timeout:30000});
 if(lod===0)await page.locator('.calc-webgl[data-detail="high"]').waitFor({timeout:30000});
 const pick=page.locator('#calc-placement-list');
 await page.getByText('Choose another body area',{exact:true}).click();
 const choices=await pick.locator('option').evaluateAll(os=>os.map(o=>o.value).filter(Boolean));
 const select=async(choice)=>{await pick.evaluate(el=>{el.closest('details').open=true});await pick.selectOption(choice);};
 const read=async(key)=>{const n=Number(await model.getAttribute('data-selected-vertices')),total=Number(await model.getAttribute('data-vertex-count'));const groups=Object.keys(JSON.parse(await model.getAttribute('data-highlighted-regions'))).sort();const price=await page.locator('.calc-result').innerText();assert(n>0,key+' empty');result.push({version,lod,key,n,total,groups,price});};
 for(const choice of choices){
  await select(choice);
  const left=page.locator('[data-key="Side|left"]'),right=page.locator('[data-key="Side|right"]');
  if(await left.count()){await left.click();await read(choice+'|left');await right.click();await read(choice+'|right');}
  else await read(choice+'|centre');
 }
 for(const choice of ['arm|half_sleeve','leg|half_leg_sleeve']){
  await select(choice);
  for(const side of ['left','right']){
   await page.locator('[data-key="Side|'+side+'"]').click();
   for(const half of ['upper','lower','inner','outer']){
    await page.locator('[data-key="Half-sleeve coverage|'+half+'"]').click();
    await read(choice+'|'+side+'|'+half);
   }
  }
 }
 for(const choice of ['arm|forearm','arm|upper_arm','leg|thigh']){
  await select(choice);await page.locator('[data-key="Side|left"]').click();
  for(const surface of ['front','back','inner','outer']){
   await page.locator('[data-key="Surface|'+surface+'"]').click();await read(choice+'|panel|'+surface);
  }
  await page.locator('[data-key="Size|small"]').click();await read(choice+'|small');
 }
 console.log(JSON.stringify({version,lod,scenarios:result.filter(r=>r.version===version&&r.lod===lod).length,errors}));
 assert.deepEqual(errors,[]);
 await context.close();
}
if(output)await fs.writeFile(output,JSON.stringify(result,null,2));
const map=new Map(result.filter(r=>r.version==='v2').map(r=>[r.lod+'|'+r.key,r]));
const deltas=[];
for(const r of result.filter(r=>r.version==='v4')){
 const a=map.get(r.lod+'|'+r.key);assert(a,r.key);
 assert.equal(r.price,a.price,r.key+' price changed');
 assert.deepEqual(r.groups,a.groups,r.key+' highlighted groups changed');
 deltas.push({lod:r.lod,key:r.key,old:a.n/a.total,new:r.n/r.total,ratio:(r.n/r.total)/(a.n/a.total),sameGroups:JSON.stringify(r.groups)===JSON.stringify(a.groups)});
}
console.log('PRICE MATCH',deltas.length+'/'+deltas.length,'GROUP MATCH',deltas.filter(d=>d.sameGroups).length+'/'+deltas.length);
console.log('Largest relative vertex-fraction changes',JSON.stringify(deltas.sort((a,b)=>Math.abs(b.ratio-1)-Math.abs(a.ratio-1)).slice(0,20)));
if(output)await fs.writeFile(output+'.diff.json',JSON.stringify(deltas,null,2));
}finally{await browser.close();server.close();}
