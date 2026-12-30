// postgrest-js reports a failed read as the response body alone and keeps the
// HTTP status off the error. A 401 or 403 answered in plain text ("service
// unavailable" from a proxy) would then read as an outage, and data the person
// may no longer see would stay on screen. This puts the status into the error.

export function withRefusalStatus(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    if (response.status !== 401 && response.status !== 403) return response;
    if (!new URL(input instanceof Request ? input.url : String(input)).pathname.startsWith('/rest/v1/')) return response;
    // A body cut off half way does not make the refusal a network failure.
    const text = await response.text().catch(() => '');
    let body: unknown;
    try { body = JSON.parse(text); } catch { body = null; }
    const error = body !== null && typeof body === 'object' && !Array.isArray(body) ? body : { message: text };
    const headers = new Headers(response.headers);
    for (const name of ['content-length', 'content-encoding']) headers.delete(name);
    headers.set('content-type', 'application/json');
    return new Response(JSON.stringify({ ...error, status: response.status }), {
      status: response.status, statusText: response.statusText, headers,
    });
  };
}
