import { marketingSpendReleaseMode, readMarketingSpendReleaseMode, marketingSpendOutageReleaseValue, readMarketingSpendReleaseState, creativeObservationReleaseValue, todayPulseReleaseValue } from './marketing-spend-release-mode.mjs';
// The preflight exists to catch one specific class of accident: a deploy that
// resolves a divergence between live Cloudflare state and tracked config by
// deleting or changing the difference. The LIVE fixture is the production
// shape before the automation heartbeat binding is introduced.

import assert from 'node:assert/strict';
import { parseDeployConfig, evaluatePreflight } from './preflight-telegram-production.mjs';

const GENERATED = `
name = "vishar-telegram-drain-production"
compatibility_date = "2026-08-22"
workers_dev = false
preview_urls = false

routes = [
  { pattern = "telegram.vishartattoo.com", zone_name = "vishartattoo.com", custom_domain = true, enabled = true, previews_enabled = false }
]

[vars]
VISHAR_ENVIRONMENT = "production"
SUPABASE_URL = "https://vfjexhfdbrjmuxfdvbdx.supabase.co"
TELEGRAM_DRAIN_ENABLED = "true"
GMAIL_SHARED_DRAIN_ENABLED = "true"
AUTOMATION_TICK_ENABLED = "true"
TELEGRAM_LINKING_ENABLED = "false"
META_ADS_DRAIN_ENABLED = "false"

[[services]]
binding = "GMAIL_SERVICE"
service = "vishar-gmail-production"

[triggers]
crons = ["*/5 * * * *"]
`;

const LIVE = {
  workerExists: true,
  compatibilityDate: '2026-05-25',
  bindings: [
    { name: 'ARTIST_TELEGRAM_KRISTINA_HPRODUCTION', type: 'secret_text' },
    { name: 'ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION', type: 'secret_text' },
    { name: 'GMAIL_SERVICE', type: 'service', service: 'vishar-gmail-production' },
    { name: 'GMAIL_SHARED_DRAIN_ENABLED', text: 'true', type: 'plain_text' },
    { name: 'SUPABASE_SECRET_KEY', type: 'secret_text' },
    { name: 'SUPABASE_URL', text: 'https://vfjexhfdbrjmuxfdvbdx.supabase.co', type: 'plain_text' },
    { name: 'TELEGRAM_DRAIN_ENABLED', text: 'true', type: 'plain_text' },
    { name: 'VISHAR_ENVIRONMENT', text: 'production', type: 'plain_text' },
  ],
  secretNames: [
    'ARTIST_TELEGRAM_KRISTINA_HPRODUCTION',
    'ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION',
    'SUPABASE_SECRET_KEY',
  ],
  workersDevEnabled: false,
  previewUrlsEnabled: false,
  crons: [{ cron: '*/5 * * * *' }],
  customDomains: [
    { hostname: 'whatsapp.vishartattoo.com', service: 'vishar-whatsapp-webhook-production' },
    { hostname: 'instagram.vishartattoo.com', service: 'vishar-instagram-production' },
  ],
  dnsExists: false,
  zoneResolved: true,
  zoneRoutes: [{ pattern: 'vishartattoo.com/pay-by-bank-transfer*', script: 'vishar-monzo-api-production' }],
  accessApps: [
    { name: 'calendar-production', domain: 'calendar.vishartattoo.com', type: 'self_hosted' },
  ],
  accessCheckAvailable: true,
  versionId: 'c6fc73e8-281a-4715-86c5-ae2d7d43e9b1',
};

const desired = parseDeployConfig(GENERATED);
assert.deepEqual(desired.crons, ['*/5 * * * *']);
assert.equal(desired.workersDev, false);
assert.equal(desired.previewUrls, false);
assert.equal(desired.customDomain, true);
assert.deepEqual(desired.hostnames, ['telegram.vishartattoo.com']);
assert.equal(desired.vars.TELEGRAM_LINKING_ENABLED, 'false');
assert.equal(desired.vars.TELEGRAM_DRAIN_ENABLED, 'true');
assert.equal(desired.vars.GMAIL_SHARED_DRAIN_ENABLED, 'true');
assert.equal(desired.vars.AUTOMATION_TICK_ENABLED, 'true');
assert.equal(desired.services.GMAIL_SERVICE, 'vishar-gmail-production');
assert.ok(desired.replaceableBindings.includes('GMAIL_SERVICE'));
assert.ok(desired.replaceableBindings.includes('GMAIL_SHARED_DRAIN_ENABLED'));
assert.ok(desired.replaceableBindings.includes('AUTOMATION_TICK_ENABLED'));

{
  const verdict = evaluatePreflight({ live: LIVE, desired });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.failures.some((f) => f.includes('REMOVE live binding')), false);
  assert.equal(verdict.failures.some((f) => f.includes('GMAIL_SERVICE')), false);
  assert.equal(verdict.failures.some((f) => f.includes('GMAIL_SHARED_DRAIN_ENABLED')), false);
  assert.equal(verdict.failures.some((f) => f.includes('AUTOMATION_TICK_ENABLED')), false);
  assert.ok(verdict.failures.some((f) => f.includes('TELEGRAM_BOT_TOKEN')
    && f.includes('TELEGRAM_WEBHOOK_SECRET')));
  for (const secret of LIVE.secretNames) {
    assert.equal(
      verdict.failures.some((f) => f.includes('REMOVE live binding') && f.includes(secret)),
      false,
    );
  }
  assert.ok(verdict.warnings.some((w) => w.includes('does not exist yet')));
  assert.ok(verdict.warnings.some((w) => w.includes('2026-05-25') && w.includes('2026-08-22')));
  assert.equal(verdict.summary.live_version_id, 'c6fc73e8-281a-4715-86c5-ae2d7d43e9b1');
  assert.equal(verdict.summary.gmail_shared_drain_preserved, true);
  assert.equal(verdict.summary.automation_tick_enabled, true);
  assert.equal(verdict.summary.zone_resolved, true);
  assert.equal(verdict.summary.access_check_available, true);
}

const READY_LIVE = {
  ...LIVE,
  secretNames: [...LIVE.secretNames, 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'].sort(),
};
{
  const verdict = evaluatePreflight({ live: READY_LIVE, desired });
  assert.deepEqual(verdict.failures, []);
  assert.equal(verdict.ok, true);
}

{
  const missingGmail = parseDeployConfig(GENERATED
    .replace('GMAIL_SHARED_DRAIN_ENABLED = "true"\n', '')
    .replace('\n[[services]]\nbinding = "GMAIL_SERVICE"\nservice = "vishar-gmail-production"\n', '\n'));
  const verdict = evaluatePreflight({ live: READY_LIVE, desired: missingGmail });
  assert.ok(verdict.failures.some((f) => f.includes('REMOVE live binding GMAIL_SERVICE')));
  assert.ok(verdict.failures.some((f) => f.includes('REMOVE live binding GMAIL_SHARED_DRAIN_ENABLED')));
  assert.ok(verdict.failures.some((f) => f.includes('must bind GMAIL_SERVICE')));
}

{
  const missingAutomation = parseDeployConfig(GENERATED.replace(
    'AUTOMATION_TICK_ENABLED = "true"\n', ''));
  const verdict = evaluatePreflight({ live: READY_LIVE, desired: missingAutomation });
  assert.ok(verdict.failures.some((f) => f.includes('must enable AUTOMATION_TICK_ENABLED')));
}

{
  const badTarget = {
    ...READY_LIVE,
    bindings: READY_LIVE.bindings.map((b) => b.name === 'GMAIL_SERVICE'
      ? { ...b, service: 'wrong-worker' }
      : b),
  };
  assert.ok(evaluatePreflight({ live: badTarget, desired }).failures
    .some((f) => f.includes('live GMAIL_SERVICE points at wrong-worker')));

  const disabledGmail = {
    ...READY_LIVE,
    bindings: READY_LIVE.bindings.map((b) => b.name === 'GMAIL_SHARED_DRAIN_ENABLED'
      ? { ...b, text: 'false' }
      : b),
  };
  assert.ok(evaluatePreflight({ live: disabledGmail, desired }).failures
    .some((f) => f.includes('GMAIL_SHARED_DRAIN_ENABLED is not true')));

  const disabledAutomation = {
    ...READY_LIVE,
    bindings: [...READY_LIVE.bindings,
      { name: 'AUTOMATION_TICK_ENABLED', text: 'false', type: 'plain_text' }],
  };
  assert.ok(evaluatePreflight({ live: disabledAutomation, desired }).failures
    .some((f) => f.includes('AUTOMATION_TICK_ENABLED is not true')));
}

{
  const live = {
    ...READY_LIVE,
    secretNames: ['SUPABASE_SECRET_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET'],
  };
  const verdict = evaluatePreflight({ live, desired });
  assert.ok(verdict.failures.some((f) => f.includes('ARTIST_TELEGRAM_VLADIMIR_HPRODUCTION')
    && f.includes('rollback')));
}

{
  const live = {
    ...READY_LIVE,
    customDomains: [...READY_LIVE.customDomains,
      { hostname: 'telegram.vishartattoo.com', service: 'vishar-gpt-actions-production' }],
  };
  const verdict = evaluatePreflight({ live, desired });
  assert.ok(verdict.failures.some((f) => f.includes('already a Custom Domain of vishar-gpt-actions-production')));
}

{
  const verdict = evaluatePreflight({ live: { ...READY_LIVE, dnsExists: true }, desired });
  assert.ok(verdict.failures.some((f) => f.includes('DNS record but no Worker Custom Domain')));
}

// Zone and Access verification are mandatory for a production deploy. An API
// permission failure must not be converted into a false "no conflict" result.
{
  const verdict = evaluatePreflight({ live: { ...READY_LIVE, zoneResolved: false }, desired });
  assert.ok(verdict.failures.some((f) => f.includes('zone vishartattoo.com could not be resolved')));
  assert.equal(verdict.warnings.some((w) => w.includes('does not exist yet')), false);
}
{
  const verdict = evaluatePreflight({ live: { ...READY_LIVE, accessCheckAvailable: false }, desired });
  assert.ok(verdict.failures.some((f) => f.includes('Cloudflare Access state') && f.includes('could not be verified')));
}

for (const domain of ['telegram.vishartattoo.com', 'telegram.vishartattoo.com/webhook', '*.vishartattoo.com']) {
  const live = { ...READY_LIVE, accessApps: [{ name: 'blocker', domain, type: 'self_hosted' }] };
  const verdict = evaluatePreflight({ live, desired });
  assert.ok(verdict.failures.some((f) => f.includes('Cloudflare Access app "blocker"')));
}

{
  const linkingOn = parseDeployConfig(GENERATED.replace(
    'TELEGRAM_LINKING_ENABLED = "false"', 'TELEGRAM_LINKING_ENABLED = "true"'));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: linkingOn }).failures
    .some((f) => f.includes('explicit --allow-linking')));
  assert.deepEqual(
    evaluatePreflight({ live: READY_LIVE, desired: linkingOn, allowLinking: true }).failures,
    [],
  );

  const drainOff = parseDeployConfig(GENERATED.replace(
    'TELEGRAM_DRAIN_ENABLED = "true"', 'TELEGRAM_DRAIN_ENABLED = "false"'));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: drainOff }).failures
    .some((f) => f.includes('must enable the drain')));

  const automationOff = parseDeployConfig(GENERATED.replace(
    'AUTOMATION_TICK_ENABLED = "true"', 'AUTOMATION_TICK_ENABLED = "false"'));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: automationOff }).failures
    .some((f) => f.includes('must enable AUTOMATION_TICK_ENABLED')));
}

{
  const liveLinking = {
    ...READY_LIVE,
    bindings: [...READY_LIVE.bindings,
      { name: 'TELEGRAM_LINKING_ENABLED', text: 'true', type: 'plain_text' }],
  };
  assert.ok(evaluatePreflight({ live: liveLinking, desired }).failures
    .some((f) => f.includes('explicit --allow-linking-disable')));
  assert.deepEqual(
    evaluatePreflight({
      live: liveLinking,
      desired,
      allowLinkingDisable: true,
    }).failures,
    [],
  );
}

{
  const verdict = evaluatePreflight({ live: { ...READY_LIVE, workersDevEnabled: true }, desired });
  assert.ok(verdict.failures.some((f) => f.includes('workers.dev is enabled')));
}

{
  const verdict = evaluatePreflight({ live: LIVE, desired });
  const printed = JSON.stringify(verdict.summary);
  assert.equal(printed.includes('secret_text'), false);
  assert.ok(printed.includes('SUPABASE_SECRET_KEY'));
  assert.ok(printed.includes('automation_tick_enabled'));
}

{
  const metaOn = parseDeployConfig(GENERATED.replace('META_ADS_DRAIN_ENABLED = "false"', 'META_ADS_DRAIN_ENABLED = "true"'));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: metaOn }).failures.some(f => f.includes('--allow-meta-ads')));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: metaOn, allowMetaAds: true }).failures.some(f => f.includes('META_ADS_VLADIMIR_ACCESS_TOKEN')));
  const withToken = { ...READY_LIVE, secretNames: [...READY_LIVE.secretNames, 'META_ADS_VLADIMIR_ACCESS_TOKEN'] };
  assert.equal(evaluatePreflight({ live: withToken, desired: metaOn, allowMetaAds: true }).ok, true);
  const liveMeta = { ...withToken, bindings: [...withToken.bindings, { name: 'META_ADS_DRAIN_ENABLED', type: 'plain_text', text: 'true' }] };
  assert.ok(evaluatePreflight({ live: liveMeta, desired }).failures.some(f => f.includes('--allow-meta-ads-disable')));
  assert.equal(evaluatePreflight({ live: liveMeta, desired, allowMetaAdsDisable: true }).ok, true);
  const missingFlag = parseDeployConfig(GENERATED.replace('META_ADS_DRAIN_ENABLED = "false"', ''));
  assert.ok(evaluatePreflight({ live: READY_LIVE, desired: missingFlag }).failures.some(f => f.includes('explicitly set META_ADS_DRAIN_ENABLED')));
}

console.log('Telegram production preflight tests passed, including gated Meta CAPI enablement, required token and explicit rollback.');

{
  // TOML vars belong before service sections, so construct the actual shape.
  const config = (flag,target='vishar-meta-analytics') => parseDeployConfig(GENERATED
    .replace('META_ADS_DRAIN_ENABLED = "false"', 'META_ADS_DRAIN_ENABLED = "false"\nMARKETING_SPEND_SHARED_REFRESH_ENABLED = "'+flag+'"')
    .replace('[triggers]', '[[services]]\nbinding = "META_ANALYTICS_SERVICE"\nservice = "'+target+'"\n\n[triggers]'));
  const enabled = config('true'), disabled=config('false');
  assert.ok(evaluatePreflight({live:READY_LIVE,desired:enabled}).failures.some(f=>f.includes('--allow-marketing-spend')));
  assert.equal(evaluatePreflight({live:READY_LIVE,desired:enabled,allowMarketingSpend:true}).ok,true);
  assert.ok(evaluatePreflight({live:READY_LIVE,desired:config('true','wrong-worker'),allowMarketingSpend:true}).failures.some(f=>f.includes('wrong target')));
  const liveSpend={...READY_LIVE,bindings:[...READY_LIVE.bindings,
    {name:'MARKETING_SPEND_SHARED_REFRESH_ENABLED',type:'plain_text',text:'true'},
    {name:'META_ANALYTICS_SERVICE',type:'service',service:'vishar-meta-analytics'}]};
  assert.equal(evaluatePreflight({live:liveSpend,desired:enabled,allowMarketingSpend:true}).ok,true);
  assert.ok(evaluatePreflight({live:liveSpend,desired:disabled}).failures.some(f=>f.includes('--allow-marketing-spend-disable')));
  assert.equal(evaluatePreflight({live:liveSpend,desired:disabled,allowMarketingSpendDisable:true}).ok,true);
  assert.equal(evaluatePreflight({live:liveSpend,desired,allowMarketingSpendDisable:true}).ok,false);
}

{
  const flag = text => ({name:'MARKETING_SPEND_SHARED_REFRESH_ENABLED',type:'plain_text',text});
  const service = {name:'META_ANALYTICS_SERVICE',type:'service',service:'vishar-meta-analytics'};
  assert.equal(marketingSpendReleaseMode([]),'disabled-unbound');
  assert.equal(marketingSpendReleaseMode([flag('false')]),'disabled-unbound');
  assert.equal(marketingSpendReleaseMode([flag('false'),service]),'disabled-bound');
  assert.equal(marketingSpendReleaseMode([flag('true'),service]),'enabled');
  for(const bad of [[flag('true')],[service],[flag('maybe')],[flag('false'),{...service,service:'wrong'}],[flag('true'),flag('true'),service]]){
    assert.throws(()=>marketingSpendReleaseMode(bad));
  }
  const account='787a19ac4890ba7a114d44cabf085588';
  assert.equal(await readMarketingSpendReleaseMode('test-token',account,async()=>Response.json({success:true,result:{bindings:[flag('true'),service,{name:'CRM_TODAY_PULSE_ENABLED',type:'plain_text',text:'false'}]}})),'enabled');
  await assert.rejects(readMarketingSpendReleaseMode('test-token',account,async()=>new Response(null,{status:403})));
  await assert.rejects(readMarketingSpendReleaseMode('test-token','wrong-account',async()=>{throw Error('must not call');}));
  const config = (state,bound) => parseDeployConfig(GENERATED
    .replace('META_ADS_DRAIN_ENABLED = "false"','META_ADS_DRAIN_ENABLED = "false"\nMARKETING_SPEND_SHARED_REFRESH_ENABLED = "'+state+'"')
    .replace('[triggers]',bound?'[[services]]\nbinding = "META_ANALYTICS_SERVICE"\nservice = "vishar-meta-analytics"\n\n[triggers]':'[triggers]'));
  const active = {...READY_LIVE,bindings:[...READY_LIVE.bindings,flag('true'),service]};
  const paused = {...READY_LIVE,bindings:[...READY_LIVE.bindings,flag('false'),service]};
  const preserve = (live,desired,extra={})=>evaluatePreflight({live,desired,preserveMarketingSpend:true,...extra});
  assert.equal(preserve(READY_LIVE,config('false',false)).ok,true);
  assert.equal(preserve(active,config('true',true)).ok,true);
  assert.equal(preserve(paused,config('false',true)).ok,true);
  assert.equal(preserve(active,config('false',true)).ok,false);
  assert.equal(preserve(paused,config('true',true)).ok,false);
  assert.equal(preserve(READY_LIVE,config('true',true)).ok,false);
  assert.equal(preserve(active,config('true',true),{allowMarketingSpend:true}).ok,false);
  assert.equal(preserve(paused,config('false',false)).ok,false);
}
console.log('Marketing spend preservation checks passed.');

{
  const flag=text=>({name:'MARKETING_SPEND_OUTAGE_ALERTS_ENABLED',type:'plain_text',text});
  const receiver={name:'TATTOOAI_SERVICE',type:'service',service:'tattooai'};
  const refresh={name:'MARKETING_SPEND_SHARED_REFRESH_ENABLED',type:'plain_text',text:'true'};
  const meta={name:'META_ANALYTICS_SERVICE',type:'service',service:'vishar-meta-analytics'};
  assert.equal(marketingSpendOutageReleaseValue([]),'false');
  assert.equal(marketingSpendOutageReleaseValue([flag('false')]),'false');
  assert.equal(marketingSpendOutageReleaseValue([flag('true'),receiver]),'true');
  for(const bad of [[flag('true')],[flag('maybe')],[flag('false'),flag('false')],[flag('true'),{...receiver,service:'wrong'}]])assert.throws(()=>marketingSpendOutageReleaseValue(bad));
  assert.deepEqual(await readMarketingSpendReleaseState('test-token','787a19ac4890ba7a114d44cabf085588',async()=>Response.json({success:true,result:{bindings:[flag('true'),receiver,refresh,meta,{name:'CRM_TODAY_PULSE_ENABLED',type:'plain_text',text:'false'}]}})),{mode:'enabled',outage:'true',history:'false',todayPulse:'false'});
  const config=value=>parseDeployConfig(GENERATED
    .replace('META_ADS_DRAIN_ENABLED = "false"','META_ADS_DRAIN_ENABLED = "false"\nMARKETING_SPEND_SHARED_REFRESH_ENABLED = "true"\nMARKETING_SPEND_OUTAGE_ALERTS_ENABLED = "'+value+'"')
    .replace('[triggers]','[[services]]\nbinding = "META_ANALYTICS_SERVICE"\nservice = "vishar-meta-analytics"\n\n[[services]]\nbinding = "TATTOOAI_SERVICE"\nservice = "tattooai"\n\n[triggers]'));
  const live=flags=>({...READY_LIVE,bindings:[...READY_LIVE.bindings,refresh,meta,receiver,...flags]});
  const preserve=(state,desired)=>evaluatePreflight({live:state,desired,preserveMarketingSpend:true});
  assert.equal(preserve(live([]),config('false')).ok,true);
  assert.equal(preserve(live([]),config('true')).ok,false);
  assert.equal(preserve(live([flag('true')]),config('true')).ok,true);
  assert.equal(preserve(live([flag('true')]),config('false')).ok,false);
  assert.equal(preserve(live([flag('false')]),config('true')).ok,false);
  assert.equal(preserve(live([flag('false')]),config('false')).ok,true);
}
console.log('Marketing outage activation remains explicit and ordinary releases preserve the live switch.');

{
  const name='MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED';
  const flag=text=>({name,type:'plain_text',text});
  const spend={name:'MARKETING_SPEND_SHARED_REFRESH_ENABLED',type:'plain_text',text:'true'};
  const meta={name:'META_ANALYTICS_SERVICE',type:'service',service:'vishar-meta-analytics'};
  const live=flags=>({...READY_LIVE,bindings:[...READY_LIVE.bindings,spend,meta,...flags]});
  const config=value=>parseDeployConfig(GENERATED
    .replace('META_ADS_DRAIN_ENABLED = "false"','META_ADS_DRAIN_ENABLED = "false"\nMARKETING_SPEND_SHARED_REFRESH_ENABLED = "true"\n'+name+' = "'+value+'"')
    .replace('[triggers]','[[services]]\nbinding = "META_ANALYTICS_SERVICE"\nservice = "vishar-meta-analytics"\n\n[triggers]'));
  assert.equal(creativeObservationReleaseValue([]),'false');
  assert.equal(creativeObservationReleaseValue([flag('true'),meta]),'true');
  for(const bad of [[flag('true')],[flag('maybe')],[flag('false'),flag('false')],[flag('true'),{...meta,service:'wrong'}]])assert.throws(()=>creativeObservationReleaseValue(bad));
  const preserve=(state,desired)=>evaluatePreflight({live:state,desired,preserveMarketingSpend:true});
  assert.equal(preserve(live([]),config('false')).ok,true);
  assert.equal(preserve(live([flag('true')]),config('true')).ok,true);
  assert.equal(preserve(live([flag('false')]),config('true')).ok,false);
  assert.equal(preserve(live([flag('true')]),config('false')).ok,false);
  assert.equal(preserve(live([flag('true'),flag('true')]),config('true')).ok,false);
  const pilotName='MARKETING_CREATIVE_OBSERVATION_PILOT_AT';
  const pilot={name:pilotName,type:'plain_text',text:'1796432700000'};
  const noPilot=config('false');
  const pinned={...noPilot,vars:{...noPilot.vars,[pilotName]:pilot.text},replaceableBindings:[...noPilot.replaceableBindings,pilotName]};
  assert.equal(preserve(live([flag('false')]),pinned).ok,false);
  assert.ok(preserve(live([flag('false')]),pinned).failures.some(f=>f.includes('must not set a creative observation pilot')));
  assert.ok(preserve(live([flag('false'),pilot]),noPilot).failures.some(f=>f.includes('REMOVE live binding '+pilotName)));
  assert.equal(preserve(live([flag('false'),pilot]),pinned).ok,false);
  assert.equal(evaluatePreflight({live:live([flag('true')]),desired:config('true'),allowMarketingSpend:true}).ok,false);
  assert.deepEqual(await readMarketingSpendReleaseState('test-token','787a19ac4890ba7a114d44cabf085588',async()=>Response.json({success:true,result:{bindings:[spend,meta,flag('true'),{name:'CRM_TODAY_PULSE_ENABLED',type:'plain_text',text:'false'}]}})),{mode:'enabled',outage:'false',history:'true',todayPulse:'false'});
  console.log('Creative observation release preserves verified enabled/disabled state; unauthorized transitions rejected');
}

{
  const flag={name:'CRM_TODAY_PULSE_ENABLED',type:'plain_text',text:'true'};
  const current={...READY_LIVE,todayActiveValue:'true',bindings:[...READY_LIVE.bindings,flag]};
  const desiredBase=parseDeployConfig(GENERATED);
  const proposed={...desiredBase,vars:{...desiredBase.vars,CRM_TODAY_PULSE_ENABLED:'true',TELEGRAM_LINKING_ENABLED:'true'}};
  const hasTodayFailure=(live,desired)=>evaluatePreflight({live,desired,preserveMarketingSpend:true}).failures.some(x=>x.includes('Telegram Today'));
  assert.equal(hasTodayFailure(current,proposed),false);
  assert.equal(hasTodayFailure(current,desiredBase),true);
  assert.equal(hasTodayFailure({...current,todayActiveValue:'false'},proposed),true);
  assert.equal(hasTodayFailure({...current,todayActiveValue:'false',bindings:READY_LIVE.bindings},proposed),true);
}
