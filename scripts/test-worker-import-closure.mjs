import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  changedWorkerImportClosurePaths,
  collectWorkerImportClosure,
  localImportSpecifiers,
} from './verify-worker-import-closure.mjs';

const imports = localImportSpecifiers(`
  import { a } from './lib/a.js';
  export { b } from './lib/b.js';
  export * from './lib/c.js';
  import './lib/side-effect.js';
  const dynamic = import('./lib/dynamic.js');
  const legacy = require('./lib/legacy.js');
  import external from 'external-package';
`);
assert.deepEqual(imports, [
  './lib/a.js',
  './lib/b.js',
  './lib/c.js',
  './lib/dynamic.js',
  './lib/legacy.js',
  './lib/side-effect.js',
]);

const base = {
  'workers/telegram-drain-worker.js': "import './lib/a.js';\nimport './routes/action.js';\n",
  'workers/lib/a.js': "import './b.js';\n",
  'workers/lib/b.js': 'export const value = 1;\n',
  'workers/routes/action.js': 'export const action = true;\n',
  'workers/gmail-production.js': 'export const gmail = 1;\n',
};
const head = {
  ...base,
  'workers/gmail-production.js': 'export const gmail = 2;\n',
};
const sources = { base, head };
const readAtRef = (ref, file) => sources[ref]?.[file] ?? null;

assert.deepEqual(
  collectWorkerImportClosure('workers/telegram-drain-worker.js', (file) => base[file] ?? null),
  [
    'workers/lib/a.js',
    'workers/lib/b.js',
    'workers/routes/action.js',
    'workers/telegram-drain-worker.js',
  ],
);
assert.deepEqual(
  changedWorkerImportClosurePaths('base', 'head', 'workers/telegram-drain-worker.js', readAtRef),
  [],
  'an unrelated Gmail Worker change must not look like scheduler drift',
);

head['workers/lib/b.js'] = 'export const value = 2;\n';
assert.deepEqual(
  changedWorkerImportClosurePaths('base', 'head', 'workers/telegram-drain-worker.js', readAtRef),
  ['workers/lib/b.js'],
  'a transitive scheduler dependency change must fail closed',
);

assert.throws(
  () => collectWorkerImportClosure('workers/telegram-drain-worker.js', (file) => ({
    'workers/telegram-drain-worker.js': "import '../../outside.js';\n",
  }[file] ?? null)),
  /worker_import_outside_boundary/,
);

// The tracked template's base Worker is replaced by the generator for production.
const prod='workers/telegram-production-scheduler.js';
const oldProd={...base,[prod]:"import './telegram-drain-worker.js';\nimport './lib/pilot.js';\n",'workers/lib/pilot.js':'export const slot = 1;\n'};
const newProd={...oldProd,'workers/lib/pilot.js':'export const slot = 2;\n'};
const readProd=(ref,file)=>(ref==='base'?oldProd:newProd)[file]??null;
assert.deepEqual(changedWorkerImportClosurePaths('base','head','workers/telegram-drain-worker.js',readProd),[]);
assert.deepEqual(changedWorkerImportClosurePaths('base','head',prod,readProd),['workers/lib/pilot.js']);
newProd['workers/lib/pilot.js']=oldProd['workers/lib/pilot.js'];
newProd[prod]=oldProd[prod]+'// changed production entrypoint\n';
assert.deepEqual(changedWorkerImportClosurePaths('base','head',prod,readProd),[prod]);
const release=readFileSync(new URL('../.github/workflows/backend-auth-scheduler-release.yml',import.meta.url),'utf8');
const generator=readFileSync(new URL('./generate-telegram-production-deploy-config.mjs',import.meta.url),'utf8');
assert.ok(generator.includes("'workers/telegram-production-scheduler.js'"));
assert.ok(release.includes("assertWorkerImportClosureUnchanged(state.source_sha, process.env.APPROVED_SHA, 'workers/telegram-production-scheduler.js')"));
console.log('Worker import closure verifier tests passed.');
