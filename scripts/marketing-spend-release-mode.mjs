// Ordinary releases preserve the existing production state. Only a separately
// authorized activation or rollback may change it. No credential values leave
// the Cloudflare control plane.
export function marketingSpendReleaseMode(bindings) {
  if (!Array.isArray(bindings)) throw new Error('Marketing spend live bindings unavailable');
  const flags = bindings.filter(b => b.name === 'MARKETING_SPEND_SHARED_REFRESH_ENABLED');
  const services = bindings.filter(b => b.name === 'META_ANALYTICS_SERVICE');
  if (flags.length > 1 || services.length > 1) throw new Error('Duplicate marketing spend live binding');
  const flag = flags[0], service = services[0];
  if (flag && (flag.type !== 'plain_text' || !['true','false'].includes(flag.text))) {
    throw new Error('Invalid marketing spend live flag');
  }
  if (service && (service.type !== 'service' || service.service !== 'vishar-meta-analytics')) {
    throw new Error('Invalid marketing spend live service');
  }
  if (flag?.text === 'true') {
    if (!service) throw new Error('Active marketing spend service missing');
    return 'enabled';
  }
  if (service && !flag) throw new Error('Marketing spend service without explicit live state');
  return service ? 'disabled-bound' : 'disabled-unbound';
}

export function marketingSpendOutageReleaseValue(bindings) {
  if (!Array.isArray(bindings)) throw new Error('Marketing spend live bindings unavailable');
  const flags=bindings.filter(b=>b.name==='MARKETING_SPEND_OUTAGE_ALERTS_ENABLED');
  if(flags.length>1)throw new Error('Duplicate marketing outage live flag');
  const flag=flags[0];
  if(flag&&(flag.type!=='plain_text'||!['true','false'].includes(flag.text)))throw new Error('Invalid marketing outage live flag');
  if(flag?.text==='true'){
    const receivers=bindings.filter(b=>b.name==='TATTOOAI_SERVICE');
    if(receivers.length!==1||receivers[0].type!=='service'||receivers[0].service!=='tattooai')throw new Error('Invalid marketing outage receiver binding');
  }
  return flag?.text??'false';
}

// History uses the same service binding but has an independent switch.
// Missing means disabled before the first release, never implicitly enabled.
export function creativeObservationReleaseValue(bindings) {
  if (!Array.isArray(bindings)) throw new Error('Creative observation live bindings unavailable');
  const flags=bindings.filter(b=>b.name==='MARKETING_CREATIVE_OBSERVATION_SHARED_REFRESH_ENABLED');
  if(flags.length>1)throw new Error('Duplicate creative observation live flag');
  const flag=flags[0];
  if(flag&&(flag.type!=='plain_text'||!['true','false'].includes(flag.text)))throw new Error('Invalid creative observation live flag');
  if(flag?.text==='true'){
    const services=bindings.filter(b=>b.name==='META_ANALYTICS_SERVICE');
    if(services.length!==1||services[0].type!=='service'||services[0].service!=='vishar-meta-analytics')throw new Error('Invalid creative observation service');
  }
  return flag?.text??'false';
}

export async function readMarketingSpendReleaseState(token, accountId, fetchImpl=fetch) {
  if (!token || accountId !== '787a19ac4890ba7a114d44cabf085588') throw new Error('Production marketing release credentials unavailable');
  const response = await fetchImpl('https://api.cloudflare.com/client/v4/accounts/'+accountId+'/workers/scripts/vishar-telegram-drain-production/settings', {
    headers: {authorization: 'Bearer '+token}, redirect:'error',signal:AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('Marketing spend live state request failed');
  const data = await response.json();
  if (data?.success !== true) throw new Error('Marketing spend live state unavailable');
  const bindings=data.result?.bindings;
  return {mode:marketingSpendReleaseMode(bindings),outage:marketingSpendOutageReleaseValue(bindings),history:creativeObservationReleaseValue(bindings)};
}

export async function readMarketingSpendReleaseMode(token,accountId,fetchImpl=fetch){
  return (await readMarketingSpendReleaseState(token,accountId,fetchImpl)).mode;
}
