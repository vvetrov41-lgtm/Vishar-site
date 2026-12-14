// Model assets are reviewed, local build inputs, not fetched from a mutable deployment.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
const here=path.dirname(fileURLToPath(import.meta.url));
const pins={
 v2:{"male_lod0.glb":"d472fc08f71a0f24fc87dd484e710bc9d2ac580232badfc1c4c23d535efd7a91","male_lod1.glb":"87c8d9f88486c20ccdc09c726b940d7fd331edf38e1510e90ca9ad9206f1ce37","male.regions.json":"68456a48ca600d3fbd8ac426ba98484f7b2a96aad56465a56b8e1a70b6399aa0"},
 v4:{"male_lod0.glb":"02b9f4a27ea37bb6415bbceb4e9b351b9c4fde8c10cc44e1750a04c918c5a113","male_lod1.glb":"5200000f0a668bb61edd536024e6417b352b06433d6c95cb874292df2dd2d8bf","male.regions.json":"6bbb509eea28e4d949a1268b67b238a4ede3f5209e10a9505b36b0949a98dac2"}
};
const sha256=data=>createHash("sha256").update(data).digest("hex");
export async function verifyCalculatorModels(root=path.join(here,"calculator-models")){
 const result={};
 for(const [version,files] of Object.entries(pins)){
  result[version]={};
  for(const [name,expected] of Object.entries(files)){
   const bytes=await fs.readFile(path.join(root,version,name));
   const actual=sha256(bytes);
   if(actual!==expected)throw Error(version+"/"+name+": expected SHA-256 "+expected+", got "+actual);
   result[version][name]=bytes;
   console.log("Verified local model "+version+"/"+name+" SHA-256 "+actual);
  }
 }
 return result;
}
export async function prepareCalculator3D(outDir){
 const assets=await verifyCalculatorModels();
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"calculator3d-")),target=path.join(outDir,"assets","js","calculator3d");
 try{
  const staging=path.join(tmp,"bundle");
  await fs.mkdir(staging);
  execFileSync("npm",["install","--prefix",tmp,"--no-save","--no-package-lock","--no-audit","--no-fund","three@0.186.0","esbuild@0.27.7"],{stdio:"inherit",timeout:120000});
  const esbuild=await import(pathToFileURL(path.join(tmp,"node_modules/esbuild/lib/main.js")).href);
  await esbuild.build({entryPoints:[path.join(here,"calculator-body3d-entry.mjs")],bundle:true,minify:true,format:"iife",platform:"browser",target:"es2020",nodePaths:[path.join(tmp,"node_modules")],plugins:[{name:"pinned-three",setup(build){
   const root=path.join(tmp,"node_modules","three");
   build.onResolve({filter:/^three$/},()=>({path:path.join(root,"build","three.module.js")}));
   build.onResolve({filter:/^three\/addons\//},args=>({path:path.join(root,"examples","jsm",args.path.slice("three/addons/".length))}));
  }}],outfile:path.join(staging,"viewer.js"),legalComments:"linked"});
  await fs.copyFile(path.join(tmp,"node_modules/three/LICENSE"),path.join(staging,"LICENSE"));
  const bundled=await fs.readFile(path.join(staging,"viewer.js"));
  const revision="v4-"+sha256(JSON.stringify({assets:pins.v4,viewer:sha256(bundled)}));
  // Legacy root stays on v2 for already-cached entry scripts. All new entry
  // scripts resolve one same-origin revision pointer and use a single directory.
  const output=path.join(tmp,"output");
  const write=async(dir,models)=>{
   await fs.mkdir(dir,{recursive:true});
   for(const name of await fs.readdir(staging))await fs.copyFile(path.join(staging,name),path.join(dir,name));
   for(const [name,data] of Object.entries(models))await fs.writeFile(path.join(dir,name),data);
  };
  await write(output,assets.v2);
  await write(path.join(output,revision),assets.v4);
  await fs.writeFile(path.join(output,"revision.json"),JSON.stringify({revision})+"\n");
  await fs.rm(target,{recursive:true,force:true});
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.cp(output,target,{recursive:true});
  console.log("Prepared calculator bundle "+revision+"; legacy v2 retained");
 }finally{await fs.rm(tmp,{recursive:true,force:true});}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv[2]==="--verify-only")await verifyCalculatorModels();
 else await prepareCalculator3D(path.resolve(process.argv[2]||"."));
}
