// Build-time model assets for both preview and production. Keep the calculator renderer independent.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
const here=path.dirname(fileURLToPath(import.meta.url));
const models={"male_lod1.glb":"dfe758f7e728d0a7d633db3937f3d97b675185dd","male_lod0.glb":"db8e8ae2b00d138365ccb7f64c75bfa81cbd9851","male.regions.json":"5c91b8f4158214fbc912c4e86a0aea9cdb74946f"};
export async function prepareCalculator3D(outDir){
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"calculator3d-")),target=path.join(outDir,"assets","js","calculator3d");
 try{
 await fs.mkdir(target,{recursive:true});
 for(const [name,sha] of Object.entries(models)){
 // Prefer the immutable deployment of the owner-approved revision. The live
 // origin is a fallback only if its content still matches the same hash.
 const sources=["https://93a76bdc.tattoo-body-map.pages.dev/models/","https://tattoobodymap.com/models/"];
 let data,lastError;
 for(const source of sources){
  try{
   const res=await fetch(source+name+"?v=4",{signal:AbortSignal.timeout(25000)});
   if(!res.ok)throw Error("HTTP "+res.status);
   const bytes=Buffer.from(await res.arrayBuffer()),hash=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
   if(hash!==sha)throw Error("expected "+sha+", got "+hash);
   data=bytes;break;
  }catch(error){lastError=error;}
 }
 if(!data)throw Error(name+": no source matches reviewed TattooBodyMap revision 5825a66: "+lastError);
 await fs.writeFile(path.join(target,name),data);
 }
 execFileSync("npm",["install","--prefix",tmp,"--no-save","--no-package-lock","--no-audit","--no-fund","three@0.186.0","esbuild@0.27.7"],{stdio:"inherit",timeout:120000});
 const esbuild=await import(pathToFileURL(path.join(tmp,"node_modules/esbuild/lib/main.js")).href);
 await esbuild.build({entryPoints:[path.join(here,"calculator-body3d-entry.mjs")],bundle:true,minify:true,format:"iife",platform:"browser",target:"es2020",nodePaths:[path.join(tmp,"node_modules")],outfile:path.join(target,"viewer.js"),legalComments:"linked"});
 await fs.copyFile(path.join(tmp,"node_modules/three/LICENSE"),path.join(target,"LICENSE"));
 console.log("Prepared TattooBodyMap preview GLB assets and 3D viewer");
 }catch(error){await fs.rm(target,{recursive:true,force:true});throw error;}finally{await fs.rm(tmp,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await prepareCalculator3D(path.resolve(process.argv[2]||"."));
