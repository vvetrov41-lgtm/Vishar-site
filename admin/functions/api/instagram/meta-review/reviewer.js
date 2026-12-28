// Deliberately unmounted policy in phase 1: no account, auth, Graph or storage
// connection. A future separately reviewed rollout must replace this gate,
// never enable it through a browser or an environment variable alone.
export function onRequest() {
  return new Response(JSON.stringify({ ok: false, error: 'review_not_available' }), {
    status: 404,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}
