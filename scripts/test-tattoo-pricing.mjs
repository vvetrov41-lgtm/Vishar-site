import assert from "node:assert/strict";
import fs from "node:fs";
import api from "../assets/js/tattoo-pricing.js";
import { renderPricingCopy } from "./lib/pricing-copy.mjs";
const make=(part="forearm",styles=["black_grey"],extra={})=>({areas:[{region:"arm",placements:[part],work:["new"],side:"left",scale:"area",coverage:"panel",other:"",...extra}],styles});
for(const [p,price] of [
 [make(),"£980–£1,960"],[make("upper_arm"),"£1,960–£2,940"],[make("forearm",["black_grey"],{scale:"small"}),"£420–£560"],[make("full_sleeve"),"£5,880–£7,840+"],[make("full_sleeve",["colour"]),"£7,840–£9,800+"],[make("full_sleeve",["black_grey","colour"]),"£5,880–£9,800+"],[make("full_leg_sleeve",["colour"],{region:"leg"}),"£9,800–£11,760+"],[make("full_back",["black_grey"],{region:"back"}),"£5,880–£11,760+"],[make("half_sleeve"),"Individual estimate"],[make("half_sleeve",["black_grey"],{half:"upper"}),"£2,940–£4,900+"],[make("half_sleeve",["black_grey"],{half:"lower"}),"£2,940–£3,920"],[make("half_sleeve",["colour"],{half:"lower"}),"£3,920–£4,900"],[make("three_quarter_sleeve"),"£3,920–£6,860+"],[make("forearm",["black_grey"],{coverage:"wrap"}),"£2,940–£3,920"],[make("forearm",["black_grey"],{work:["extension","rework"]}),"Individual estimate"],[make("full_sleeve",["colour"],{side:"both"}),"Individual estimate"]
]){assert.equal(api.estimate(p).price,price);const b=api.booking(p);assert.deepEqual(api.fromHash("#"+new URLSearchParams({estimate:"2",project:JSON.stringify(p)})),b);assert.doesNotMatch(b.notes,/£|Initial guide/);}
assert.equal(api.fromHash("#estimate=2&project=bad"),null);assert.equal(api.estimate(make("forearm",["black_grey"],{side:""})),null);assert.equal(api.estimate(make("forearm",["black_grey"],{work:["new","cover_up"]})),null);assert.equal(api.estimate(make("forearm",["not_sure","colour"])),null);
assert.equal(api.estimate(make("half_sleeve",["black_grey"],{half:"upper"})).provisional,true);
assert.equal(api.estimate(make("full_sleeve")).provisional,false);
assert.equal(api.estimate(make("full_chest",["black_grey"],{region:"chest_ribs"})).price,"£2,940–£4,900+");
assert.equal(api.estimate(make("full_chest",["colour"],{region:"chest_ribs"})).price,"£3,920–£5,880+");
assert.match(api.booking(make("thigh",["black_grey"],{region:"leg",surface:"outer"})).notes,/Outer surface/);
assert.deepEqual(api.budgetPlan(2000),{hours:14.25,fullDays:2,remainderHours:.25,unused:5});assert.equal(api.budgetPlan(-1),null);
assert.equal(api.estimate(make("half_sleeve",["black_grey"],{half:"lower"})).provisional,false);
assert.equal(api.estimate(make("full_sleeve",["black_grey"],{placements:["full_sleeve","forearm"]})).numeric,false);
const armLeg={areas:[...make("half_sleeve",["black_grey"],{half:"lower"}).areas,...make("full_leg_sleeve",["black_grey"],{region:"leg"}).areas],styles:["black_grey"]};
assert.equal(api.estimate(armLeg).price,"£10,780–£13,720+");
assert.equal(api.estimate(armLeg).provisional,true);
assert.equal(api.breakdown(armLeg).length,2);
assert.equal(api.breakdown(armLeg)[0].result.price,"£2,940–£3,920");
const torsoArm={areas:[...make("forearm").areas,...make("full_back",["black_grey"],{region:"back"}).areas],styles:["black_grey"]};
assert.equal(api.estimate(torsoArm).numeric,false);
assert.equal(api.breakdown(torsoArm)[0].result.price,"£980–£1,960");
const draftMix={...armLeg,areas:[make("three_quarter_sleeve").areas[0],armLeg.areas[1]]};
assert.equal(api.estimate(draftMix).numeric,false);
const oldInk={...armLeg,areas:[{...armLeg.areas[0],work:["cover_up"]},armLeg.areas[1]]};
assert.equal(api.estimate(oldInk).numeric,false);
assert.equal(api.breakdown(oldInk)[0].result.numeric,true);
assert.equal(api.breakdown(oldInk)[0].result.price,"£3,920–£4,900");
for(const region of api.REGIONS)for(const [part] of region.placements){if(part==="other")continue;for(const half of api.half(part)?["upper","lower","inner","outer"]:[undefined]){
 const fresh=make(part,["colour"],{region:region.key,half});
 for(const styles of [["black_grey"],["colour"],["black_grey","colour"],["not_sure"]]){const cover=make(part,styles,{region:region.key,half,work:["cover_up"]});const e=api.estimate(cover),b=api.estimate(fresh);assert.equal(e.price,b.price);assert.deepEqual(e.hours,b.hours);assert.deepEqual(e.sessions,b.sessions);assert.equal(e.coverUp,true);assert.equal(e.provisional,true);assert.match(e.reason,/touch-up may be needed after full healing/);assert.deepEqual(api.booking(cover).styles,styles);assert.deepEqual(api.booking(cover).areas[0].work,["cover_up"]);}
 }}
assert.match(api.booking(make("forearm",["black_grey"],{surface:"front"})).notes,/Front surface/);
assert.match(api.booking(make("upper_arm",["black_grey"],{surface:"back"})).notes,/Back surface/);
for(const [region,part] of [["arm","half_sleeve"],["leg","half_leg_sleeve"]])for(const half of ["inner","outer"]){const p=make(part,["black_grey"],{region,half});assert.equal(api.estimate(p).numeric,true);assert.equal(api.estimate(p).provisional,true);assert.match(api.booking(p).notes,new RegExp("Full-length "+half+" side"));assert.deepEqual(api.fromHash("#"+new URLSearchParams({estimate:"2",project:JSON.stringify(p)})).project,p);}
assert.equal(api.estimate(make("half_sleeve",["black_grey"],{half:"invalid"})),null);
for(const region of api.REGIONS)for(const [part] of region.placements){if(part==="other")continue;for(const style of ["black_grey","colour"]){const p=make(part,[style],{region:region.key,half:api.half(part)?"lower":undefined});const result=api.estimate(p);assert.ok(result?.numeric,region.key+"|"+part+"|"+style);assert.ok(result.hours[0]>0&&result.hours[1]>=result.hours[0]);}}
for(const [region,part] of [["chest_ribs","ribs"],["chest_ribs","collarbone"],["back","shoulder_blade"],["stomach_sides","side"],["stomach_sides","hip"],["neck_head","side_neck"],["neck_head","behind_ear"]]){const p=make(part,["black_grey"],{region,side:"left"});assert.ok(api.sided(p.areas[0]));assert.ok(api.estimate(p).numeric);assert.equal(api.estimate(make(part,["black_grey"],{region,side:"both"})).numeric,false);}
const manual=(placements,styles=["black_grey"],extra={})=>make("forearm",styles,{placements,coverage:"unsure",surface:"unsure",...extra});
const armZones=["shoulder","upper_arm","inner_bicep","elbow","forearm","wrist"];
let manualCases=0;
for(const styles of [["black_grey"],["colour"],["black_grey","colour"],["not_sure"]])for(const side of ["left","right"]){
 for(let bits=1;bits<64;bits++){
  const zones=armZones.filter((_,i)=>bits&(1<<i));if(zones.length<2)continue;
  const p=manual(zones,styles,{side}),r=api.estimate(p),reverse=api.estimate(manual(zones.slice().reverse(),styles,{side}));
  assert.ok(r.numeric&&r.hours[0]>0&&r.hours[1]>=r.hours[0]);
  assert.deepEqual(r,reverse,"selection order must not change estimate");
  assert.ok(r.hours.every((h,i)=>h<=api.estimate(make("full_sleeve",styles)).hours[i]));
  for(const zone of armZones.filter(k=>!zones.includes(k))){
   const larger=api.estimate(manual([...zones,zone],styles,{side}));
   assert.ok(larger.hours.every((h,i)=>h>=r.hours[i]),JSON.stringify({styles,zones,zone,smaller:r.hours,larger:larger.hours}));
  }
  for(const zone of zones){
   const single=api.estimate(make(zone,styles,{side}));
   assert.ok(r.hours.every((h,i)=>h>=single.hours[i]),"single panel floor: "+zone);
  }
  const cover=api.estimate(manual(zones,styles,{side,work:["cover_up"]}));
  assert.equal(cover.coverUp,true);assert.equal(cover.provisional,true);
  assert.match(cover.reason,/touch-up may be needed after full healing/);assert.match(cover.reason,/Photos of the existing tattoo/);
  assert.deepEqual(cover.hours,api.estimate(manual(zones,["colour"],{side})).hours);
  assert.deepEqual(api.fromHash("#"+new URLSearchParams({estimate:"2",project:JSON.stringify(p)})).project,p);
  manualCases++;
 }
 const full=api.estimate(manual(armZones,styles,{side}));
 assert.equal(full.price,api.estimate(make("full_sleeve",styles,{side})).price);
 assert.equal(api.estimate(manual(armZones.slice(0,4),styles,{side})).price,api.estimate(make("half_sleeve",styles,{side,half:"upper"})).price);
 assert.equal(api.estimate(manual(armZones.slice(3),styles,{side})).price,api.estimate(make("half_sleeve",styles,{side,half:"lower"})).price);
}
assert.deepEqual(api.estimate(manual(["upper_arm","forearm"])).hours,api.estimate(manual(["shoulder","upper_arm","elbow","forearm","wrist"])).hours,"overlapping guides counted once");
assert.equal(api.estimate(manual(armZones,["black_grey"],{work:["cover_up"]})).price,api.estimate(make("full_sleeve",["colour"])).price);
assert.equal(api.estimate(manual(armZones,["black_grey"],{side:"both"})).numeric,false);
assert.equal(api.estimate(manual(armZones,["black_grey"],{side:"unsure"})).numeric,false);
assert.equal(api.estimate(manual(armZones,["black_grey"],{work:["rework"]})).numeric,false);
assert.equal(api.estimate(manual(["full_sleeve","forearm"])).numeric,false);
assert.equal(api.estimate(make("forearm",["black_grey"],{region:"leg",placements:["calf","shin"]})).numeric,true);
console.log(manualCases+" manual arm selection cases passed (order, style, side, booking round-trip).");
let bodyCases=0;
for(const r of api.REGIONS.filter(r=>r.key!=="arm"&&r.key!=="other")){
 const keys=r.placements.filter(x=>x[0]!=="other"&&!x[3]).map(x=>x[0]);
 for(const styles of [["black_grey"],["colour"],["black_grey","colour"],["not_sure"]])for(const side of ["left","right"]){
  const project=placements=>manual(placements,styles,{region:r.key,side});
  for(let m=1;m<(1<<keys.length);m++){
   const zones=keys.filter((_,i)=>m&(1<<i));if(zones.length<2)continue;
   const p=project(zones),e=api.estimate(p);
   assert.ok(e?.numeric&&e.hours[0]>0&&e.hours[1]>=e.hours[0],JSON.stringify({r:r.key,zones,styles,e}));
   assert.deepEqual(e,api.estimate(project(zones.slice().reverse())));
   assert.doesNotMatch(e.reason,/undefined/);
   for(const k of keys.filter(k=>!zones.includes(k))){
    const next=api.estimate(project([...zones,k]));
    assert.ok(next.hours.every((h,i)=>h>=e.hours[i]),JSON.stringify({r:r.key,zones,k,styles,e:e.hours,next:next.hours}));
   }
   for(const k of zones){
    const single=api.estimate(make(k,styles,{region:r.key,side}));
    assert.ok(e.hours.every((h,i)=>h>=single.hours[i]),JSON.stringify({r:r.key,zones,k,styles,e:e.hours,single:single.hours}));
   }
   const cover=api.estimate({...p,areas:[{...p.areas[0],work:["cover_up"]}]});
   assert.equal(cover.coverUp,true);assert.equal(cover.provisional,true);assert.match(cover.reason,/touch-up may be needed/);
   assert.deepEqual(cover.hours,api.estimate({...p,styles:["colour"]}).hours);
   assert.deepEqual(api.fromHash("#"+new URLSearchParams({estimate:"2",project:JSON.stringify(p)})).project,p);
   bodyCases++;
  }
  if(r.key==="leg"||r.key==="back"){
   const preset=r.key==="leg"?"full_leg_sleeve":"full_back";
   assert.deepEqual(api.estimate(project(keys)).hours,api.estimate(make(preset,styles,{region:r.key,side})).hours);
  }
  if(r.key==="leg")for(const [zones,half] of [[keys.slice(0,2),"upper"],[keys.slice(1),"lower"]]){
   assert.deepEqual(api.estimate(project(zones)).hours,api.estimate(make("half_leg_sleeve",styles,{region:r.key,side,half})).hours);
  }
 }
}
console.log(bodyCases+" other manual body cases passed.");
// Catalogue order must not change anatomical mask positions or pricing.
const samples=api.REGIONS.flatMap(r=>{
 const keys=r.placements.filter(x=>x[0]!=="other"&&!x[3]).map(x=>x[0]);
 return Array.from({length:1<<keys.length},(_,m)=>keys.filter((_,i)=>m&(1<<i))).filter(z=>z.length>1).map(z=>manual(z,["colour"],{region:r.key}));
});
const before=samples.map(api.estimate);
for(const r of api.REGIONS)r.placements.reverse();
try{assert.deepEqual(samples.map(api.estimate),before);}
finally{for(const r of api.REGIONS)r.placements.reverse();}
for(const p of [manual(["upper_back","spine"],["black_grey"],{region:"back"}),manual(["front_neck","head"],["black_grey"],{region:"neck_head"})]){
 const expected=api.estimate(p);
 for(const side of ["","unsure","both",undefined])assert.deepEqual(api.estimate({...p,areas:[{...p.areas[0],side}]}),expected);
}
const chest=manual(["sternum","one_side_chest","collarbone","ribs"],["black_grey"],{region:"chest_ribs"});
assert.notEqual(api.estimate(chest).price,api.estimate(make("full_chest",["black_grey"],{region:"chest_ribs"})).price);
for(const placements of [["forearm","forearm"],["forearm","missing"]])assert.equal(api.estimate(manual(placements)),null);
for(const placements of [["forearm","other"],["forearm","full_sleeve"]])assert.equal(api.estimate(manual(placements,["black_grey"],{other:"Custom"})).numeric,false);
assert.equal(api.estimate(manual(["forearm","wrist"],["black_grey"],{scale:"small"})).numeric,false);
assert.equal(api.estimate(manual(["forearm","wrist"],[])),null);
console.log("Catalogue order, centre-side semantics, invalid selections and chest/ribs separation passed.");


let combinations=31;
// Mutate all bands together to catch stale visible FAQ answers and JSON-LD.
const change = {
  hourly: 170,
  day: 9,
  forearm: [11, 12],
  upper: [13, 14],
  small: [15, 16],
  black_grey: [17, 18],
  colour: [19, 20],
  torso: [21, 22],
  legExtra: 5,
  lowerHalf: {black_grey:[23,24],colour:[25,26]},
};
for (const [file, id] of [
  ["faq", "faq"],
  ["colour-realism-tattoo-london", "colour-realism"],
  ["black-and-grey-realism-london", "black-grey"],
]) {
  const copy = renderPricingCopy(
    fs.readFileSync(file + "/index.html", "utf8"),
    id,
    change,
  );
  assert.doesNotMatch(
    copy,
    /£140|(?:1–2|2–3) full-day|(?:6–8|8–10|6–12)\+|3–4 hour projects|up to 7 hours|around \+2 sessions/,
  );
  if(id==="faq"){assert.match(copy,/23–24 sessions in black and grey or 25–26 sessions in colour/);assert.equal((copy.match(/23–24 sessions in black and grey or 25–26 sessions in colour/g)||[]).length,2);}
  assert.ok(
    copy.includes("£170") && copy.includes("11–12") && copy.includes("15–16"),
  );
}
console.log(
  combinations +
    " valid project combinations, booking transfers, FAQ rate changes and boundary cases passed.",
);
