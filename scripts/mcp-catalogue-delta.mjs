// Reviewed MCP catalogue deltas for the reusable catalogue rollout route.
// Offline only: no network, credentials or Cloudflare API on import or run.
//
// Every production catalogue change released through
// .github/workflows/mcp-production-catalogue-rollout.yml must be an entry here,
// named by the reviewed manifest .release/mcp-catalogue-rollout.json. An entry
// states exactly which tool definitions may change and how; every other
// definition, the tool count and the order must stay byte-identical.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
export const MANIFEST = '.release/mcp-catalogue-rollout.json';
export const WORKER = 'vishar-mcp-production';

// PR #1588: email becomes optional for operator intake and privacy
// acknowledgement stops being required. Description, top-level required and
// client.required are the only fields that may change on these two tools.
const SCOPED_OPTIONAL_EMAIL_CONTRACTS = new Map([
  ['crm_create_manual_enquiry', {
    description: 'Email is optional when phone or instagram is supplied; do not invent placeholder emails. Omit privacy_acknowledged or set it to false by default. Set it to true only if the client already explicitly accepted the privacy notice and that acceptance is documented; never infer or invent consent and do not prompt for separate consent. Generate one UUID request_id and reuse it only for an identical retry.',
    required: ['request_id', 'client', 'enquiry'],
    clientRequired: ['full_name'],
  }],
  ['crm_create_enquiry_from_communication', {
    description: 'Uses the normal manual intake rules. Email is optional when phone, Instagram, or the linked conversation/client provides a contact route; do not invent placeholder emails. Omit privacy_acknowledged or set it to false by default. Set it to true only if the client already explicitly accepted the privacy notice and that acceptance is documented; never infer or invent consent and do not prompt for separate consent. Generate one UUID request_id and reuse it only for an identical retry.',
    required: ['conversation_id', 'request_id', 'client', 'enquiry'],
    clientRequired: ['full_name'],
  }],
]);

function withoutScopedFields(tool) {
  const schema = tool.inputSchema ?? {};
  const properties = schema.properties ?? {};
  const client = properties.client ?? {};
  const { required: _clientRequired, ...clientRest } = client;
  const { required: _required, ...schemaRest } = schema;
  const { description: _description, inputSchema: _inputSchema, ...toolRest } = tool;
  return { ...toolRest, inputSchema: { ...schemaRest, properties: { ...properties, client: clientRest } } };
}

function scopedOptionalEmail(before, after) {
  const contract = SCOPED_OPTIONAL_EMAIL_CONTRACTS.get(before.name);
  if (!contract) return false;
  return before.name === after.name
    && isDeepStrictEqual(withoutScopedFields(before), withoutScopedFields(after))
    && after.description === contract.description
    && isDeepStrictEqual(after.inputSchema?.required, contract.required)
    && isDeepStrictEqual(after.inputSchema?.properties?.client?.required, contract.clientRequired)
    // The previous definition must still be the stricter contract.
    && before.inputSchema?.required?.includes('privacy_acknowledged')
    && before.inputSchema?.properties?.client?.required?.includes('email');
}

export const DELTAS = new Map([
  ['scoped-optional-email-intake', {
    // Production migrations the candidate depends on; checked read-only.
    requiredMigrations: ['20261212213013'],
    changed: [...SCOPED_OPTIONAL_EMAIL_CONTRACTS.keys()],
    verifyChanged: scopedOptionalEmail,
  }],
  ['private-image-read', {
    requiredMigrations: ['20261223084100','20261225120000','20261227100500'],
    additive: true,
    imageMaxBytes: 1048576,
    previousActionVersion: '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8',
    previousRuntime: 'ef59770019c97de83f341c3885ba3d1e61cd7c5e',
    previousMcpVersion: '042f0ea7-fd8d-4465-9215-8b1623ccd84e',
  }],
  ['auth-lookup-status', {
    requiredMigrations: ['20261223084100', '20261225120000', '20261227100500'],
    preserveCatalogue: true,
    imageMaxBytes: 1048576,
    previousActionVersion: '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8',
    previousActionSource: 'ef59770019c97de83f341c3885ba3d1e61cd7c5e',
    previousMcpVersion: 'd5b9e1c2-0b0f-446c-81fe-ea4b8496cd4a',
    previousRuntime: '417d8dd368cd1c5d16e59646e068c0c84ba00335',
    reviewedServerBlob: '9f2e063dfa6eea86f0c4c6ad36edeb8003816f35',
  }],
  // #1776: the reviewed image preview code, deployed switched off.
  ['photo-preview-dormant', {
    requiredMigrations: ['20261223084100', '20261225120000', '20261227100500'],
    preserveCatalogue: true,
    toolCount: 224,
    imageMaxBytes: 1048576,
    previousActionVersion: '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8',
    previousActionSource: 'ef59770019c97de83f341c3885ba3d1e61cd7c5e',
    previousMcpVersion: '4a8698e7-b691-426c-9ee4-48046823da19',
    previousRuntime: 'f2f12b328dd4c13f2b9c464d9302c103ceb86fbd',
    // Every file that may differ in the compiled inputs, exactly as reviewed
    // at fb8ae8ae14390ca8bd255c25c988eac3818c9ed7: path, mode, blob.
    overlay: [
      ['.github/workflows/mcp-plugin-migration-validation.yml', '100644', '45cbce18607e37b005d52f52e06da1a0cbcdaf5c'],
      ['THIRD_PARTY_NOTICES.md', '100644', '0fa8f6f00f835ba8ff90d659ed7eb4e711630cb2'],
      ['package-lock.json', '100644', 'a01ee58e4fa1e998786938988dccff78d8db3fc7'],
      ['package.json', '100644', '200bfa377338d16a08f71dd1a6238b704e477cda'],
      ['scripts/test-mcp-image-preview.mjs', '100644', '1b617848b08bfed97866c3295d49714503232845'],
      ['workers/lib/mcp-image-codecs.js', '100644', 'fb1e3ff9c9a11f46b3eadde1a54dea4c0f0c976f'],
      ['workers/lib/mcp-image-content.js', '100644', 'f3cacce764407bf0477ebbcf5b90e2f2ae47916c'],
      ['workers/lib/mcp-image-preview.js', '100644', '553c19fb70587dfe7050c68bedf88452a7435e15'],
      ['workers/lib/mcp-plugin-server.js', '100644', '690172987f38ffc82ff12c4000bda79fca4a18bd'],
      ['workers/lib/mcp-private-image-read.js', '100644', '9c48bf1bc20a0c4b64f0faf757bc478882cfac4d'],
      ['workers/vishar-mcp.js', '100644', '34811c382bdf3e2b9727055ccb5ed3f33ab3eec4'],
      ['wrangler.mcp.production.toml', '100644', '74e9747f3d0f7054f58bb3f72fe58f37b2b4c479'],
    ],
  }],
  // #1779: the two-image preview canary, deployed switched off. The global
  // preview stays "false" and the canary switch is absent.
  ['photo-canary-dormant', {
    requiredMigrations: ['20261223084100', '20261225120000', '20261227100500', '20261228230000'],
    preserveCatalogue: true,
    toolCount: 224,
    imageMaxBytes: 1048576,
    previousActionVersion: '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8',
    previousActionSource: 'ef59770019c97de83f341c3885ba3d1e61cd7c5e',
    previousMcpVersion: '8a3dfde7-7157-4762-a9e2-10b981197775',
    previousRuntime: '8f579c2f86fdaf38025d110c0c132d0759e601eb',
    // Compiled module names (content hash prefixes removed).
    modules: ['mozjpeg_dec.wasm', 'mozjpeg_enc.wasm', 'vishar-mcp.js', 'webp_dec.wasm'],
    // Every compile input that differs from the predecessor: path, mode, blob.
    overlay: [
      ['package.json', '100644', '1cb21b4277e7028124b2a6cb167de46379cbcab7'],
      ['workers/lib/mcp-plugin-server.js', '100644', '2cef6f41b4bb03598f2f30fc8bcd0658ca6f4bda'],
      ['workers/lib/mcp-private-image-read.js', '100644', '543ba76e0524b8b389493e95500dc527cb6ffa7b'],
      ['workers/lib/supabase.js', '100644', 'a0814be4f017bcd48b8790dbcbab194204ac61c7'],
    ],
  }],
  // #1792: owner-target guard, still dormant. Exact R2 source/test overlay.
  ['photo-canary-owner-scope-dormant', {
    requiredMigrations: ['20261223084100', '20261225120000', '20261227100500', '20261228230000'],
    preserveCatalogue: true,
    toolCount: 224,
    imageMaxBytes: 1048576,
    previousActionVersion: '9707d1c8-6b4f-4d3c-a679-a9f74308c8b8',
    previousActionSource: 'ef59770019c97de83f341c3885ba3d1e61cd7c5e',
    previousMcpVersion: '54fd6efb-03bd-44ff-8966-d8f9b937e44a',
    previousRuntime: 'afa7e7b1466ccd47fc58b17834932939bae68045',
    modules: ['mozjpeg_dec.wasm', 'mozjpeg_enc.wasm', 'vishar-mcp.js', 'webp_dec.wasm'],
    overlay: [
      ['scripts/test-mcp-image-canary.mjs', '100644', 'e1ce47e39bf84cdd8c27ba4ee713275a2ef42ac3'],
      ['workers/lib/mcp-plugin-server.js', '100644', 'f416cfa7e91033605d4a4fb2d21bc779f137ad0a'],
      ['workers/lib/mcp-private-image-read.js', '100644', '2d466f5be847bef8597c7dfbb9f4a08d8c9fb5e9'],
      ['workers/lib/mcp-photo-canary-scope.js', '100644', '58f6bee9755ffdf318500f3e75f9fa83ea401d71'],
    ],
  }],
]);

// Admission of photo-canary-dormant: the seven current canary functions exactly as
// committed in supabase/function-manifest.tsv (body, owner and ACL), private
// tables closed to every API role, guards on, and nothing ever admitted.
export const CANARY_FUNCTION_PINS = Object.freeze([
  ['crm_private.guard_image_preview_canary', '209859d96cf644c903c7d6c8b5f50a7cdf0d70f4f9e8665da4874f1c33dfbbd2'],
  ['public.gpt_consume_image_preview_permit', 'f4c1ae588c297c5f48d496d7bd98a50efc2d9611230651785a75313decb7f446'],
  ['public.service_admit_image_preview_canary', '7a74852a3f6f79c7c018b0c8a398d06282998e609fb74e5969e778a7ae87fe1b'],
  ['public.service_admit_image_preview_canary_exact', 'fc3183333f729061b06613dd993aacf46550a47b2fdcf5321376b07248d29871'],
  ['public.service_read_image_preview_canary', 'e766f78ddfbbce3291460f3c8ef803c3c7af493cf66f391b9c779ac7a95dab73'],
  ['public.service_stop_image_preview_canary', 'bf217c11c030873e2053aaeeb746f3335e652320893e12a2d951b8faceafff0d'],
  ['public.service_verify_image_preview_canary', 'b0f419b1b9588d8ae698e46d662ec9399a42cd40bc7c4bcdb17af53ef64a6a0a'],
]);
function canaryReadiness() {
  const pins = CANARY_FUNCTION_PINS.map(([name, hash]) => `('${name}', '${hash}')`).join(', ');
  const tables = "('mcp_image_preview_canary_gate','mcp_image_preview_canary_permit','mcp_image_preview_canary_event')";
  return ` and (select count(*) = ${CANARY_FUNCTION_PINS.length} and bool_and(encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\\n-- owner: '||pg_get_userbyid(p.proowner)||E'\\n-- acl: '||coalesce(p.proacl::text,''),'UTF8')),'hex') = x.hash)
      from (values ${pins}) x(name, hash)
      join pg_proc p on p.pronamespace::regnamespace::text || '.' || p.proname = x.name)
    and (select count(*) = 3 and bool_and(c.relrowsecurity and pg_get_userbyid(c.relowner) = 'postgres'
        and not exists (select 1 from unnest(array['anon','authenticated','service_role','authenticator']) r
          where has_table_privilege(r, c.oid, 'select,insert,update,delete,truncate,references,trigger')
            or has_any_column_privilege(r, c.oid, 'select,insert,update,references')))
      from pg_class c where c.relnamespace = 'crm_private'::regnamespace and c.relname in ${tables})
    and (select count(*) = 6 and count(t.oid) = 6
      from unnest(array${tables.replace('(', '[').replace(')', ']')}) as x(tbl)
      cross join (values ('guard_row', 27), ('guard_truncate', 34)) as y(name, type)
      left join pg_trigger t on t.tgrelid = to_regclass('crm_private.' || x.tbl) and t.tgname = y.name
        and t.tgtype = y.type and t.tgenabled = 'O' and not t.tgisinternal
        and t.tgfoid = to_regprocedure('crm_private.guard_image_preview_canary()')
        and t.tgqual is null and t.tgattr::text = '' and t.tgnargs = 0)
    and (select count(*) = 6 from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and c.relnamespace = 'crm_private'::regnamespace and c.relname in ${tables})
    and (select count(*) = 1 and bool_and(state = 'CLOSED' and active_slot is null) from crm_private.mcp_image_preview_canary_gate)
    and not exists (select 1 from crm_private.mcp_image_preview_canary_permit)
    and not exists (select 1 from crm_private.mcp_image_preview_canary_event)`;
}

// Same names in the same order; only the delta's named tools may differ, each
// change must satisfy the delta, and every named tool must actually change so
// the exact previous catalogue can never be mistaken for the candidate.
export function verifyCatalogueDelta(id, before, after) {
  const delta = DELTAS.get(id);
  assert.ok(delta, 'unknown catalogue delta ' + id);
  if (delta.additive === true) return verifyPrivateImageCatalogueCandidate(before, after);
  if (delta.preserveCatalogue === true) {
    if (delta.toolCount) assert.equal(after?.length, delta.toolCount, 'catalogue size differs from the live Worker');
    return verifyPreservedCatalogue(before, after);
  }
  for (const list of [before, after]) {
    assert.ok(Array.isArray(list) && list.length > 100, 'catalogue must be the broad Plugin surface');
    assert.equal(new Set(list.map(t => t.name)).size, list.length, 'duplicate tool names');
  }
  assert.deepEqual(after.map(t => t.name), before.map(t => t.name), 'tool names or order changed');
  const changed = [];
  for (let i = 0; i < before.length; i += 1) {
    if (isDeepStrictEqual(before[i], after[i])) continue;
    assert.ok(delta.changed.includes(before[i].name), 'unapproved change to ' + before[i].name);
    assert.ok(delta.verifyChanged(before[i], after[i]), 'change outside reviewed delta for ' + before[i].name);
    changed.push(before[i].name);
  }
  assert.deepEqual(changed.sort(), [...delta.changed].sort(), 'every reviewed tool change must be present');
  return changed;
}

// Exact additive contract; release admission separately pins the initial image
// cap, the previous MCP and existing Action Worker, and the granted RPC ACL.
const PRIVATE_IMAGE_ADDITIONS = [
  {
    name: 'crm_view_original_image',
    description: 'View one authorized original image from a CRM enquiry, project, or stored WhatsApp/Instagram message. Use the parent enquiry/project/conversation ID and its existing image or message ID; never infer these IDs. Returns the original image, not an AI description. If an image is unavailable or too large, explain that you could not view it. Does not support Gmail attachments or external URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['enquiry', 'project', 'message'] },
        parent_id: { type: 'string', format: 'uuid' },
        image_id: { type: 'string', format: 'uuid' },
      },
      required: ['source', 'parent_id', 'image_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    securitySchemes: [{ type: 'oauth2', scopes: ['email'] }],
  },
  {
    name: 'crm_list_conversation_images',
    description: 'List up to 20 recent image messages in one authorized WhatsApp or Instagram conversation. Returns only message IDs, timestamps and stored/pending/not_ingested/unavailable states. Stored is not proof that bytes are readable: use crm_view_original_image with source message, parent_id equal to the conversation ID and image_id equal to the message ID. has_more means older image messages exist; do not claim the list is exhaustive. Gmail attachments are not supported.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string', format: 'uuid' },
        limit: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['conversation_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    securitySchemes: [{ type: 'oauth2', scopes: ['email'] }],
  },
];

export function verifyPrivateImageCatalogueCandidate(before, after) {
  for (const list of [before, after]) {
    assert.ok(Array.isArray(list) && list.length > 100, 'catalogue must be the broad Plugin surface');
    assert.ok(list.every(t => t && typeof t.name === 'string' && t.name.length > 0), 'invalid tool definition');
    assert.equal(new Set(list.map(t => t.name)).size, list.length, 'duplicate tool names');
  }
  assert.equal(after.length, before.length + PRIVATE_IMAGE_ADDITIONS.length, 'only two additions allowed');
  assert.deepEqual(after.slice(0, before.length), before, 'existing catalogue changed or reordered');
  assert.deepEqual(after.slice(before.length), PRIVATE_IMAGE_ADDITIONS, 'image definitions differ from the exact candidate contract');
  return PRIVATE_IMAGE_ADDITIONS.map(t => t.name);
}

export function verifyPreservedCatalogue(before, after) {
  for (const list of [before, after]) {
    assert.ok(Array.isArray(list) && list.length > 100, 'catalogue must be the broad Plugin surface');
    assert.ok(list.every(t => t && typeof t.name === 'string' && t.name.length > 0), 'invalid tool definition');
    assert.equal(new Set(list.map(t => t.name)).size, list.length, 'duplicate tool names');
  }
  for (const addition of PRIVATE_IMAGE_ADDITIONS) {
    assert.ok(before.some(t => isDeepStrictEqual(t, addition)), 'predecessor must already include ' + addition.name);
  }
  assert.deepEqual(after, before, 'this delta must preserve the complete existing catalogue byte-identically');
  return [];
}

export function readManifest(root = '.') {
  const manifest = JSON.parse(readFileSync(resolve(root, MANIFEST), 'utf8'));
  assert.deepEqual(Object.keys(manifest).sort(), ['delta', 'previous_source', 'previous_version', 'worker']);
  assert.equal(manifest.worker, WORKER);
  assert.match(manifest.previous_version, UUID);
  assert.match(manifest.previous_source, SHA);
  assert.ok(DELTAS.has(manifest.delta), 'manifest names an unknown delta');
  const delta = DELTAS.get(manifest.delta);
  if (delta.additive || delta.preserveCatalogue) {
    assert.equal(manifest.previous_source, delta.previousRuntime);
    assert.equal(manifest.previous_version, delta.previousMcpVersion);
  }
  return manifest;
}

// Read-only production readiness query: true only when every migration the
// delta depends on is recorded. Versions are 14-digit literals, never input.
export function readinessSql(id) {
  const delta = DELTAS.get(id);
  assert.ok(delta, 'unknown catalogue delta ' + id);
  const versions = [...new Set(delta.requiredMigrations)];
  assert.ok(versions.length > 0 && versions.every(v => /^[0-9]{14}$/.test(v)), 'invalid required migrations');
  const ledger = 'count(distinct version) = ' + versions.length;
  const acl = id === 'private-image-read' ? ` and (select count(*) = 2 and bool_and(
    pg_get_userbyid(p.proowner) = 'postgres' and p.proacl::text = '{postgres=X/postgres,authenticated=X/postgres}'
    and has_function_privilege('authenticated',p.oid,'EXECUTE')
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('service_role',p.oid,'EXECUTE')
    and not has_function_privilege('authenticator',p.oid,'EXECUTE')
    and encode(sha256(convert_to(pg_get_functiondef(p.oid)||E'\\n-- owner: '||pg_get_userbyid(p.proowner)||E'\\n-- acl: '||p.proacl::text,'UTF8')),'hex') =
      case p.oid when to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)') then 'be95a859e921586456d77e92db5465d1df2db776fe977b8ca15898e87c26fdf0'
      else 'd5fd98a95f023b7292f7b88201bc98c405dee1cf053db079ad706b486b1df5c3' end)
    from pg_proc p where p.oid in (to_regprocedure('public.gpt_resolve_private_image(text,uuid,uuid)'),to_regprocedure('public.gpt_list_conversation_images(uuid,integer)')))` : '';
  return 'select ' + ledger + acl + (['photo-canary-dormant','photo-canary-owner-scope-dormant'].includes(id) ? canaryReadiness() : '') + ' as available from supabase_migrations.schema_migrations where version in ('
    + versions.map(v => "'" + v + "'").join(', ') + ')';
}

export async function loadCatalogue(root, { privateImage = false } = {}) {
  const [tools, marketing, server] = await Promise.all([
    'workers/lib/generated/mcp-plugin-tools.js',
    'workers/lib/mcp-marketing.js',
    'workers/lib/mcp-plugin-server.js',
  ].map(p => import(pathToFileURL(resolve(root, p)).href)));
  return [...tools.PLUGIN_MCP_TOOLS.map(t => t.definition),
    ...marketing.marketingMcpTools({ MCP_MARKETING_READS_ENABLED: 'true' }).map(t => t.definition),
    server.READ_TIMING_TOOL, ...(privateImage ? [server.PRIVATE_IMAGE_TOOL, server.PRIVATE_CONVERSATION_IMAGES_TOOL] : [])];
}

function selfTest() {
  const filler = Array.from({ length: 101 }, (_, i) => ({ name: 'tool_' + i, inputSchema: { type: 'object' } }));
  const strict = (name, required) => ({
    name, description: 'old ' + name,
    inputSchema: { type: 'object', additionalProperties: false, required: [...required, 'privacy_acknowledged'],
      properties: { client: { type: 'object', required: ['full_name', 'email'], properties: { email: { type: 'string' } } } } },
  });
  const relax = (tool) => {
    const contract = SCOPED_OPTIONAL_EMAIL_CONTRACTS.get(tool.name);
    return { ...tool, description: contract.description, inputSchema: { ...tool.inputSchema, required: contract.required,
      properties: { client: { ...tool.inputSchema.properties.client, required: contract.clientRequired } } } };
  };
  const manual = strict('crm_create_manual_enquiry', ['request_id', 'client', 'enquiry']);
  const comm = strict('crm_create_enquiry_from_communication', ['conversation_id', 'request_id', 'client', 'enquiry']);
  const before = [...filler, manual, comm];
  const good = [...filler, relax(manual), relax(comm)];
  const id = 'scoped-optional-email-intake';
  assert.deepEqual(verifyCatalogueDelta(id, before, good).sort(), ['crm_create_enquiry_from_communication', 'crm_create_manual_enquiry']);
  const mutate = (index, fn) => good.map((t, i) => (i === index ? fn(structuredClone(t)) : t));
  const invalid = [
    before, // no change at all: predecessor would be indistinguishable
    [...filler, relax(manual), comm], // incomplete delta
    good.slice(1), // removal
    [...good, { name: 'extra', inputSchema: { type: 'object' } }], // addition
    [good[1], good[0], ...good.slice(2)], // reorder
    mutate(0, t => ({ ...t, description: 'changed' })), // unrelated tool
    mutate(101, t => ({ ...t, description: 'arbitrary' })),
    mutate(102, t => { t.inputSchema.required = []; return t; }),
    mutate(101, t => { t.inputSchema.properties.client.required = []; return t; }),
    mutate(101, t => { t.inputSchema.additionalProperties = true; return t; }),
    mutate(101, t => { t.inputSchema.properties.client.properties.email.type = 'number'; return t; }),
    mutate(101, t => ({ ...t, annotations: { readOnlyHint: true } })),
  ];
  for (const candidate of invalid) assert.throws(() => verifyCatalogueDelta(id, before, candidate));
  assert.throws(() => verifyCatalogueDelta('unknown', before, good));
  assert.throws(() => verifyCatalogueDelta(id, before.slice(0, 50), good.slice(0, 50)));
  readManifest();
  assert.equal(readinessSql(id), "select count(distinct version) = 1 as available from supabase_migrations.schema_migrations where version in ('20261212213013')");
  assert.throws(() => readinessSql('unknown'));
  console.log('MCP catalogue delta self-test passed (' + (invalid.length + 2) + ' rejected candidates)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv[2] === '--self-test') selfTest();
  else if (process.argv[2] === '--manifest-env') {
    // Emit only reviewed, validated, non-secret values for GITHUB_ENV.
    const m = readManifest();
    const delta = DELTAS.get(m.delta);
    process.stdout.write(`BEFORE_VERSION=${m.previous_version}\nREVIEWED_RUNTIME=${m.previous_source}\nCATALOGUE_DELTA=${m.delta}\nREQUIRED_MIGRATIONS=${delta.requiredMigrations.join(',')}\n`);
    if (delta.additive) process.stdout.write(`IMAGE_MAX_BYTES=${delta.imageMaxBytes}\nIMAGE_ACTION_VERSION=${delta.previousActionVersion}\n`);
    else if (delta.preserveCatalogue) process.stdout.write(`IMAGE_MAX_BYTES=${delta.imageMaxBytes}\nIMAGE_ACTION_VERSION=${delta.previousActionVersion}\nIMAGE_ACTION_SOURCE=${delta.previousActionSource}\n`);
  } else if (process.argv[2] === '--readiness-sql') {
    process.stdout.write(readinessSql(readManifest().delta));
  } else {
    assert.ok(process.argv[2] && process.argv[3], 'usage: <previous-root> <candidate-root>');
    const { delta } = readManifest(process.argv[3]);
    const spec = DELTAS.get(delta);
    const before = await loadCatalogue(process.argv[2], { privateImage: Boolean(spec?.preserveCatalogue) });
    const after = await loadCatalogue(process.argv[3], { privateImage: delta === 'private-image-read' || Boolean(spec?.preserveCatalogue) });
    const changed = verifyCatalogueDelta(delta, before, after);
    console.log('MCP catalogue delta ' + delta + ' verified: ' + after.length + ' tools, changed ' + (changed.length ? 'only ' + changed.join(', ') : 'none (preserved)'));
  }
}
