import { constants, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const VERSION = '4.153.0';
const PROJECT = 'vishar-crm-internal';
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SHA = /^[0-9a-f]{40}$/;
const reject = () => { throw new Error('Invalid internal Pages upload receipt'); };
export function parseInternalPagesUpload(text, expectedCommit, exitCode) {
  if (exitCode !== 0 || typeof expectedCommit !== 'string' || !SHA.test(expectedCommit)
    || /^0+$/.test(expectedCommit) || typeof text !== 'string'
    || text.length > 16384 || Buffer.byteLength(text) > 16384 || !text.endsWith('\n')) reject();
  const lines = text.slice(0, -1).split('\n');
  const types = ['wrangler-session','pages-deploy','pages-deploy-detailed'];
  if (lines.length !== types.length) reject();
  const [session, short, detailed] = lines.map((line, index) => {
    if (!line || Buffer.byteLength(line) > 4096) reject();
    let row;
    try { row = JSON.parse(line); } catch { reject(); }
    if (!row || Array.isArray(row) || JSON.stringify(row) !== line || row.type !== types[index] || row.version !== 1) reject();
    return row;
  });
  const expectedArgs = ['pages','deploy','dist','--project-name',PROJECT,'--branch','production','--commit-hash',expectedCommit,'--commit-dirty=false'];
  if (session.wrangler_version !== VERSION || !Array.isArray(session.command_line_args)
    || session.command_line_args.length !== expectedArgs.length
    || expectedArgs.some((arg, i) => session.command_line_args[i] !== arg)) reject();
  if (short.pages_project !== PROJECT || detailed.pages_project !== PROJECT
    || typeof short.deployment_id !== 'string' || !ID.test(short.deployment_id)
    || short.deployment_id === '00000000-0000-0000-0000-000000000000'
    || short.deployment_id !== detailed.deployment_id
    || detailed.environment !== 'production' || detailed.production_branch !== 'production'
    || detailed.deployment_trigger?.metadata?.commit_hash !== expectedCommit) reject();
  return Object.freeze({ deploymentId:short.deployment_id, project:PROJECT, environment:'production', commit:expectedCommit });
}

function cli(path, sha) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 16384) reject();
    const bytes = Buffer.alloc(16385);
    let size = 0;
    while (size < bytes.length) {
      const count = readSync(fd, bytes, size, bytes.length - size, null);
      if (count === 0) break;
      size += count;
    }
    if (size !== stat.size) reject();
    console.log(parseInternalPagesUpload(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)), sha, 0).deploymentId);
  } finally {
    closeSync(fd);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) reject();
    cli(process.argv[2], process.argv[3]);
  } catch {
    console.error('Cannot read a verified same-run internal Pages upload receipt.');
    process.exitCode = 1;
  }
}
