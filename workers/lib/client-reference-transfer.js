// Unmounted server-only reference transfer orchestration.
// Ports must be bound to a trusted authenticated actor, narrow private SQL
// operations and the private Storage service. No caller path, URL, digest or
// Storage credential crosses the public request boundary.
import { MAX_FILE_BYTES, sniffImageType } from './validation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const EXT = Object.freeze({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'});
const SOURCE = 'communication-media', TARGET = 'crm-files';
const result = (state) => ({ state });

async function readImage(response, extension) {
  if (!response?.ok || !response.body) return null;
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_FILE_BYTES) {
    await response.body.cancel().catch(() => {});
    return null;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_FILE_BYTES) { await reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset += chunk.byteLength; }
  const mime = sniffImageType(bytes);
  if (!mime || EXT[mime] !== extension ||
      response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) return null;
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    b=>b.toString(16).padStart(2,'0')).join('');
  return { bytes, mime, size, digest };
}
function paths(row,req) {
  const ext = row.sourcePath?.split('.').pop();
  if (!UUID.test(row.generation ?? '') || !Object.values(EXT).includes(ext) ||
      row.sourcePath !== 'artists/'+req.artistId+'/messages/'+req.messageId+'.'+ext ||
      row.targetPath !== 'artists/'+req.artistId+'/clients/'+req.clientId+'/references/'+row.generation+'.'+ext) return null;
  return ext;
}
function admitted(row) {
  return UUID.test(row?.attempt ?? '') && HEX.test(row.digest ?? '') &&
    Number.isInteger(row.size) && row.size > 0 && row.size <= MAX_FILE_BYTES && !!EXT[row.mime];
}
function sameIdentity(a,b) {
  return a && b && UUID.test(a.id ?? '') && typeof a.version === 'string' && a.version.length > 0 &&
    a.id === b.id && a.version === b.version;
}

// A retry of an admitted attempt only reconciles; it never issues a new PUT.
// If admission committed but its response was lost before upload, retain pending
// until authorized explicit cancellation/retry with a new request/generation.
export async function transferClientReference(req, {db,storage}) {
  if (!req || !['artistId','clientId','messageId','requestKey'].every(k=>UUID.test(req[k] ?? '')) ||
      Object.keys(req).some(k=>!['artistId','clientId','messageId','requestKey'].includes(k))) return result('invalid');
  let row;
  try {
    row = await db.prepare(req);
    if (!row) return result('denied');
    const ext = paths(row,req);
    if (row.state === 'ready') {
      const referenceId = row.generation;
      const readable = ext && await readClientReference(
        {artistId:req.artistId,clientId:req.clientId,referenceId}, {db,storage});
      return readable ? {state:'ready',referenceId} : result('pending');
    }
    if (row.state === 'cancelled') return result('cancelled');
    if (row.state !== 'pending' || !ext) return result('pending');
    if (!row.attempt) {
      const source = await readImage(await storage.read(SOURCE,row.sourcePath),ext);
      if (!source) return result('source_invalid');
      const next = await db.admit(row.generation,{digest:source.digest,size:source.size,mime:source.mime});
      if (!next) return result('pending');
      if (next.generation !== row.generation || paths(next,req)!==ext || !admitted(next) ||
          next.digest!==source.digest || next.size!==source.size || next.mime!==source.mime) return result('pending');
      row=next;
      // Only the invocation holding the new, durably committed receipt may
      // issue this non-upsert write. Even if the response is lost, reconcile.
      if (row.admittedNow === true) {
        try { await storage.upload(TARGET,row.targetPath,source.bytes,source.mime,{upsert:false}); }
        catch { /* outcome uncertain, do not retry write or delete */ }
      }
    }
    if (!admitted(row)) return result('pending');
    const before = await db.objectIdentity(row.generation,row.attempt);
    if (!before) return result('pending');
    const copy = await readImage(await storage.read(TARGET,row.targetPath),ext);
    if (!copy || copy.digest!==row.digest || copy.size!==row.size || copy.mime!==row.mime) return result('pending');
    const after = await db.objectIdentity(row.generation,row.attempt);
    if (!sameIdentity(before,after)) return result('pending');
    const state = await db.finish(row.generation,row.attempt,{digest:copy.digest,size:copy.size,mime:copy.mime,objectId:after.id,objectVersion:after.version});
    return state==='ready' ? {state:'ready',referenceId:row.generation} : result(['cancelled','denied'].includes(state)?state:'pending');
  } catch {
    // Avoid leaking internal paths, credentials or ambiguous delivery outcome.
    return result('pending');
  }
}

// Read through the same trusted, actor-bound DB port; a ready manifest alone
// is insufficient. No source visibility dependency, reusable URL or cache.
export async function readClientReference(req,{db,storage}) {
  if (!req || !['artistId','clientId','referenceId'].every(k=>UUID.test(req[k]??'')) ||
      Object.keys(req).some(k=>!['artistId','clientId','referenceId'].includes(k))) return null;
  try {
    const row=await db.readyReference(req);
    if (!row || row.generation!==req.referenceId || !admitted(row)) return null;
    const ext=EXT[row.mime];
    if (row.targetPath!=='artists/'+req.artistId+'/clients/'+req.clientId+'/references/'+req.referenceId+'.'+ext ||
        !sameIdentity(row.object,row.object)) return null;
    const image=await readImage(await storage.read(TARGET,row.targetPath),ext);
    if (!image || image.digest!==row.digest || image.size!==row.size || image.mime!==row.mime) return null;
    // Recheck current scope, manifest and exact object identity after read.
    const after=await db.readyReference(req);
    if (!after || after.generation!==row.generation || after.attempt!==row.attempt ||
        after.targetPath!==row.targetPath || after.digest!==row.digest ||
        after.size!==row.size || after.mime!==row.mime || !sameIdentity(row.object,after.object)) return null;
    return {bytes:image.bytes,mime:image.mime};
  } catch { return null; }
}
