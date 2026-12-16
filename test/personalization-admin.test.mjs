import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { handlePersonalizationAdmin } from '../personalization-admin.mjs';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { sketchbookTemplate } from '../sketchbook-template.mjs';

const referenceImage = await sharp({ create: { width: 30, height: 40, channels: 3, background: 'white' } }).png().toBuffer();

const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ARTWORK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TEMPLATE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VERSION = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ROOT = '/api/admin/personalization';
const prior = { APP_URL: process.env.APP_URL, PRINT_ADMIN_USER_IDS: process.env.PRINT_ADMIN_USER_IDS };
process.env.APP_URL = 'https://store.example';
process.env.PRINT_ADMIN_USER_IDS = ADMIN;
after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

function template(overrides = {}) {
  return { id: TEMPLATE, design_id: 'oil-0', style_id: 'oil', prompt_version: 'caller-version-1',
    base_prompt: 'Caller supplied base instructions.', design_prompt: 'Caller supplied design instructions.',
    composition: 'Caller composition', palette: 'Caller palette', positioning: 'Caller positioning',
    background: 'Caller background', negative_constraints: 'Caller constraints', target_ratio: '3:4',
    model: 'caller-model', quality: 'high', size: '1024x1536', estimated_cost: 0.15,
    reference_paths: ['references/caller.png'], sample_path: 'samples/caller.png',
    active: false, featured: false, display_order: 0, approved_at: null, created_at: '2026-12-01T00:00:00Z', ...overrides };
}
function creation(overrides = {}) {
  const { id, style_id, approved_at, created_at, ...values } = template();
  return { ...values, approved: false, ...overrides };
}
function job(overrides = {}) {
  return { id: ARTWORK, session_id: SESSION, template_id: TEMPLATE, design_id: 'oil-0',
    prompt_version: 'caller-version-1', generation_model: 'caller-model', generation_status: 'failed',
    retry_safe: true, attempts: 1, error_code: 'provider_rate_limited', error_message: 'SECRET provider URL https://private.example',
    provider_request_id: 'request-123', generation_cost: 0.15, request_key: VERSION,
    updated_at: new Date(Date.now() - 21 * 60 * 1000).toISOString(), created_at: '2026-12-01T00:00:00Z',
    pet_photo_id: 'PRIVATE-PHOTO', preview_storage_path: 'PRIVATE-PREVIEW',
    generation_parameters: { photo_hash: 'PRIVATE-HASH', base_prompt: 'PRIVATE-PROMPT' }, ...overrides };
}
function mock(options = {}) {
  const tables = { artworks: [job(options.job)], designs: [{ id: 'oil-0', style_id: 'oil' }, { id: 'character-0', style_id: 'character' }],
    artwork_generation_attempts: [{ art_id: ARTWORK, attempt: 1, template_id: TEMPLATE,
      status: 'failed', reference_version: 'reference-v1', charge_status: 'unknown', accounted_cost: null,
      provider_usage: null, secret: 'PRIVATE-PHOTO' }],
    artwork_templates: [template(options.template)], personalization_settings: [{ singleton: true, initial_design_ids: [],
      initial_previews: 3, additional_previews: 6, regenerations: 2, daily_requests: 12, concurrency: 3,
      session_budget: 12, daily_budget: 25, max_attempts: 3 }], guest_sessions: [{ id: SESSION, created_at: '2026-12-01T00:00:00Z', token_hash: 'PRIVATE-TOKEN' }],
    personalization_session_economics: [{ session_id: SESSION, revenue_cents: 21900, accounted_cost: 0.15,
      unresolved_reservations: 1, explicit_usd_cost_cents: null }],
    artwork_versions: [{ id: VERSION, artwork_id: ARTWORK, photo_id: 'PRIVATE-PHOTO', template_id: TEMPLATE,
      generation_model: 'caller-model', prompt_version: 'caller-version-1', width_px: 3000, height_px: 4000,
      content_hash: 'source-hash', crop_configuration: { mode: 'contain' }, normalization_method: 'caller-source',
      preview_storage_path: 'versions/preview.png', master_storage_path: 'versions/master.png',
      original_generated_storage_path: 'versions/generated.png', generation_parameters: { photo_hash: 'PRIVATE-HASH' } }],
  };
  const trace = [];
  function from(table) {
    assert.ok(table in tables, `Unexpected table access: ${table}`);
    const entry = { table, operation: 'select', filters: [], orders: [] };
    const predicates = [];
    let single = false;
    const builder = {
      select(fields) { entry.fields = fields; return builder; },
      eq(key, value) { entry.filters.push([key, value]); predicates.push(row => row[key] === value); return builder; },
      not(key, operator, value) { assert.equal(operator, 'is'); assert.equal(value, null); predicates.push(row => row[key] != null); return builder; },
      in(key, values) { entry.filters.push([key, values]); predicates.push(row => values.includes(row[key])); return builder; },
      order(key, value) { entry.orders.push([key, value]); return builder; },
      limit(value) { entry.limit = value; return builder; },
      maybeSingle() { single = true; return builder; },
      single() { single = true; return builder; },
      insert(values) { entry.operation = 'insert'; entry.values = structuredClone(values); return builder; },
      update(values) { entry.operation = 'update'; entry.values = structuredClone(values); return builder; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          trace.push(structuredClone(entry));
          if (options.throwQuery) throw new Error('SECRET SQL credentials');
          if (options.queryError) return { error: { message: 'SECRET SQL credentials' } };
          let rows = tables[table].filter(row => predicates.every(predicate => predicate(row)));
          if (entry.operation === 'insert') { const row = { ...entry.values, id: VERSION }; tables[table].push(row); rows = [row]; }
          if (entry.operation === 'update') rows.forEach(row => Object.assign(row, entry.values));
          for (const [key, order] of [...entry.orders].reverse()) rows = [...rows].sort((a, b) =>
            (String(a[key]).localeCompare(String(b[key]))) * (order?.ascending === false ? -1 : 1));
          rows = rows.slice(0, entry.limit ?? Infinity);
          // Deliberately return extra columns even for explicit projections to
          // verify API-side output allowlists, not just the query's select list.
          return { data: structuredClone(single ? rows[0] ?? null : rows), error: null };
        }).then(resolve, reject);
      },
    };
    return builder;
  }
  const ledger = { reserved_cost: 1, actual_cost: options.unsettled ? null : 0, spent_cost: 0 };
  const client = {
    from,
    auth: { async getUser(token) {
      trace.push({ operation: 'auth', token });
      if (options.throwAuth) throw new Error('SECRET auth detail');
      return options.unauthorized ? { data: { user: { id: SESSION } }, error: null }
        : { data: { user: { id: ADMIN } }, error: null };
    } },
    storage: { from(bucket) { return { async createSignedUrl(path, ttl) {
      trace.push({ operation: 'sign', bucket, path, ttl });
      return options.storageError ? { error: { message: 'SECRET storage detail' } }
        : { data: { signedUrl: `https://private.example/signed/${path}` }, error: null };
    }, async download(path) {
      trace.push({ operation: 'download', bucket, path });
      return options.missingReference ? { error: { message: 'Missing artwork' } }
        : { data: new Blob([referenceImage]), error: null };
    } }; } },
    async rpc(name, args) {
      trace.push({ operation: 'rpc', name, args });
      const row = tables.artworks[0];
      if (options.rpcError || (name === 'retry_personalized_artwork' && (ledger.actual_cost === null || row.attempts >= 3))) {
        return { error: { message: 'SECRET retry_unavailable' } };
      }
      if (name === 'retry_personalized_artwork') {
        assert.equal(args.owner_id, SESSION);
        assert.equal(args.artwork_uuid, ARTWORK);
        row.generation_status = 'queued';
        ledger.actual_cost = null;
      } else {
        assert.equal(name, 'recover_personalized_artwork');
        assert.deepEqual(args, { artwork_uuid: ARTWORK });
        Object.assign(row, { generation_status: 'failed', retry_safe: false, error_code: 'provider_charge_unknown' });
      }
      return { data: structuredClone(row), error: null };
    },
  };
  return { client, trace, tables, ledger };
}
async function call(mocked, method = 'GET', suffix = '', input, headers = {}, raw) {
  const response = { headers: {}, setHeader(name, value) { this.headers[name] = value; } };
  let output;
  const handled = await handlePersonalizationAdmin({ method, headers: { authorization: 'Bearer admin.token',
    origin: 'https://store.example', ...headers } }, response, new URL(`${ROOT}${suffix}`, 'https://store.example'), {
    client: mocked.client,
    readBody: async () => { mocked.trace.push({ operation: 'body' }); return raw ?? JSON.stringify(input); },
    sendJson: (res, code, value) => { output = { code, value }; },
  });
  return { handled, ...output, headers: response.headers };
}
function rejects(action, code) {
  return assert.rejects(action, error => error.statusCode === code && !/SECRET|private\.example/.test(error.message));
}

test('style-first template approval requires complete versioned prompt and exact private reference checksum', async () => {
  const input = { ...sketchbookTemplate({ designId: 'oil-0', referencePath: 'references/approved.png',
    referenceHash: createHash('sha256').update(referenceImage).digest('hex'), referenceVersion: 'v1',
    samplePath: 'samples/approved.png', estimatedCost: 0.2 }), approved: true, active: true };
  const result = await call(mock(), 'POST', '/templates', input);
  assert.equal(result.code, 201);
  assert.equal(result.value.template.reference_version, 'v1');
  assert.equal(result.value.template.input_order, 'style-first');
  await rejects(() => call(mock(), 'POST', '/templates', { ...input, reference_hashes: ['0'.repeat(64)] }), 409);
  await rejects(() => call(mock(), 'POST', '/templates', { ...input, reference_version: '' }), 400);
  await rejects(() => call(mock(), 'POST', '/templates', { ...input, generation_prompt: '' }), 400);
});

test('attempt inspection uses admin authorization and exposes only bounded provenance fields', async () => {
  const result = await call(mock(), 'GET', `/artworks/${ARTWORK}/attempts`);
  assert.equal(result.code, 200);
  assert.equal(result.value.attempts[0].reference_version, 'reference-v1');
  assert.equal(result.value.attempts[0].accounted_cost, null);
  assert.doesNotMatch(JSON.stringify(result.value), /PRIVATE-PHOTO|secret/);
  await rejects(() => call(mock({ unauthorized: true }), 'GET', `/artworks/${ARTWORK}/attempts`), 403);
});

test('unrelated routes are not handled or authenticated', async () => {
  const mocked = mock();
  assert.equal(await handlePersonalizationAdmin({ headers: {} }, {}, new URL('https://store.example/api/admin/personalization-other'),
    { client: mocked.client }), false);
  assert.deepEqual(mocked.trace, []);
});

test('authentication failure, absent allowlist and invalid bearer never read data or body', async () => {
  for (const [options, headers] of [[{ unauthorized: true }, {}], [{}, { authorization: '' }], [{}, { authorization: 'Bearer invalid token' }]]) {
    const mocked = mock(options);
    await rejects(() => call(mocked, 'POST', '/retry', { artworkUUID: ARTWORK }, headers), 403);
    assert.ok(mocked.trace.every(entry => entry.operation === 'auth'));
  }
  const saved = process.env.PRINT_ADMIN_USER_IDS;
  process.env.PRINT_ADMIN_USER_IDS = '';
  try {
    const mocked = mock();
    await rejects(() => call(mocked), 403);
    assert.deepEqual(mocked.trace, []);
  } finally { process.env.PRINT_ADMIN_USER_IDS = saved; }
});

test('write origin checks fail closed before data/body reads, after authentication', async () => {
  for (const headers of [{ origin: undefined }, { origin: 'null' }, { origin: 'https://evil.example' },
    { origin: 'https://store.example/' }, { 'sec-fetch-site': 'cross-site' }]) {
    const mocked = mock();
    await rejects(() => call(mocked, 'PUT', '/settings', { concurrency: 1 }, headers), 403);
    assert.deepEqual(mocked.trace.map(row => row.operation), ['auth']);
  }
  const saved = process.env.APP_URL;
  delete process.env.APP_URL;
  try { await rejects(() => call(mock(), 'POST', '/retry', { artworkUUID: ARTWORK }), 403); }
  finally { process.env.APP_URL = saved; }
});

test('overview bounds newest jobs/templates/sessions and exposes only safe fields and private economics', async () => {
  const mocked = mock();
  const output = await call(mocked);
  assert.equal(output.code, 200);
  assert.equal(output.headers['Cache-Control'], 'private, no-store');
  assert.equal(output.headers['Referrer-Policy'], 'no-referrer');
  assert.deepEqual(output.value.templates, mocked.tables.artwork_templates);
  assert.equal(output.value.jobs[0].provider_request_id, 'request-123');
  assert.equal(output.value.jobs[0].template_id, TEMPLATE);
  assert.equal(output.value.jobs[0].generation_cost, 0.15);
  assert.equal(output.value.economics[0].revenue_cents, 21900);
  assert.equal(output.value.economics[0].accounted_cost, 0.15);
  assert.ok(!/SECRET|PRIVATE|https?:/.test(JSON.stringify(output.value)));
  assert.ok(!mocked.trace.some(row => row.operation === 'sign'));
  for (const name of ['artworks', 'artwork_templates', 'guest_sessions', 'personalization_session_economics']) {
    const query = mocked.trace.find(row => row.table === name);
    assert.equal(query.limit, 100);
    assert.notEqual(query.fields, '*');
    if (name !== 'personalization_session_economics') assert.deepEqual(query.orders[0], ['created_at', { ascending: false }]);
  }
});

test('overview actually caps each list at 100 and economics follows recent sessions', async () => {
  const mocked = mock();
  for (const table of ['artworks', 'artwork_templates', 'guest_sessions']) {
    mocked.tables[table] = Array.from({ length: 110 }, (_, i) => ({ ...mocked.tables[table][0], id: `${i}`,
      created_at: new Date(1700000000000 + i * 1000).toISOString() }));
  }
  mocked.tables.personalization_session_economics = Array.from({ length: 110 }, (_, i) => ({ session_id: `${i}`, accounted_cost: i }));
  const { value } = await call(mocked);
  for (const key of ['jobs', 'templates', 'economics']) assert.equal(value[key].length, 100);
  assert.equal(value.jobs[0].id, '109');
  assert.equal(value.economics[0].session_id, '109');
  assert.equal(value.economics.at(-1).session_id, '10');
});

test('inspection signs only immutable private version previews and returns provenance', async () => {
  const mocked = mock();
  const { value } = await call(mocked, 'GET', `/artworks/${ARTWORK}`);
  assert.equal(value.versions[0].id, VERSION);
  assert.equal(value.versions[0].normalization_method, 'caller-source');
  assert.equal(value.versions[0].preview, 'https://private.example/signed/versions/preview.png');
  assert.deepEqual(mocked.trace.filter(row => row.operation === 'sign'),
    [{ operation: 'sign', bucket: 'artworks', path: 'versions/preview.png', ttl: 300 }]);
  assert.ok(!JSON.stringify(value).includes('versions/master.png'));
  assert.ok(!JSON.stringify(value).includes('PRIVATE-HASH'));
  assert.ok(!mocked.trace.some(row => row.table === 'pet_photos'));
});

test('inspection rejects invalid/legacy/missing artwork and never signs unsafe stored URLs', async () => {
  await rejects(() => call(mock(), 'GET', '/artworks/not-a-uuid'), 404);
  await rejects(() => call(mock({ job: { template_id: null } }), 'GET', `/artworks/${ARTWORK}`), 404);
  const missing = mock(); missing.tables.artworks = [];
  await rejects(() => call(missing, 'GET', `/artworks/${ARTWORK}`), 404);
  const mocked = mock(); mocked.tables.artwork_versions[0].preview_storage_path = 'https://private.example/raw';
  assert.equal((await call(mocked, 'GET', `/artworks/${ARTWORK}`)).value.versions[0].preview, null);
  assert.ok(!mocked.trace.some(row => row.operation === 'sign'));
});

test('safe retry calls locked RPC with database owner, returns sanitized result', async () => {
  const mocked = mock();
  const { value } = await call(mocked, 'POST', '/retry', { artworkUUID: ARTWORK });
  assert.equal(value.artwork.generation_status, 'queued');
  assert.ok(!JSON.stringify(value).includes('SECRET'));
  assert.deepEqual(mocked.trace.filter(row => row.operation === 'rpc').map(row => row.name), ['retry_personalized_artwork']);
  assert.ok(!mocked.trace.some(row => ['update', 'insert'].includes(row.operation)));
});

test('retry rejects unsafe/unknown/active/ready jobs without calling any RPC', async () => {
  for (const overrides of [{ retry_safe: false }, { error_code: 'provider_charge_unknown' },
    { generation_status: 'running' }, { generation_status: 'queued' }, { generation_status: 'ready' }]) {
    const mocked = mock({ job: overrides });
    await rejects(() => call(mocked, 'POST', '/retry', { artworkUUID: ARTWORK }), 409);
    assert.ok(!mocked.trace.some(row => row.operation === 'rpc'));
  }
});

test('retry cannot bypass unresolved cost reservations, attempts or locked RPC errors', async () => {
  for (const options of [{ unsettled: true }, { job: { attempts: 3 } }, { rpcError: true }]) {
    const mocked = mock(options);
    const before = structuredClone(mocked.ledger);
    await rejects(() => call(mocked, 'POST', '/retry', { artworkUUID: ARTWORK }), 409);
    assert.deepEqual(mocked.ledger, before);
  }
});

test('recovery marks only stale running jobs unknown, preserves money, and disallows subsequent retry', async () => {
  const mocked = mock({ job: { generation_status: 'running' }, unsettled: true });
  const before = structuredClone(mocked.ledger);
  const { value } = await call(mocked, 'POST', '/recover', { artworkUUID: ARTWORK });
  assert.equal(value.reconciliation_required, true);
  assert.equal(value.artwork.error_code, 'provider_charge_unknown');
  assert.equal(value.artwork.retry_safe, false);
  assert.deepEqual(mocked.ledger, before);
  await rejects(() => call(mocked, 'POST', '/retry', { artworkUUID: ARTWORK }), 409);
  assert.deepEqual(mocked.trace.filter(row => row.operation === 'rpc').map(row => row.name), ['recover_personalized_artwork']);
  assert.ok(!mocked.trace.some(row => ['insert', 'update'].includes(row.operation)));
});

test('recovery refuses active work, exact 20-minute boundary, invalid timestamp and nonrunning states', async () => {
  const now = Date.now(); const original = Date.now;
  Date.now = () => now;
  try {
    for (const overrides of [{ updated_at: new Date(now).toISOString() },
      { updated_at: new Date(now - 20 * 60 * 1000).toISOString() }, { updated_at: 'invalid' },
      { generation_status: 'queued' }, { generation_status: 'failed' }, { generation_status: 'ready' }]) {
      const mocked = mock({ job: { generation_status: 'running', ...overrides } });
      await rejects(() => call(mocked, 'POST', '/recover', { artworkUUID: ARTWORK }), 409);
      assert.ok(!mocked.trace.some(row => row.operation === 'rpc'));
    }
  } finally { Date.now = original; }
});

test('all write bodies enforce strict whitelist, object shape and valid JSON before data access', async () => {
  for (const [method, suffix, input] of [['POST', '/retry', { artworkUUID: ARTWORK, owner_id: SESSION }],
    ['POST', '/recover', { artworkUUID: ARTWORK, release: true }], ['PUT', '/settings', { singleton: false }],
    ['POST', '/templates', creation({ style_id: 'sketchbook' })],
    ['PUT', `/templates/${TEMPLATE}`, { base_prompt: 'mutate' }], ['PUT', `/templates/${TEMPLATE}`, { approved_at: 'now' }],
    ['PUT', '/settings', []], ['PUT', '/settings', null], ['PUT', '/settings', {}]]) {
    const mocked = mock();
    await rejects(() => call(mocked, method, suffix, input), 400);
    assert.deepEqual(mocked.trace.map(row => row.operation), ['auth', 'body']);
  }
  await rejects(() => call(mock(), 'PUT', '/settings', {}, {}, '{'), 400);
  await rejects(() => call(mock(), 'PUT', '/settings', {}, {}, ' '.repeat(65537)), 413);
  await rejects(() => call(mock(), 'POST', '/retry', { artworkUUID: 'invalid' }), 404);
});

test('settings update accepts bounds, finite numeric budgets and existing design IDs only', async () => {
  const mocked = mock();
  const input = { initial_design_ids: ['oil-0', 'character-0'], initial_previews: 0, additional_previews: 100,
    regenerations: 0, daily_requests: 1000, concurrency: 32, session_budget: 0.01, daily_budget: 1000, max_attempts: 3 };
  assert.deepEqual((await call(mocked, 'PUT', '/settings', input)).value.settings, input);
  const write = mocked.trace.find(row => row.operation === 'update');
  assert.equal(write.table, 'personalization_settings');
  assert.deepEqual(write.filters, [['singleton', true]]);
});

test('settings rejects out-of-range/fractional/coerced numbers and invalid IDs without mutation', async () => {
  for (const input of [{ initial_previews: 4 }, { additional_previews: -1 }, { regenerations: 101 },
    { daily_requests: 1001 }, { concurrency: 0 }, { concurrency: 33 }, { concurrency: 1.5 },
    { concurrency: '3' }, { max_attempts: 4 }, { max_attempts: 0 }, { session_budget: 0 },
    { daily_budget: 1001 }, { daily_budget: '25' }, { daily_budget: null },
    { initial_design_ids: ['missing'] }, { initial_design_ids: ['oil-0', 'oil-0'] },
    { initial_design_ids: [null] }, { initial_design_ids: ['a', 'b', 'c', 'd'] }]) {
    const mocked = mock();
    await rejects(() => call(mocked, 'PUT', '/settings', input), 400);
    assert.ok(!mocked.trace.some(row => row.operation === 'update'));
  }
  for (const numeric of ['1e999', '-1e999']) {
    await rejects(() => call(mock(), 'PUT', '/settings', null, {}, `{"daily_budget":${numeric}}`), 400);
  }
});

test('template creation preserves caller instructions/settings/references and inserts a new approved version', async () => {
  const mocked = mock();
  const input = creation({ approved: true, active: true, featured: true, prompt_version: 'caller-version-2' });
  const { code, value } = await call(mocked, 'POST', '/templates', input);
  assert.equal(code, 201);
  assert.equal(mocked.tables.artwork_templates.length, 2);
  assert.equal(mocked.tables.artwork_templates[0].prompt_version, 'caller-version-1');
  const write = mocked.trace.find(row => row.operation === 'insert');
  const { approved, ...expected } = input;
  assert.deepEqual(write.values, { ...expected, style_id: 'oil', approved_at: value.template.approved_at });
  assert.ok(Number.isFinite(Date.parse(value.template.approved_at)));
  assert.equal(value.template.id, VERSION);
  assert.ok(!mocked.trace.some(row => row.operation === 'update'));
});

test('template creation requires every explicit instruction/model/configuration and approval', async () => {
  for (const key of ['base_prompt', 'design_prompt', 'composition', 'palette', 'positioning', 'background',
    'negative_constraints', 'model', 'quality', 'size', 'target_ratio', 'estimated_cost', 'reference_paths', 'approved']) {
    const input = creation(); delete input[key];
    const mocked = mock();
    await rejects(() => call(mocked, 'POST', '/templates', input), 400);
    assert.ok(!mocked.trace.some(row => row.operation === 'insert'));
  }
  for (const overrides of [{ active: true }, { approved: 'yes' }, { model: ' ' }, { design_id: 'missing' },
    { target_ratio: '1:1' }, { reference_paths: ['https://example.com/reference.png'] },
    { reference_paths: ['references/../raw.png'] }, { reference_paths: ['references/%2e%2e/raw.png'] },
    { sample_path: '/absolute/path.png' }, { estimated_cost: -1 }, { featured: 1 }]) {
    await rejects(() => call(mock(), 'POST', '/templates', creation(overrides)), 400);
  }
  const { value } = await call(mock(), 'POST', '/templates', creation());
  assert.equal(value.template.approved_at, null);
  assert.equal(value.template.active, false);
});

test('template lifecycle changes only merchandising fields on an already approved version', async () => {
  const mocked = mock({ template: { approved_at: '2026-01-01T00:00:00Z' } });
  const original = structuredClone(mocked.tables.artwork_templates[0]);
  const input = { active: true, featured: true, display_order: -10 };
  const { value } = await call(mocked, 'PUT', `/templates/${TEMPLATE}`, input);
  assert.deepEqual(value.template, { ...original, ...input });
  assert.deepEqual(mocked.trace.find(row => row.operation === 'update').values, input);
  await rejects(() => call(mock(), 'PUT', `/templates/${TEMPLATE}`, { active: true }), 409);
  await rejects(() => call(mock(), 'PUT', `/templates/${TEMPLATE}`, { display_order: 1.5 }), 400);
  await rejects(() => call(mock(), 'PUT', '/templates/not-a-uuid', { featured: true }), 404);
});

test('unexpected auth/query/storage/RPC errors are sanitized and never returned verbatim', async () => {
  await rejects(() => call(mock({ throwAuth: true })), 503);
  await rejects(() => call(mock({ throwQuery: true })), 503);
  await rejects(() => call(mock({ queryError: true })), 503);
  await rejects(() => call(mock({ storageError: true }), 'GET', `/artworks/${ARTWORK}`), 503);
  await rejects(() => call(mock({ rpcError: true }), 'POST', '/recover', { artworkUUID: ARTWORK }), 409);
});