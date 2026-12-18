// Isolated document; never inherit the public site's general framing policy.
export function onRequest({request}) {
 const url=new URL(request.url);
 if(url.origin!=='https://vishartattoo.com'||url.pathname!=='/api/measurement-consent-bridge'||url.search||request.method!=='GET')return new Response(null,{status:404});
 return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><title>Consent preferences</title><script type="module" src="/assets/js/measurement-consent/measurement-consent-bridge-entry.js"></script></html>',{headers:{
  'Content-Type':'text/html; charset=utf-8',
  'Cache-Control':'private, no-store',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; worker-src 'self'; frame-ancestors https://booking.vishartattoo.com; base-uri 'none'; form-action 'none'",
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'X-Robots-Tag':'noindex, nofollow',
  'Permissions-Policy':'geolocation=(), microphone=(), camera=()'
 }});
}
