// Read-only transport for a server-verified Gmail mailbox. No runtime wiring.
// The caller must resolve mailbox ownership and bind the OAuth token/checkpoint.
const HISTORY_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/history';
const MAX_BYTES = 1024 * 1024;
const MAX_RESULTS = 50;
const TIMEOUT_MS = 5000;
const error = (code, status) => Object.assign(new Error(code), status === undefined ? {} : {status});

function checkpointQuery(checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object' ||
      typeof checkpoint.start !== 'string' || !/^[1-9][0-9]{0,39}$/.test(checkpoint.start) ||
      !(checkpoint.page === null || (typeof checkpoint.page === 'string' &&
        checkpoint.page.length > 0 && checkpoint.page.length <= 4096 &&
        !/[\x00-\x20\x7f]/.test(checkpoint.page)))) throw error('gmail_history_invalid_checkpoint');
  const query = new URLSearchParams({startHistoryId:checkpoint.start,
    maxResults:String(MAX_RESULTS), historyTypes:'messageAdded'});
  if (checkpoint.page !== null) query.set('pageToken',checkpoint.page);
  return query;
}

export async function readBoundedJson(response, maxBytes = MAX_BYTES) {
  const reader = response.body?.getReader();
  if (!reader) throw error('gmail_history_invalid_response');
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let bytes = 0;
  let body = '';
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw error('gmail_history_response_too_large');
      body += decoder.decode(value,{stream:true});
    }
    body += decoder.decode();
    const result = JSON.parse(body);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw error('gmail_history_invalid_response');
    return result;
  } catch (cause) {
    try { void reader.cancel().catch(() => {}); } catch { /* already closed */ }
    if (cause?.message === 'gmail_history_response_too_large') throw error('gmail_history_response_too_large');
    throw error('gmail_history_invalid_response');
  } finally {
    reader.releaseLock();
  }
}

export async function readGmailHistoryPage(accessToken, checkpoint, fetchImpl = fetch) {
  const query = checkpointQuery(checkpoint);
  if (typeof accessToken !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(accessToken))
    throw error('gmail_history_invalid_token');
  let response;
  try {
    response = await fetchImpl(`${HISTORY_URL}?${query}`, {
      method:'GET', headers:{authorization:`Bearer ${accessToken}`,accept:'application/json'},
      redirect:'manual', signal:AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch { throw error('gmail_history_provider_unavailable'); }
  if (response.status !== 200) {
    try { void response.body?.cancel().catch(() => {}); } catch { /* no provider body in errors */ }
    throw error('gmail_history_provider_failed',response.status);
  }
  return readBoundedJson(response);
}
