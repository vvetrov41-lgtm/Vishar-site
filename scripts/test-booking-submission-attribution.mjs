// Submission attribution regression: both form versions use the same function.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const booking=readFileSync(new URL('../booking/index.html',import.meta.url),'utf8');
const block=booking.slice(booking.indexOf('    function attribution() {'),booking.indexOf('    function syncPreferredContactRequirement()'));
assert.ok(block.startsWith('    function attribution()'));
function run({analytics='denied',touch=null,href='https://vishartattoo.com/booking/?utm_source=ig&utm_campaign=winter&fbclid=SECRET&oppref=PRIVATE&email=private%40example.com#token',referrer='https://example.org/private/abc?fbclid=OTHER#secret'}={}) {
 const loc=new URL(href);
 const window={location:loc,VisharAttribution:{read:()=>touch}};
 const context={window,document:{referrer},URL,URLSearchParams,storedConsent:()=>analytics,GENERIC_CONSENT_KEY:'vishar-cookie-consent'};
 vm.runInNewContext(block+'\nthis.result=attribution();',context);
 return context.result;
}
const denied=run();
assert.equal(denied.landingPage,'https://vishartattoo.com/booking/');
assert.equal(denied.referrer,'');
assert.equal(denied.utmSource,'');
assert.equal(denied.utmCampaign,'');
assert.equal(denied.touches,null);
const old=run({analytics:'granted'});
assert.equal(old.utmSource,'','analytics-only grant does not allow linked source analytics');
const touch={first:{kind:'utm'},last:{kind:'utm'}};
const granted=run({analytics:'granted',touch});
assert.equal(granted.landingPage,'https://vishartattoo.com/booking/');
assert.equal(granted.referrer,'https://example.org');
assert.equal(granted.utmSource,'ig');
assert.equal(granted.utmCampaign,'winter');
assert.equal(granted.touches,touch);
const revoked=run({analytics:'denied',touch});
assert.equal(revoked.touches,null);
assert.equal(revoked.utmSource,'');
for(const value of [denied,old,granted,revoked]) assert.doesNotMatch(JSON.stringify(value),/fbclid|SECRET|OTHER|oppref|PRIVATE|private|token/i);
assert.equal(run({analytics:'granted',touch,referrer:'javascript:alert(1)'}).referrer,'');
assert.equal(run({analytics:'granted',touch,href:'https://booking.vishartattoo.com/?utm_source=a%40b.com&utm_medium=paid'}).utmSource,'');
assert.equal(run({analytics:'granted',touch,href:'https://booking.vishartattoo.com/?utm_source=ig'}).landingPage,'https://booking.vishartattoo.com/');
console.log('Submission attribution privacy regression passed.');
