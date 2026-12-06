import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const source=readFileSync('.github/workflows/creative-observation-readonly-authorization.yml','utf8');
const core=source.split('// BEGIN AUTHORIZATION CORE\n')[1].split('// END AUTHORIZATION CORE')[0];
const verify=new Function(core+'\nreturn verify;')();
const prefix='https://api.cloudflare.com/client/v4';
const root=prefix+'/accounts/787a19ac4890ba7a114d44cabf085588/workers/scripts/';
const uuid='11111111-1111-4111-8111-111111111111';
const id='a'.repeat(32);
const digest=value=>createHash('sha256').update(value).digest('hex');
const expected=[prefix+'/user/tokens/verify',
  ...[['vishar-telegram-drain-production',['/settings','/secrets','/schedules','/subdomain','/tails']],
    ['vishar-meta-analytics',['/settings','/versions']],['tattooai',['/settings','/versions']]]
  .flatMap(([worker,paths])=>[...paths,'/deployments','/versions/'+uuid].map(path=>root+worker+path))];
const token='example-observer-credential';
const env={CREATIVE_OBSERVATION_READ_TOKEN:token};
const body=(url)=>{
  if(url.endsWith('/verify'))return {id,status:'active'};
  if(url.endsWith('/deployments'))return {deployments:[{versions:[{percentage:100,version_id:uuid}]}]};
  if(url.endsWith('/versions/'+uuid))return {id:uuid};
  return {};
};
function fixture(change=()=>null){
  const calls=[],output=[];
  const fetchImpl=async(url,init)=>{
    calls.push(url);
    assert.equal(url,expected[calls.length-1]);
    assert.equal(init.method,'GET');
    assert.equal(init.redirect,'error');
    assert.deepEqual(init.headers,{Authorization:'Bearer '+token,Accept:'application/json'});
    assert.equal(init.body,undefined);
    const override=change(url);
    if(override instanceof Error)throw override;
    return override??{ok:true,json:async()=>({success:true,result:body(url)})};
  };
  return {calls,output,run:(e=env)=>verify({fetchImpl,env:e,timeout:()=>undefined,digest,emit:line=>output.push(line)})};
}
const good=fixture();
await good.run();
assert.deepEqual(good.calls,expected);
assert.deepEqual(good.output,['Authorization metadata GETs passed; token ID SHA-256: '+digest(id)]);
assert.ok(!good.output.join().includes(token));
for(const [name,change] of [
  ['disabled',url=>url.endsWith('/verify')?{ok:true,json:async()=>({success:true,result:{id,status:'disabled'}})}:null],
  ['denied',url=>url.endsWith('/schedules')?{ok:false}:null],
  ['invalid envelope',url=>url.endsWith('/tails')?{ok:true,json:async()=>({success:false,result:{}})}:null],
  ['network',url=>url.endsWith('/settings')?new Error('synthetic response detail'):null],
  ['redirect',url=>url.endsWith('/settings')?new Error('redirect refused'):null],
  ['malformed version',url=>url.endsWith('/deployments')?{ok:true,json:async()=>({success:true,result:{deployments:[{versions:[{percentage:100,version_id:'../../evil'}]}]}})}:null],
  ['version mismatch',url=>url.endsWith('/versions/'+uuid)?{ok:true,json:async()=>({success:true,result:{id:'wrong'}})}:null],
  ['split deployment',url=>url.endsWith('/deployments')?{ok:true,json:async()=>({success:true,result:{deployments:[{versions:[{percentage:50,version_id:uuid}]}]}})}:null],
]){
  const f=fixture(change);await assert.rejects(f.run(),name);assert.deepEqual(f.output,[],name);
}
const absent=fixture();await assert.rejects(absent.run({}));assert.equal(absent.calls.length,0);
const offline=source.split('  offline:\n')[1].split('  authorize:\n')[0];
const live=source.split('  authorize:\n')[1];
assert.ok(!/secrets\.|environment:/.test(offline));
assert.match(live,/github\.event_name == 'push' && github\.ref == 'refs\/heads\/agent\/platform-telegram-self-service' && github\.actor == github\.repository_owner/);
assert.match(live,/environment: creative-observation-readonly/);
assert.match(live,/needs: offline/);
assert.match(live,/\[ "\$actual" = "\$GITHUB_SHA" \]/);
assert.equal((source.match(/secrets\.[A-Z_]+/g)||[]).join(','),'secrets.CREATIVE_OBSERVATION_READ_TOKEN');
assert.ok(!/uses:|upload-artifact|wrangler|curl |CRM_PRODUCTION/.test(live));
assert.ok(!/^\s*(schedule|workflow_run|pull_request_target|workflow_dispatch):/m.test(source));
assert.match(source,/push:\s*\n\s*branches:\s*\n\s*- agent\/platform-telegram-self-service\s*\n\s*paths:\s*\n\s*- '\.github\/workflows\/creative-observation-readonly-authorization\.yml'/);
console.log('Creative observation authorization boundary tests passed (synthetic; no credentials or network).');
