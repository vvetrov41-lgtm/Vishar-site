import { installConsentBridge } from './measurement-consent-bridge.mjs';
installConsentBridge(window,()=>new SharedWorker('/assets/js/measurement-consent/measurement-consent-worker-entry.js',{type:'module',name:'vishar-consent-v1'}).port);
