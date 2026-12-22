import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(process.argv[2]||new URL('../booking/index.html',import.meta.url),'utf8');
const section=source.slice(source.indexOf("    const OPENAI_ADS_CONSENT_KEY"),source.indexOf("    function applyKnownAdvertisingChoices()"));
assert.ok(section.includes('function ensureMetaPixel()'));
function fixture({blocked=false, prior={}}={}){
  const data=new Map(Object.entries(prior)), scripts=[], calls=[];
  const localStorage={getItem(k){if(blocked)throw Error('storage blocked');return data.get(k)??null;},setItem(k,v){if(blocked)throw Error('storage blocked');data.set(k,v);}};
  const document={getElementById(id){return scripts.find(s=>s.id===id)||null;},createElement(){return {};},getElementsByTagName(){return [{parentNode:{insertBefore(s){scripts.push(s);}}}];}};
  const window={};
  const ctx=vm.createContext({localStorage,document,window,console});
  vm.runInContext(section+'\nthis.api={ensureMetaPixel,setMetaAdsConsent,storedConsent};',ctx);
  function pageViews(){return (window.fbq?.queue||[]).filter(x=>x[0]==='trackSingle'&&x[2]==='PageView').length;}
  return {api:ctx.api,scripts,pageViews,data,window};
}
const key='vishar-meta-ads-consent', version='vishar-meta-ads-consent-version';
for(const blocked of [false,true]){
  const f=fixture({blocked});
  assert.equal(f.api.ensureMetaPixel(),false,'no consent: no load');
  assert.equal(f.scripts.length,0);
  assert.equal(f.pageViews(),0);
  f.api.setMetaAdsConsent('denied');
  assert.equal(f.api.ensureMetaPixel(),false,'decline: no load');
  assert.equal(f.scripts.length,0);
  f.api.setMetaAdsConsent('granted');
  assert.equal(f.pageViews(),2,'explicit grant must queue one PageView per existing pixel, including when storage is blocked');
  assert.equal(f.scripts.length,1);
  if(blocked) assert.notEqual(f.api.storedConsent(key),'granted','ephemeral grant must not authorize Lead/CAPI');
  f.api.ensureMetaPixel();
  assert.equal(f.pageViews(),2,'repeat initialization must not duplicate PageView');
  f.api.setMetaAdsConsent('denied');
  assert.equal(f.api.ensureMetaPixel(),false,'decline after grant must block further events');
}
const old=fixture({prior:{[key]:'granted',[version]:'old'}});
assert.equal(old.api.ensureMetaPixel(),false,'old pixel-only grant cannot authorize expanded purpose');
const fresh=fixture({blocked:true});
assert.equal(fresh.api.ensureMetaPixel(),false,'new document has no ephemeral grant');
console.log('Meta consent/PageView regression passed: 2 storage modes, stale grant, fresh document.');

const uiSection=source.slice(source.indexOf('    function customiseSharedConsentBanner()'),source.indexOf('    function scheduleAdvertisingMeasurementConsentUi()'));
assert.ok(uiSection.includes("document.addEventListener('click'"),'consent UI click handler missing');
const bannerAttrs=new Map(), paragraph={innerHTML:'Analytics only'};
const banner={querySelector:()=>paragraph,setAttribute:(k,v)=>bannerAttrs.set(k,v),getAttribute:k=>bannerAttrs.get(k)||null};
const choices=[]; let click,scheduled=0;
const ui={META_ADS_CONSENT_VERSION:'2026-10-08-capi',document:{getElementById:id=>id==='cookie-consent'?banner:null,addEventListener:(name,handler)=>{if(name==='click')click=handler;}},setMissingAdvertisingConsent:v=>choices.push(v),scheduleAdvertisingMeasurementConsentUi:()=>scheduled++};
vm.runInNewContext(uiSection+'\nthis.customise=customiseSharedConsentBanner;',ui);
const target={id:'cookie-accept',closest(sel){return sel==='#cookie-consent'?banner:this;}};
click({target});
assert.equal(choices.length,0,'analytics-only click must not grant advertising consent');
assert.equal(scheduled,1,'offer separate advertising choice if analytics-only click raced customization');
assert.equal(ui.customise(),true);
assert.match(paragraph.innerHTML,/hashed email\/phone/i,'combined banner discloses expanded Meta matching');
click({target});
assert.deepEqual(choices,['granted'],'explicitly disclosed combined consent accepted');
console.log('Combined consent disclosure and analytics-only click isolation passed.');
