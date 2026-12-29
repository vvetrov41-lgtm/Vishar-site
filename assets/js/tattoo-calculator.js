(() => {
const api=window.TattooPricing,geo=window.TattooBodyGeometry,$=id=>document.getElementById(id);
const body=$("calc-body"),next=$("calc-next"),p={areas:[],styles:["black_grey"]};
const embedded=!!body.closest("dialog");
let view="front",mode="project",hours=7,budget=2000,started=false,combine=false,activeRegion="";
const assetRoot=new URL("calculator3d/",document.currentScript.src);
const HAS_3D=true; // Static checks may run without downloaded model assets.
let flip=false,modelMode=HAS_3D?"3d":"2d",modelHost=null,modelViewer=null,modelLoad=null,modelFailed=false;
const node=(tag,cls,txt)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(txt!==undefined)e.textContent=txt;return e;};
const money=n=>"£"+n.toLocaleString("en-GB",{maximumFractionDigits:0});
function event(name){try{if(location.hostname==="vishartattoo.com"&&localStorage.getItem("vishar-cookie-consent")==="granted")window.gtag?.("event",name,{calculator_version:3});}catch{}}
function start(){if(!started){started=true;event("tattoo_estimate_start");}}
const areaFor=k=>p.areas.find(a=>a.region===k);
const activeArea=()=>areaFor(activeRegion)||p.areas[0];
const lengthSteps=[["forearm","Forearm panel"],["half_sleeve","Half sleeve"],["three_quarter_sleeve","¾ sleeve"],["full_sleeve","Full sleeve"]];
function choose(region,part,side,surface="unsure",other=""){
 const prev=areaFor(region),same=!!prev;
 const a={region,placements:region==="other"?[]:[part],work:same?prev.work.slice():["new"],side:side||(same&&prev.side)||"left",scale:"area",coverage:"panel",half:api.half(part)?(same&&prev.half&&prev.half!=="unsure"?prev.half:same&&prev.placements.includes("forearm")?"lower":"upper"):"",surface:surface==="unsure"&&["forearm","upper_arm"].includes(part)?(part==="upper_arm"?"outer":"front"):surface,other:other||(region==="other"||part==="other"?"Other placement":"")};
 if(part==="thigh"&&a.surface==="unsure")a.surface="front";
 if(api.half(part)){a.coverage=api.longitudinal(a.half)?"panel":"wrap";a.surface=api.longitudinal(a.half)?a.half:"unsure";}
 if(combine){p.areas=p.areas.filter(x=>x.region!==region);p.areas.push(a);}else p.areas=[a];activeRegion=region;mode="project";start();return a;
}
function pickZone(area,side,facet){
 if(facet==="palm"||facet==="sole"){modelMessage="Palm and sole tattoos are not available.";render();return;}
 const key=map[area];if(!key)return;
 const [region,part]=key,surface=["forearm","upper_arm","thigh"].includes(part)&&["front","back","inner","outer"].includes(facet)?facet:area==="inner_forearm"||area==="inner_thigh"?"inner":area==="hamstring"?"back":area==="outer_thigh"?"front":area==="outer_forearm"?(view==="front"?"front":"back"):"unsure",other=area==="armpit"?"Armpit":area==="glutes"?"Glutes":"";
 pickPlacement(region,part,side,surface,other,["arm","leg"].includes(region)?facet:"");
}
function pickPlacement(region,part,side,surface="unsure",other="",facet=""){
 const existing=areaFor(region),fk=region+"|"+part,was=facets[fk]?.f,remember=()=>{if(facet)facets[fk]={f:facet,s:side};else delete facets[fk];},refuse=m=>{modelMessage=m;render();};
 if(!combine||!existing||api.large(api.regionByKey(region),part)){remember();choose(region,part,side,surface,other);render();return;}
 activeRegion=region;
 const isPaired=api.paired(region)||api.sidedPlacement(part);
 if(isPaired&&side&&!api.sided(existing))existing.side=side;
 // One side per region in the enquiry schema.
 if(isPaired&&side&&existing.side!==side){
  if(existing.side!=="both"&&existing.placements.length===1&&existing.placements[0]===part){remember();existing.side="both";render();return;}
  refuse("Choose the same side or start a separate calculation for the opposite side.");return;
 }
 if(region==="other"||part==="other"||existing.placements.includes("other")){
  refuse("This placement needs a separate calculation.");return;
 }
 const old=existing.placements;
 if(old.some(k=>api.large(api.regionByKey(region),k))){refuse("The existing preset covers its component zones. Change its coverage instead.");return;}
 if(old.includes(part)){
  if(old.length===1&&part==="forearm"&&existing.surface!==surface&&surface!=="unsure"&&existing.coverage!=="wrap"){remember();existing.coverage="wrap";existing.surface="unsure";render();return;}
  if(facet&&was!==facet){remember();if(old.length<2&&surface!=="unsure")existing.surface=surface;render();return;}
  remember();existing.placements=old.filter(k=>k!==part);
 }else{remember();existing.placements=[...old,part];}
 if(!existing.placements.length){p.areas=p.areas.filter(x=>x!==existing);activeRegion=p.areas.at(-1)?.region||"";}
 else if(existing.placements.length>1){existing.scale="area";existing.coverage="unsure";existing.surface="unsure";const order=api.regionByKey(region).placements.map(x=>x[0]);existing.placements.sort((a,b)=>order.indexOf(a)-order.indexOf(b));existing.half="";}
 else if(existing.coverage==="unsure"){existing.coverage="panel";existing.surface="unsure";}
 render();
}
let modelMessage="",stash=null,facets={};
function group(parent,label,entries,selected,change,cls=""){
 const wrap=node("fieldset","calc-keys "+cls),row=node("div","calc-key-row");wrap.append(node("legend","calc-label",label),row);
 for(const [k,v] of entries){const b=node("button","calc-key",v);b.type="button";b.dataset.key=label+"|"+k;b.setAttribute("aria-pressed",String(selected===k));b.onclick=()=>{start();change(k);render(b.dataset.key);};row.append(b);}parent.append(wrap);
}
const presets=[["forearm","Forearm","arm","forearm"],["upper","Upper arm","arm","upper_arm"],["half","Half sleeve","arm","half_sleeve"],["three","¾ sleeve","arm","three_quarter_sleeve"],["sleeve","Full sleeve","arm","full_sleeve"],["half-leg","Half leg sleeve","leg","half_leg_sleeve"],["leg","Full leg","leg","full_leg_sleeve"],["back","Full back","back","full_back"],["chest","Full chest","chest_ribs","full_chest"]];
const styleKey=()=>p.styles.length===2?"mixed":p.styles[0];
function setStyle(k){p.styles=k==="mixed"?["black_grey","colour"]:[k];}
const map={head:["neck_head","head"],throat:["neck_head","front_neck"],nape:["neck_head","back_neck"],collarbone:["chest_ribs","collarbone"],ribs:["chest_ribs","ribs"],chest:["chest_ribs","one_side_chest"],sternum:["chest_ribs","sternum"],areola:["chest_ribs","one_side_chest"],stomach:["stomach_sides","stomach"],pelvis:["stomach_sides","hip"],hip:["stomach_sides","hip"],armpit:["arm","other"],shoulder:["arm","shoulder"],outer_upper_arm:["arm","upper_arm"],inner_bicep:["arm","inner_bicep"],triceps:["arm","upper_arm"],inner_forearm:["arm","forearm"],outer_forearm:["arm","forearm"],elbow:["arm","elbow"],wrist:["arm","wrist"],hand:["hand","back_of_hand"],fingers:["hand","fingers"],outer_thigh:["leg","thigh"],inner_thigh:["leg","thigh"],hamstring:["leg","thigh"],knee:["leg","knee"],shin:["leg","shin"],inner_lower_leg:["leg","shin"],calf:["leg","calf"],ankle:["leg","ankle"],foot:["foot","top_of_foot"],shoulder_blade:["back","shoulder_blade"],spine:["back","spine"],lower_back:["back","lower_back"],glutes:["other","other"]};
function selectedArea(area,side,a){
 const key=map[area];if(!a)return false;
 if(api.sided(a)&&side&&a.side!==side&&a.side!=="both")return false;
 if(api.manual?.(a))return a.placements.includes(key[1]);
 const part=a.placements[0];
 if(part==="full_sleeve")return key[0]==="arm"&&key[1]!=="other";
 if(part==="full_leg_sleeve")return key[0]==="leg";
 if(part==="half_sleeve"&&api.longitudinal(a.half))return key[0]==="arm"&&key[1]!=="other";
 if(part==="half_sleeve")return key[0]==="arm"&&(a.half==="upper"?["shoulder","upper_arm","inner_bicep","elbow"]:["elbow","forearm","wrist"]).includes(key[1]);
 if(part==="three_quarter_sleeve")return key[0]==="arm"&&["shoulder","upper_arm","inner_bicep","elbow","forearm"].includes(key[1]);
 if(part==="half_leg_sleeve"&&api.longitudinal(a.half))return key[0]==="leg";
 if(part==="half_leg_sleeve")return key[0]==="leg"&&(a.half==="upper"?["thigh","knee"]:["knee","shin","calf","ankle"]).includes(key[1]);
 if(part==="full_back")return key[0]==="back";
 if(part==="upper_back")return ["shoulder_blade","spine"].includes(area);
 if(part==="lower_back")return ["lower_back","spine"].includes(area);
 if(part==="side_neck")return ["throat","nape"].includes(area);
 if(part==="behind_ear")return area==="head";
 if(part==="side_of_hand")return area==="hand";
 if(part==="toes"||part==="side_of_foot")return area==="foot";
 if(part==="side")return area==="ribs"||area==="stomach";
 if(part==="hip")return area==="hip"||area==="pelvis";
 if(part==="inner_bicep"&&a.scale==="area")return ["outer_upper_arm","inner_bicep","triceps"].includes(area);
 if(["calf","shin"].includes(part)&&a.scale==="area"&&a.coverage==="wrap")return ["calf","shin","inner_lower_leg"].includes(area);
 if(part==="full_chest")return ["chest","sternum","areola","collarbone"].includes(area);
 if(a.placements.length===1&&a.scale==="area"&&part==="upper_arm")return key[0]==="arm"&&["shoulder","upper_arm","inner_bicep","elbow"].includes(key[1]);
 if(a.placements.length===1&&a.scale==="area"&&part==="forearm"){
 if(a.coverage==="panel"&&["inner","outer"].includes(a.surface)&&key[1]==="forearm")return area===(a.surface==="inner"?"inner_forearm":"outer_forearm");
 return key[0]==="arm"&&["elbow","forearm","wrist"].includes(key[1]);
 }
 return a.placements.includes(key[1])||(key[0]==="other"&&a.other==="Glutes");
}
function coverageAt(area,side,model=false,a=areaFor(map[area]?.[0])||(area==="ribs"&&areaFor("stomach_sides")),facet){
 const key=map[area];if(!a)return null;
 if(api.manual?.(a)&&!api.limb(a.region)){const union=a.placements.map(part=>coverageAt(area,side,model,{...a,placements:[part]})).filter(Boolean);return union.length?{...union[0],union}:null;}
 const panel=model&&a.placements.length===1&&["panel","wrap"].includes(a.coverage)&&a.scale==="area"&&(!side||a.side===side||a.side==="both")&&((a.placements[0]==="forearm"&&["elbow","forearm","wrist"].includes(key[1]))||(a.placements[0]==="upper_arm"&&["shoulder","upper_arm","inner_bicep","elbow"].includes(key[1])));
 if(!panel&&!selectedArea(area,side,a))return null;
 const want=["arm","leg"].includes(a.region)&&facets[a.region+"|"+key[1]]?.f;if(want&&facet&&want!==facet&&(api.manual?.(a)||["knee","ankle","elbow","wrist","shoulder"].includes(key[1])))return null;
 if(api.manual?.(a))return {region:a.region,part:"manual_limb",side:a.side,scale:"area",coverage:"wrap",surface:"unsure",single:false};
 if(model&&a.placements[0]==="hip"&&area==="pelvis")return null;
 if(model&&a.placements[0]==="inner_bicep"&&a.scale==="area")return {region:a.region,part:"inner_bicep",side:a.side,coverage:"panel",surface:"inner",scale:"area",single:true};
 if(!model&&a.placements.length===1&&a.coverage==="panel"&&["forearm","upper_arm","thigh"].includes(a.placements[0])&&["front","back"].includes(a.surface)&&a.surface!==view)return null;
 return {region:a.region,part:a.placements[0],half:a.half,side:a.side,coverage:a.coverage,surface:a.surface,scale:a.placements.length===1&&!api.large(api.regionByKey(a.region),a.placements[0])?a.scale:"area",single:a.placements.length===1};
}
function paint2D(path){
 const area=path.dataset.area,side=path.dataset.paired==="true"?path.dataset.side:null,c=coverageAt(area,side),info=c?.union?.find(x=>!api.sidedPlacement(x.part)&&!["upper_back","lower_back"].includes(x.part))||c;
 path.classList.toggle("on",!!info);
 path.classList.toggle("small",info?.scale==="small");
 const bothBack=c?.union?.some(x=>x.part==="upper_back")&&c.union.some(x=>x.part==="lower_back");
 const upperElbow=!bothBack&&info?.scale==="area"&&(area==="elbow"&&(info.part==="upper_arm"||info.part==="half_sleeve"&&info.half==="upper")||area==="knee"&&info.part==="half_leg_sleeve"&&info.half==="upper"||area==="spine"&&info.part==="upper_back");
 const lowerElbow=!bothBack&&info?.scale==="area"&&(area==="elbow"&&(info.part==="forearm"||info.part==="half_sleeve"&&info.half==="lower")||area==="knee"&&info.part==="half_leg_sleeve"&&info.half==="lower"||area==="spine"&&info.part==="lower_back");
 path.classList.toggle("partial",!!upperElbow||info?.part==="three_quarter_sleeve"&&["inner_forearm","outer_forearm"].includes(area));
 path.classList.toggle("lower-partial",!!lowerElbow);
 path.classList.toggle("longitudinal-outer",!!info&&api.half(info.part)&&info.half==="outer");
 path.classList.toggle("longitudinal-inner",!!info&&api.half(info.part)&&info.half==="inner");
 const lateral=info&&api.sidedPlacement(info.part)&&!side&&info.side!=="both";
 path.classList.toggle("lateral-left",!!lateral&&((info.side==="left")===(view==="back")));
 path.classList.toggle("lateral-right",!!lateral&&((info.side==="left")===(view==="front")));
}
function load3D(){
 if(modelLoad)return modelLoad;
 modelHost??=node("div","calc-model-host");
 modelHost.textContent="Loading 3D model…";
 let script;
 modelLoad=fetch(new URL("revision.json",assetRoot),{cache:"no-store"}).then(r=>{if(!r.ok)throw Error("3D bundle unavailable");return r.json();}).then(({revision})=>{
 if(typeof revision!=="string"||!/^v4-[a-f0-9]{64}$/.test(revision))throw Error("Invalid 3D bundle revision");
 const assetBase=new URL(revision+"/",assetRoot);
 script=document.createElement("script");script.src=new URL("viewer.js",assetBase).href;
 return new Promise((resolve,reject)=>{script.onload=resolve;script.onerror=()=>reject(Error("3D viewer unavailable"));document.head.append(script);}).then(()=>{if(!window.VisharCalculator3D.supportsUnion)throw Error("3D revision mismatch");return window.VisharCalculator3D(modelHost,{base:assetBase,isSelected:selectedArea,coverage:(area,side,facet)=>coverageAt(area,side,true,undefined,facet),onPick:pickZone,onSide(s){if(s===view)return;view=s;document.querySelectorAll(".calc-views button").forEach((b,i)=>b.setAttribute("aria-pressed",String(["front","back"][i]===s)));},onError(){modelViewer=null;modelLoad=null;modelFailed=true;modelMode="2d";render();}});});
 }).then(v=>{modelViewer=v;v.view(view);v.update();return v;}).catch(err=>{console.warn("Tattoo calculator 3D:",err);modelViewer=null;modelLoad=null;script?.remove();modelFailed=true;modelMode="2d";render();});
 return modelLoad;
}
function atlas(parent){
 const box=node("div","calc-atlas"),tabs=node("div","calc-views"),toolbar=node("div","calc-toolbar");
 const combineButton=node("button","calc-combine",combine?"Multiple areas: on":"Add another area");combineButton.type="button";combineButton.setAttribute("aria-pressed",String(combine));combineButton.onclick=()=>{if(combine&&(p.areas.length>1||activeArea()?.placements.length>1))stash={areas:JSON.parse(JSON.stringify(p.areas)),active:activeRegion,facets:JSON.parse(JSON.stringify(facets))};combine=!combine;if(!combine&&p.areas.length>1){const a=activeArea();p.areas=a?[a]:[];}if(!combine&&activeArea()?.placements.length>1){const a=activeArea();a.placements=a.placements.slice(0,1);a.coverage="panel";a.surface="unsure";}if(!combine&&stash){stash.after=JSON.stringify(p.areas);modelMessage="Multiple areas off: only "+description(activeArea())+" is kept. Turn it on again to restore the other zones.";}else if(combine&&stash){if(JSON.stringify(p.areas)===stash.after){p.areas=stash.areas;activeRegion=stash.active;facets=stash.facets;modelMessage="Restored your previous zones.";}stash=null;}render();};if(modelMessage){const msg=node("p","calc-map-hint",modelMessage);msg.setAttribute("role","status");box.append(msg);modelMessage="";}
 const switches=node("div","calc-model-switch");for(const m of ["3d","2d"]){const b=node("button","",m.toUpperCase());b.type="button";b.setAttribute("aria-pressed",String(m===modelMode));b.onclick=()=>{modelMode=m;if(m==="3d"){modelFailed=false;load3D();if(flip){flip=false;modelViewer?.view(view);}}render();if(m==="2d"&&p.areas.length){const lit=()=>document.querySelectorAll(".calc-figure .hit.on").length,n=lit(),was=view;view=was==="front"?"back":"front";render();if(lit()>n)flip=true;else{view=was;render();}}};switches.append(b);}if(HAS_3D)toolbar.append(switches);
 for(const v of ["front","back"]){const b=node("button","",v==="front"?"Front":"Back");b.type="button";b.setAttribute("aria-pressed",String(v===view));b.onclick=()=>{view=v;modelViewer?.view(v);render();};tabs.append(b);}toolbar.append(tabs);box.append(toolbar);
 if(modelMode==="3d"){
 modelHost??=node("div","calc-model-host");box.append(modelHost);
 const tools=node("div","calc-model-switch calc-camera-tools");for(const [label,f,symbol] of [["Zoom in",.8,"+"],["Zoom out",1.25,"−"]]){const b=node("button","",symbol);b.type="button";b.setAttribute("aria-label",label);b.title=label;b.onclick=()=>modelViewer?.zoom(f);tools.append(b);}const fit=node("button","","⌖");fit.setAttribute("aria-label","Focus area");fit.title="Focus area";fit.type="button";fit.disabled=!activeArea();fit.onclick=()=>{const a=activeArea();modelViewer?.focus(a?.region,a?.placements[0],a?.side,a?.half||a?.surface);};tools.append(fit);modelHost.after(tools);
 const whole=node("button","calc-combine","Whole body");whole.type="button";whole.onclick=()=>modelViewer?.view(view);
 const actions=node("div","calc-model-actions");actions.append(whole,combineButton);box.append(actions,node("p","calc-map-hint","Drag the model to rotate · pinch to zoom · tap to select"));
 parent.append(box);if(!embedded||body.closest("dialog").open)load3D();modelViewer?.update();return;
 }
 if(modelFailed)box.append(node("p","calc-map-hint","3D could not load. Tap 3D to retry, or use the 2D map."));
 const ns="http://www.w3.org/2000/svg",svg=document.createElementNS(ns,"svg");svg.setAttribute("class","calc-figure");svg.setAttribute("viewBox","0 0 420 1030");svg.setAttribute("aria-hidden","true");
 function add(tag,attrs,to=svg){const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);to.append(e);return e;}
 const defs=add("defs",{}),trunk=add("clipPath",{id:"calc-trunk"},defs),arm=add("clipPath",{id:"calc-arm"},defs);
 const patch=add("clipPath",{id:"calc-small-patch",clipPathUnits:"objectBoundingBox"},defs);add("ellipse",{cx:.5,cy:.5,rx:.32,ry:.26},patch);
 const half=add("clipPath",{id:"calc-partial-patch",clipPathUnits:"objectBoundingBox"},defs);add("rect",{x:0,y:0,width:1,height:.5},half);const lower=add("clipPath",{id:"calc-lower-patch",clipPathUnits:"objectBoundingBox"},defs);add("rect",{x:0,y:.5,width:1,height:.5},lower);const outside=add("clipPath",{id:"calc-outer-half",clipPathUnits:"objectBoundingBox"},defs);add("rect",{x:0,y:0,width:.5,height:1},outside);const inside=add("clipPath",{id:"calc-inner-half",clipPathUnits:"objectBoundingBox"},defs);add("rect",{x:.5,y:0,width:.5,height:1},inside);add("path",{d:geo.TRUNK},trunk);add("path",{d:geo.ARM},arm);
 const mask=add("mask",{id:"calc-mask",maskUnits:"userSpaceOnUse",x:geo.VIEW.x,y:geo.VIEW.y,width:geo.VIEW.w,height:geo.VIEW.h},defs);add("path",{d:geo.TRUNK,fill:"#fff"},mask);add("path",{d:geo.ARM,fill:"#000"},mask);add("path",{d:geo.ARM,fill:"#000",transform:geo.MIRROR_TRANSFORM},mask);
 add("path",{d:geo.TRUNK,class:"figure-fill"});for(const mirror of [false,true])add("path",{d:geo.ARM,class:"figure-fill",...(mirror?{transform:geo.MIRROR_TRANSFORM}:{})});
 for(const z of geo.REGIONS[view]){const key=map[z.id];if(!key)continue;for(const mirror of z.paired?[false,true]:[false]){
 const side=view==="front"?(mirror?"left":"right"):(mirror?"right":"left"),outer=add("g",z.part==="trunk"?{mask:"url(#calc-mask)"}:{}),g=add("g",{...(mirror?{transform:geo.MIRROR_TRANSFORM}:{}),"clip-path":"url(#calc-"+z.part+")"},outer);
 const path=add("path",{d:z.d,class:"hit","data-area":z.id,"data-side":side,"data-paired":String(z.paired)},g);paint2D(path);
 add("path",{d:z.d,class:"calc-patch-small","clip-path":"url(#calc-small-patch)"},g);add("path",{d:z.d,class:"calc-patch-partial","clip-path":"url(#calc-partial-patch)"},g);add("path",{d:z.d,class:"calc-patch-lower","clip-path":"url(#calc-lower-patch)"},g);add("path",{d:z.d,class:"calc-patch-outer","clip-path":"url(#calc-outer-half)"},g);add("path",{d:z.d,class:"calc-patch-inner","clip-path":"url(#calc-inner-half)"},g);add("path",{d:z.d,class:"calc-patch-left","clip-path":"url(#calc-outer-half)"},g);add("path",{d:z.d,class:"calc-patch-right","clip-path":"url(#calc-inner-half)"},g);
 path.onclick=()=>{start();pickZone(z.id,z.paired?side:null);};
 }}
 const d=geo.FIGURE_DETAIL[view];for(const line of d.centre)add("path",{d:line,class:"figure-line"});for(const mirror of [false,true])for(const part of ["trunk","arm"]){const g=add("g",{...(mirror?{transform:geo.MIRROR_TRANSFORM}:{}),"clip-path":"url(#calc-"+part+")"});for(const line of d[part])add("path",{d:line,class:"figure-line"},g);}
 box.append(svg,combineButton,node("p","calc-map-hint","Tap a zone to estimate its cost."));parent.append(box);
}

function placementPicker(controls){
 const wrap=node("details","calc-placement-picker"),summary=node("summary","","Choose another body area");
 wrap.append(summary);
 const label=node("label","calc-label","Body area"),select=node("select","calc-select");select.id="calc-placement-list";label.htmlFor=select.id;
 const placeholder=node("option","","Select an area");placeholder.value="";select.append(placeholder);
 for(const region of api.REGIONS){
 if(region.key==="other")continue;
 const group=document.createElement("optgroup");group.label=region.label;
 for(const [key,name] of region.placements){if(key==="other")continue;const option=node("option","",name);option.value=region.key+"|"+key;group.append(option);}
 select.append(group);
 }
 const a=activeArea();if(a?.placements.length===1&&a.placements[0]!=="other")select.value=a.region+"|"+a.placements[0];
 select.onchange=()=>{if(!select.value)return;const [region,part]=select.value.split("|");pickPlacement(region,part,null);if(region==="back"||["calf","back_neck","behind_ear","back_of_hand","fingers","side_of_hand"].includes(part)){view="back";modelViewer?.view(view);}else if(["chest_ribs","stomach_sides","neck_head","foot"].includes(region)||["shin","thigh","knee","ankle"].includes(part)){view="front";modelViewer?.view(view);}render();const el=$("calc-placement-list");if(el){el.closest("details").open=true;el.focus({preventScroll:true});}};
 wrap.append(label,select);controls.append(wrap);
}
function description(a){
 if(!a)return "Choose a tattoo";
 const region=api.regionByKey(a.region),part=a.placements[0];
 const label=region.key==="other"?a.other:a.placements.map(k=>k==="other"?a.other:api.half(k)&&a.half&&a.half!=="unsure"?(api.longitudinal(a.half)?(a.half==="outer"?"Outer":"Inner")+" "+(k==="half_sleeve"?"arm":"leg")+" · full length":(a.half==="lower"?"Lower ":"Upper ")+(k==="half_sleeve"?"half sleeve":"half leg sleeve")+" · wraparound"):region.placements.find(x=>x[0]===k)?.[1]||region.label).join(" + ");
 return label+(api.sided(a)?" · "+api.sides[a.side]:"");
}
const actualProject=()=>api.estimate(p);
function updateResult(){
 const root=$("calc-estimate"),details=$("calc-result-details");root.replaceChildren();details.replaceChildren();
 const r=actualProject();
 let price,caption,metrics,help;
 if(mode==="budget"){
 const plan=api.budgetPlan(budget);price=money(budget);caption="Your available budget";
 metrics=[[plan.hours+" h","Tattooing time (rounded down)"],[plan.fullDays+" + "+plan.remainderHours+" h","Full days + remaining time"]];
 help="At "+money(api.rules.hourly)+"/h. This time allowance does not guarantee that a design fits the budget.";
 }else if(mode==="hours"){
 const sessions=Math.ceil(hours/api.rules.day);
 price=money(hours*api.rules.hourly);caption="Your time-based budget";
 metrics=[[hours+" h","Tattooing time"],[String(sessions),"Visits if full days"]];
 help="Based on the time you enter, not an assessment of your tattoo. Final duration may differ.";
 }else if(r?.numeric){
 price=r.price;caption=r.combined?"Combined planning estimate":r.provisional?"Approximate cost":"Estimated project cost";metrics=[[r.time,"Tattooing time"],[r.visits,"Sessions"]];help=r.combined||r.manual?r.reason:"Final cost may vary depending on design complexity, size and placement.";if(r.coverUp&&!r.manual)help+=" A touch-up may be needed after full healing. Its time and cost are not included. Photos are needed to confirm the estimate.";
 }else if(r){
 price="By assessment";caption="Project needs a personal estimate";metrics=[[money(api.rules.hourly)+"/h","Hourly rate"],[money(api.rules.hourly*api.rules.day),"Full day"]];
 help=r.coverUp?"Photos of the existing tattoo are needed to confirm the estimate. A touch-up may be needed after full healing.":r.combined?"Separate area estimates are not a combined total.":r.reason;if(r.combined&&p.areas.some(a=>a.work.includes("cover_up")))help+=" A cover-up may need a touch-up after full healing; this is not included.";
 }else{
 price=money(api.rules.hourly)+"/h";caption="Tattooing rate";metrics=[[money(api.rules.hourly*api.rules.day),"Full day"],[api.rules.day+" h","Full-day duration"]];help="Tap the body or choose a quick project to calculate its estimated cost. No enquiry needed.";
 }
 const headline=node("div","calc-headline");headline.append(node("p","calc-label",caption),node("p","calc-result",price));root.append(headline);
 const row=node("div","calc-stat-row");for(const [value,label] of metrics){const card=node("div","calc-stat");card.append(node("strong","",value),node("span","",label));row.append(card);}root.append(row,node("p","calc-help",help));
 if(mode==="project"&&r?.combined){
 const detail=node("div","calc-breakdown");detail.append(node("p","calc-label","Separate area guides"));
 for(const item of api.breakdown(p)){
 const a=areaFor(item.region),result=item.result,line=node("div","calc-breakdown-row");
 line.append(node("span","",description(a)),node("strong","",result?.numeric?result.price+(result.provisional?" (draft)":""):"By assessment"));detail.append(line);
 }
 details.append(detail);
 }
 next.hidden=mode!=="project"||!r;
 next.disabled=next.hidden;
 next.textContent=embedded?"Apply selection to enquiry (optional)":"Use this selection in an enquiry (optional)";
}
function render(focus){for(const k in facets){const a=areaFor(k.split("|")[0]);if(!a||!a.placements.includes(k.split("|")[1])||a.side!==facets[k].s)delete facets[k];}
 body.replaceChildren();
 const modeRow=node("div","calc-mode");for(const [key,label] of [["project","By tattoo"],["hours","By time"],["budget","By budget"]]){const b=node("button","",label);b.type="button";b.setAttribute("aria-pressed",String(mode===key));b.onclick=()=>{mode=key;render();};modeRow.append(b);}body.append(modeRow);
 if(mode==="budget"){
 const panel=node("div","calc-time-panel"),label=node("label","calc-label","Your budget (£)"),amount=node("input","calc-budget-input");
 amount.type="number";amount.min="0";amount.max="20000";amount.step="50";amount.value=String(budget);amount.id="calc-budget";label.htmlFor=amount.id;
 const range=node("input","calc-range");range.type="range";range.min="0";range.max="20000";range.step="100";range.value=String(budget);range.setAttribute("aria-label","Budget slider");
 amount.oninput=()=>{if(amount.value==="")return;budget=Math.min(20000,Math.max(0,Number(amount.value)||0));range.value=String(budget);start();updateResult();updateSuggestions();};amount.onblur=()=>{amount.value=String(budget);};range.oninput=()=>{budget=Number(range.value);amount.value=String(budget);start();updateResult();updateSuggestions();};
 panel.append(label,amount,range);group(panel,"Quick budget",[[500,"£500"],[1000,"£1,000"],[2000,"£2,000"],[4000,"£4,000"],[8000,"£8,000"]],budget,k=>budget=k);
 const suggestions=node("div","calc-budget-suggestions");panel.append(suggestions);body.append(panel);
 function updateSuggestions(){suggestions.replaceChildren(node("h3","calc-label","Typical projects to compare"));const options=[["Small piece",api.rules.small.map(h=>h*api.rules.hourly)],["Forearm",api.rules.forearm.map(d=>d*api.rules.day*api.rules.hourly)],["Upper arm",api.rules.upper.map(d=>d*api.rules.day*api.rules.hourly)],["Lower half sleeve · Black & Grey",api.rules.lowerHalf.black_grey.map(d=>d*api.rules.day*api.rules.hourly)],["Lower half sleeve · Colour",api.rules.lowerHalf.colour.map(d=>d*api.rules.day*api.rules.hourly)],["Full arm · Black & Grey",api.rules.black_grey.map(d=>d*api.rules.day*api.rules.hourly)],["Full arm · Colour",api.rules.colour.map(d=>d*api.rules.day*api.rules.hourly)]];for(const [label,band] of options){const item=node("div","calc-budget-item"),status=budget<band[0]?"Below typical range":budget<band[1]?"Within typical range":"Meets the guide range";item.append(node("strong","",label),node("span","",money(band[0])+"–"+money(band[1])+(label.startsWith("Full arm")?"+":"")),node("span","calc-budget-status",status));suggestions.append(item);}suggestions.append(node("p","calc-help","Guide ranges only; detailed designs may cost more."));}updateSuggestions();
 }else if(mode==="hours"){
 const panel=node("div","calc-time-panel"),label=node("label","calc-label","Planned tattooing time"),range=node("input","calc-range");
 range.type="range";range.min="1";range.max="84";range.step="1";range.value=String(hours);range.id="calc-hours";label.htmlFor=range.id;range.setAttribute("aria-label","Tattooing hours");
 const value=node("strong","calc-time-value",hours+" h"),bounds=node("div","calc-range-bounds");bounds.append(node("span","","1 hour"),node("span","","12 full days"));range.oninput=()=>{hours=Number(range.value);value.textContent=hours+" h";start();updateResult();};
 panel.append(label,value,range,bounds);group(panel,"Quick time",[[3,"3h"],[4,"4h"],[7,"1 day"],[14,"2 days"],[35,"5 days"],[56,"8 days"]],hours,k=>hours=Number(k));
 panel.append(node("p","calc-help","Adjust the slider to explore your budget at the studio's hourly rate."));body.append(panel);
 }else{
 const layout=node("div","calc-layout"),controls=node("div","calc-controls");atlas(layout);layout.append(controls);body.append(layout);
 const a=activeArea(),part=a?.placements.length===1?a.placements[0]:undefined,activePreset=presets.find(x=>x[2]===a?.region&&x[3]===part)?.[0];
 group(controls,"Quick projects",presets.map(x=>[x[0],x[1]]),activePreset,k=>{const x=presets.find(z=>z[0]===k);choose(x[2],x[3],null);if(k==="back"){view="back";modelViewer?.view(view);}if(k==="chest"){view="front";modelViewer?.view(view);}},"calc-presets");
 placementPicker(controls);
 if(["behind_ear","side_neck","side_of_hand","toes","side_of_foot","side","shoulder_blade"].includes(part))controls.append(node("p","calc-help","Approximate placement: this area has no separate anatomical outline."));
 if(combine&&p.areas.length){const list=node("div","calc-area-list");list.append(node("span","calc-label","Selected zones"));for(const item of p.areas){const row=node("div","calc-area-row"),edit=node("button","",description(item)),remove=node("button","","×");edit.type="button";edit.setAttribute("aria-pressed",String(item===a));edit.onclick=()=>{activeRegion=item.region;render();};remove.type="button";remove.setAttribute("aria-label","Remove "+description(item));remove.onclick=()=>{p.areas=p.areas.filter(x=>x!==item);activeRegion=p.areas.at(-1)?.region||"";render();};row.append(edit,remove);list.append(row);}controls.append(list);}
 if(a){
 const selection=node("div","calc-selection");selection.append(node("span","calc-label","Selected area"),node("strong","",description(a)));controls.append(selection);
 if(api.sided(a))group(controls,"Side",[["left","Left"],["right","Right"],["both","Both"]],a.side,k=>a.side=k);
 if(a.region==="arm"&&lengthSteps.some(x=>x[0]===part)){
 const length=node("div","calc-length"),label=node("label","calc-label","Arm coverage"),track=node("input","calc-range");track.type="range";track.min="0";track.max="3";track.step="1";track.value=String(lengthSteps.findIndex(x=>x[0]===part));track.id="calc-arm-length";label.htmlFor=track.id;track.setAttribute("aria-valuetext",lengthSteps[Number(track.value)][1]);
 const labels=node("div","calc-length-labels");for(const [key,name] of lengthSteps){const b=node("span","",name);b.dataset.active=String(key===part);labels.append(b);}
 track.oninput=()=>{const [key,name]=lengthSteps[Number(track.value)];track.setAttribute("aria-valuetext",name);Array.from(labels.children).forEach((el,i)=>el.dataset.active=String(i===Number(track.value)));choose("arm",key,a.side,a.surface);modelViewer?.update();body.querySelectorAll(".calc-figure .hit").forEach(paint2D);updateResult();};track.onchange=()=>{render();$("calc-arm-length")?.focus({preventScroll:true});};length.append(label,track,labels);controls.append(length);
 }
 if(api.half(part))group(controls,"Half-sleeve coverage",[["upper","Upper half · wraparound"],["lower","Lower half · wraparound"],["outer","Outer side · full length"],["inner","Inner side · full length"]],a.half,k=>{a.half=k;a.coverage=api.longitudinal(k)?"panel":"wrap";a.surface=api.longitudinal(k)?k:"unsure";});
 if(part&&!api.large(api.regionByKey(a.region),part)){
 group(controls,"Size",[["small","Small piece"],["area","Full area"]],a.scale,k=>{a.scale=k;a.coverage="panel";});
 if(a.scale==="small")controls.append(node("p","calc-help","The highlighted patch is illustrative, not a fixed size."));
 if(a.scale==="area"&&api.wraps(part))group(controls,"Coverage",[["panel","One side"],["wrap","Wraparound"]],a.coverage,k=>a.coverage=k);
 if(["forearm","upper_arm","thigh"].includes(part)&&a.scale==="area"&&a.coverage==="panel")group(controls,"Surface",[["front","Front side"],["back","Back side"],["outer","Outer"],["inner","Inner"]],a.surface==="unsure"?"front":a.surface,k=>{a.surface=k;});
 if(part==="forearm"&&a.scale==="area"&&a.coverage==="wrap"){const lower=node("button","calc-ink","Estimate a lower half sleeve instead (elbow to wrist)");lower.type="button";lower.onclick=()=>{const s=choose("arm","half_sleeve",a.side);s.half="lower";s.coverage="wrap";s.surface="unsure";render();};controls.append(lower);}
 }
 }
 group(controls,"Style",[["black_grey","Black & Grey"],["colour","Colour"],["mixed","Mixed"]],styleKey(),setStyle);
 if(a){const ink=node("button","calc-ink",a.work[0]==="new"?"＋ Existing tattoo / cover-up":"✓ Cover-up · photos needed");ink.type="button";ink.setAttribute("aria-pressed",String(a.work[0]!=="new"));ink.onclick=()=>{a.work=a.work[0]==="new"?["cover_up"]:["new"];render();};controls.append(ink);if(!embedded&&a.work.includes("cover_up")){const guide=node("a","calc-map-hint","Read the free tattoo cover-up guide →");guide.href="/cover-up-guide/";guide.style.textDecoration="underline";controls.append(guide);}}
 }
 updateResult();if(focus)Array.from(body.querySelectorAll("button[data-key]")).find(x=>x.dataset.key===focus)?.focus({preventScroll:true});
}
next.onclick=()=>{
 if(mode!=="project")return;
 if(!actualProject())return;event("tattoo_estimate_to_booking");
 if(embedded){const root=document.getElementById("enquiry-v2");if(!root)return;const accepted=!root.dispatchEvent(new CustomEvent("vishar-calculator-apply",{detail:p,cancelable:true}));if(accepted){body.closest("dialog").close();requestAnimationFrame(()=>root.scrollIntoView({block:"start",behavior:"smooth"}));}return;}
 location.href="/booking/#"+new URLSearchParams({estimate:"2",project:JSON.stringify(p)});
};
$("calc-reset").onclick=()=>{stash=null;facets={};p.areas=[];p.styles=["black_grey"];view="front";modelViewer?.view(view);mode="project";hours=7;budget=2000;combine=false;activeRegion="";render();};
body.closest(".planner").hidden=false;render();
// Measure sticky header and result.
const stickyOutput=$("calc-estimate").parentElement;
const scrollRoot=embedded?body.closest("dialog"):document.documentElement;
const stickyHeader=embedded?scrollRoot.querySelector(".booking-calculator-header"):document.querySelector("#site-nav nav");
function stickySize(){const headerHeight=stickyHeader?.getBoundingClientRect().height||56;scrollRoot.style.setProperty("--calc-sticky-top",headerHeight+"px");scrollRoot.style.setProperty("--calc-sticky-height",stickyOutput.getBoundingClientRect().height+"px");}
stickySize();
if("ResizeObserver" in window){const sizeObserver=new ResizeObserver(stickySize);sizeObserver.observe(stickyOutput);if(stickyHeader)sizeObserver.observe(stickyHeader);}
if(embedded)scrollRoot.addEventListener("vishar-calculator-open",stickySize);
if(embedded)body.closest("dialog").addEventListener("vishar-calculator-open",e=>{const incoming=e.detail?.project;if(api.valid(incoming)){stash=null;facets={};p.areas=JSON.parse(JSON.stringify(incoming.areas));p.styles=incoming.styles.slice();activeRegion=p.areas[0]?.region||"";combine=p.areas.length>1||p.areas.some(a=>a.placements.length>1);mode="project";view=activeRegion==="back"?"back":"front";modelViewer?.view(view);render();}if(modelMode==="3d")load3D();});
// Defer dialog WebGL until opened.
window.addEventListener("pagehide",e=>{if(!e.persisted)modelViewer?.dispose();});
 window.addEventListener("pageshow",e=>{if(e.persisted)modelViewer?.update();});
})();
