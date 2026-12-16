import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { executeArtworkJob, runGalleryWorkerOnce } from '../gallery-worker.mjs';
import { sketchbookTemplate } from '../sketchbook-template.mjs';
import { boopTemplate } from '../boop-template.mjs';
import { createHash } from 'node:crypto';

const png = await sharp({ create: { width: 12, height: 16, channels: 3, background: '#aabbcc' } }).png().toBuffer();
const template = {
  id: 'approved-version', design_id: 'oil-0', prompt_version: 'approved-v1',
  base_prompt: 'Approved base instructions', design_prompt: 'Approved design instructions',
  composition: 'portrait', palette: 'warm', positioning: 'center', background: 'plain',
  negative_constraints: 'text', target_ratio: '3:4', model: 'approved-model',
  quality: 'high', size: '1024x1536', reference_paths: ['references/approved.png'],
  canonical_cache_key: 'immutable-key',
};
function job(id = 'art-1', overrides = {}) {
  return { id, session_id: 'session-1', pet_photo_id: 'photo-1', design_id: 'oil-0',
    template_id: template.id, generation_model: template.model, generation_parameters: structuredClone(template),
    generation_status: 'running', attempts: 1, updated_at: new Date().toISOString(), ...overrides };
}
function output(bytes = png) {
  return { bytes, cost: 0.12, usage: { input_tokens: 100, output_tokens: 200 },
    costBasis: 'token-rate-estimate', providerRequestId: 'request-approved' };
}
function failure(status) {
  return Object.assign(new Error('Private provider detail must not be persisted'), { status });
}

// Full in-memory Supabase mock: no credentials, provider SDK calls or network.
function mockClient(artworks = [job()], options = {}) {
  const tables = { artworks: structuredClone(artworks), pet_photos: options.photos ?? [
    { id: 'photo-1', validation_status: 'valid', processed_storage_path: 'processed/pet.jpg' },
  ] };
  const ledger = new Map(artworks.map(artwork => [artwork.id, { actual: null, spent: 0, reserved: 1 }]));
  const trace = [];
  const uploaded = new Map();
  function query(table) {
    assert.ok(table in tables, `Unexpected mutable template or other table read: ${table}`);
    let operation = 'select'; let values; let single = false; let maximum = Infinity;
    const predicates = [];
    const builder = {
      select() { return builder; },
      update(update) { operation = 'update'; values = update; return builder; },
      eq(key, value) { predicates.push(row => row[key] === value); return builder; },
      in(key, values) { predicates.push(row => values.includes(row[key])); return builder; },
      lt(key, value) { predicates.push(row => row[key] < value); return builder; },
      limit(value) { maximum = value; return builder; },
      single() { single = true; return builder; },
      then(resolve, reject) {
        return Promise.resolve().then(() => {
          const rows = tables[table].filter(row => predicates.every(predicate => predicate(row))).slice(0, maximum);
          trace.push({ operation, table, values: structuredClone(values) });
          if (operation === 'update') {
            for (const row of rows) {
              assert.notEqual(row.generation_status, 'ready', 'No writes to immutable ready artworks');
              Object.assign(row, values);
              if (row.generation_status === 'failed') row.completed_at = row.updated_at;
            }
          }
          return { data: structuredClone(single ? rows[0] : rows), error: null };
        }).then(resolve, reject);
      },
    };
    return builder;
  }
  const client = {
    from: query,
    storage: { from(bucket) {
      return {
        async download(path) {
          trace.push({ operation: 'download', bucket, path });
          if (options.downloadError) return { error: { message: 'Storage unavailable' } };
          return { data: bucket === 'artworks' ? (options.reference ?? new Blob([png], { type: 'text/plain' })) : new Blob([options.photoBytes?.[path] ?? png]), error: null };
        },
        async upload(path, contents, settings) {
          trace.push({ operation: 'upload', bucket, path, settings });
          assert.equal(settings.upsert, false);
          if (options.uploadError) return { error: { message: 'Storage unavailable' } };
          assert.ok(!uploaded.has(path));
          uploaded.set(path, Buffer.from(contents));
          return { data: {}, error: null };
        },
      };
    } },
    async rpc(name, args) {
      trace.push({ operation: 'rpc', name, args: structuredClone(args) });
      if (name === 'claim_photo') return { data: [], error: null };
      if (name === 'claim_artwork') {
        const running = tables.artworks.filter(row => row.generation_status === 'running').length;
        const row = running < (options.globalCap ?? 3) && tables.artworks.find(row => row.generation_status === 'queued');
        if (!row) return { data: [], error: null };
        row.generation_status = 'running'; row.attempts++;
        row.updated_at = new Date().toISOString();
        return { data: [structuredClone(row)], error: null };
      }
      if (name === 'settle_gallery_cost') {
        if (options.settleError) return { error: { message: 'Settlement unavailable' } };
        const cost = ledger.get(args.work_id);
        cost.spent += args.billed_cost; cost.actual = cost.spent; cost.usage = args.usage;
        return { data: null, error: null };
      }
      if (name === 'retry_personalized_artwork') {
        const row = tables.artworks.find(row => row.id === args.artwork_uuid);
        const cost = ledger.get(row.id);
        if (row.generation_status !== 'failed' || !row.retry_safe || row.attempts >= 3 ||
            cost.actual === null || !row.template_id) return { error: { message: 'retry_unavailable' } };
        cost.reserved = cost.actual + 1; cost.actual = null;
        Object.assign(row, { generation_status: 'queued', error_code: null, provider_request_id: null });
        return { data: structuredClone(row), error: null };
      }
      assert.equal(name, 'complete_print_artwork');
      if (options.completeError) return { error: { message: 'Completion unavailable' } };
      const row = tables.artworks.find(row => row.id === args.art_uuid);
      assert.equal(row.provider_request_id, 'request-approved', 'Provider identity persisted before completion');
      assert.equal(row.generation_status, 'running');
      Object.assign(row, { generation_status: 'ready', completed_at: new Date().toISOString(),
        processing_duration_ms: 10, print_source: args.asset });
      return { data: {}, error: null };
    },
  };
  const events = [];
  const record = async (...args) => { events.push(args); };
  return { client, record, events, trace, ledger, uploaded, tables, row: tables.artworks[0] };
}
function dependencies(mock, generate = async () => output()) {
  return { client: mock.client, record: mock.record, generate };
}
function workerDependencies(mock, generate, extras = {}) {
  return { ...dependencies(mock, generate), ready: () => true, cleanup: async () => {}, ...extras };
}

test('successful generation supplies immutable snapshot and byte-sniffed references; completes once', async () => {
  const artwork = job();
  const original = structuredClone(artwork.generation_parameters);
  const mock = mockClient([artwork]);
  let calls = 0;
  await executeArtworkJob(artwork, dependencies(mock, async (bytes, design, model, snapshot, references) => {
    calls++;
    assert.deepEqual(bytes, png);
    assert.equal(design, artwork.design_id);
    assert.equal(model, artwork.generation_model);
    assert.strictEqual(snapshot, artwork.generation_parameters);
    assert.deepEqual(snapshot, original);
    assert.deepEqual(references, [{ bytes: png, mime: 'image/png', format: 'png' }]);
    return output();
  }));
  assert.equal(calls, 1);
  assert.deepEqual(artwork.generation_parameters, original);
  assert.deepEqual(mock.row.generation_parameters, original);
  assert.equal(mock.row.generation_status, 'ready');
  assert.ok(mock.row.completed_at);
  assert.equal(mock.uploaded.size, 4);
  assert.equal(mock.ledger.get(artwork.id).usage.cost_basis, 'token-rate-estimate');
  const identity = mock.trace.findIndex(entry => entry.values?.provider_request_id);
  const upload = mock.trace.findIndex(entry => entry.operation === 'upload');
  assert.ok(identity >= 0 && identity < upload);
  assert.equal(mock.trace.filter(entry => entry.name === 'complete_print_artwork').length, 1);
  assert.ok(!mock.trace.some(entry => entry.values?.completed_at || entry.values?.processing_duration_ms));
  assert.deepEqual(mock.events.map(entry => entry[1]), ['preview_generation_started', 'preview_generation_completed', 'generation_completed']);
});

for (const format of ['jpeg', 'webp']) {
  test(`approved ${format} references are detected from bytes, not declared MIME`, async () => {
    const bytes = await sharp(png).toFormat(format).toBuffer();
    const mock = mockClient([job()], { reference: new Blob([bytes], { type: 'application/octet-stream' }) });
    await executeArtworkJob(job(), dependencies(mock, async (...args) => {
      assert.deepEqual(args[4], [{ bytes, mime: `image/${format}`, format: format === 'jpeg' ? 'jpg' : format }]);
      return output();
    }));
    assert.equal(mock.row.generation_status, 'ready');
  });
}

test('changing the photo generates Boop from the new source with its approved white-background snapshot', async () => {
  const changedPhoto = await sharp(png).jpeg().toBuffer();
  const snapshot = { ...boopTemplate({ referencePath: 'references/approved.png',
    referenceHash: createHash('sha256').update(png).digest('hex'), estimatedCost: 1 }), id: template.id };
  const artwork = job('art-1', { pet_photo_id: 'photo-2', design_id: snapshot.design_id,
    generation_model: snapshot.model, generation_parameters: snapshot });
  const mock = mockClient([artwork], { photos: [
    { id: 'photo-1', validation_status: 'valid', processed_storage_path: 'processed/old.jpg' },
    { id: 'photo-2', validation_status: 'valid', processed_storage_path: 'processed/new.jpg' },
  ], photoBytes: { 'processed/new.jpg': changedPhoto } });
  let calls = 0;
  await executeArtworkJob(artwork, dependencies(mock, async (bytes, design, model, approved) => {
    calls++;
    assert.deepEqual(bytes, changedPhoto);
    assert.equal(design, 'character-1');
    assert.equal(model, snapshot.model);
    assert.equal(approved.normalization_background, '#FFFFFF');
    assert.equal(approved.prompt_version, 'character-boop-v1');
    return output();
  }));
  assert.equal(calls, 1);
  assert.equal(mock.row.generation_status, 'ready');
  assert.equal(mock.uploaded.size, 4);
  assert.ok(!mock.trace.some(entry => entry.path === 'processed/old.jpg'));
});

test('legacy jobs and invalid snapshots fail closed before provider and settle zero', async () => {
  for (const overrides of [
    { template_id: null },
    { generation_parameters: { ...template, base_prompt: '' } },
    { generation_parameters: { ...template, reference_paths: [] } },
    { generation_parameters: { ...template, reference_paths: ['https://unapproved/image.png'] } },
  ]) {
    const artwork = job('art-1', overrides);
    const mock = mockClient([artwork]);
    await executeArtworkJob(artwork, dependencies(mock, async () => assert.fail('Must not call provider')));
    assert.equal(mock.row.error_code, 'template_unavailable');
    assert.equal(mock.row.retry_safe, false);
    assert.equal(mock.ledger.get(artwork.id).actual, 0);
    assert.deepEqual(mock.events.map(entry => entry[1]), ['preview_generation_failed', 'generation_failed']);
  }
});

test('oversize, empty, unsupported and malformed references never reach provider', async () => {
  let oversizeRead = false;
  const oversized = { size: 20 * 1024 * 1024 + 1, arrayBuffer() { oversizeRead = true; assert.fail('Do not read oversize blob'); } };
  for (const reference of [oversized, new Blob([]), new Blob(['not an image']),
    new Blob([Buffer.from('GIF89a1234567890')]), new Blob([png.subarray(0, 8)])]) {
    const mock = mockClient([job()], { reference });
    await executeArtworkJob(job(), dependencies(mock, async () => assert.fail('Must not call provider')));
    assert.equal(mock.row.error_code, 'reference_invalid');
    assert.equal(mock.row.retry_safe, false);
    assert.equal(mock.ledger.get('art-1').actual, 0);
  }
  assert.equal(oversizeRead, false);
});

test('preprovider storage failure is safe only after confirmed zero settlement', async () => {
  for (const settleError of [false, true]) {
    const mock = mockClient([job()], { downloadError: true, settleError });
    await executeArtworkJob(job(), dependencies(mock, async () => assert.fail('Must not call provider')));
    assert.equal(mock.row.retry_safe, !settleError);
    assert.equal(mock.row.error_code, settleError ? 'provider_charge_unknown' : 'generation_preflight_failed');
    assert.equal(mock.ledger.get('art-1').actual, settleError ? null : 0);
  }
});

for (const status of [undefined, 408, 500, 503]) {
  test(`uncertain provider failure (${status}) retains reservation and never retries inline`, async () => {
    const mock = mockClient();
    let calls = 0;
    await executeArtworkJob(job(), dependencies(mock, async () => { calls++; throw failure(status); }));
    assert.equal(calls, 1);
    assert.equal(mock.row.error_code, 'provider_charge_unknown');
    assert.equal(mock.row.retry_safe, false);
    assert.equal(mock.ledger.get('art-1').actual, null);
    assert.equal(mock.ledger.get('art-1').reserved, 1);
    assert.ok(!mock.trace.some(entry => entry.name === 'settle_gallery_cost'));
    assert.ok(!mock.row.error_message.includes('Private provider'));
  });
}

test('known rejections settle zero; only 429 permits bounded automatic retries', async () => {
  for (const status of [400, 401, 403, 422, 429]) {
    const mock = mockClient();
    await executeArtworkJob(job(), dependencies(mock, async () => { throw failure(status); }));
    assert.equal(mock.ledger.get('art-1').actual, 0);
    assert.equal(mock.row.retry_safe, status === 429);
    assert.equal(mock.row.error_code, status === 429 ? 'provider_rate_limited' : 'provider_rejected');
  }
  const mock = mockClient([job()], { settleError: true });
  await executeArtworkJob(job(), dependencies(mock, async () => { throw failure(429); }));
  assert.equal(mock.row.retry_safe, false);
  assert.equal(mock.row.error_code, 'provider_charge_unknown');
});

test('completed provider normalization, upload and completion failures require manual review', async () => {
  for (const options of [{ invalidOutput: true }, { uploadError: true }, { completeError: true }]) {
    const mock = mockClient([job()], options);
    let calls = 0;
    await executeArtworkJob(job(), dependencies(mock, async () => {
      calls++; return output(options.invalidOutput ? Buffer.from('bad image') : png);
    }));
    assert.equal(calls, 1);
    assert.equal(mock.row.provider_request_id, 'request-approved');
    assert.equal(mock.row.error_code, 'asset_processing_failed');
    assert.equal(mock.row.retry_safe, false);
    assert.equal(mock.ledger.get('art-1').actual, 0.12);
    assert.equal(mock.trace.filter(entry => entry.name === 'settle_gallery_cost').length, 1);
  }
});

test('analytics failures never mutate a completed immutable artwork', async () => {
  const mock = mockClient();
  await executeArtworkJob(job(), { ...dependencies(mock), record: async () => { throw new Error('Analytics offline'); } });
  assert.equal(mock.row.generation_status, 'ready');
});

test('style-first jobs verify immutable reference checksum before generation and normalize warm paper', async () => {
  const snapshot = { ...sketchbookTemplate({ designId: 'sketchbook-1', referencePath: 'references/approved.png',
    referenceHash: createHash('sha256').update(png).digest('hex'), referenceVersion: 'study-v1', estimatedCost: 0.2 }), id: template.id };
  const artwork = job('art-1', { design_id: 'sketchbook-1', generation_model: snapshot.model, generation_parameters: snapshot });
  const mock = mockClient([artwork]);
  await executeArtworkJob(artwork, dependencies(mock, async (...args) => {
    assert.equal(args[3].input_order, 'style-first');
    return output();
  }));
  assert.equal(mock.row.generation_status, 'ready');
  const wrong = job('art-1', { ...artwork, generation_parameters: { ...snapshot, reference_hashes: ['0'.repeat(64)] } });
  const rejected = mockClient([wrong]);
  await executeArtworkJob(wrong, dependencies(rejected, async () => assert.fail('No generation with changed reference bytes')));
  assert.equal(rejected.row.error_code, 'reference_invalid');
  assert.equal(rejected.row.retry_safe, false);
});

test('quota rejection is not mistaken for a transient 429 and persists provider request identity', async () => {
  const mock = mockClient();
  await executeArtworkJob(job(), dependencies(mock, async () => {
    throw Object.assign(failure(429), { code: 'insufficient_quota', requestID: 'req-quota' });
  }));
  assert.equal(mock.row.retry_safe, false);
  assert.equal(mock.row.error_code, 'provider_rejected');
  assert.equal(mock.row.provider_request_id, 'req-quota');
});

test('worker schedules settled 429 on later cycles with exponential backoff and stops at three attempts', async () => {
  const mock = mockClient([job('art-1', { generation_status: 'queued', attempts: 0 })]);
  let calls = 0;
  const generate = async () => { calls++; throw failure(429); };
  await runGalleryWorkerOnce(workerDependencies(mock, generate));
  assert.equal(calls, 1);
  assert.equal(mock.row.generation_status, 'failed');
  let failedAt = Date.parse(mock.row.updated_at);
  await runGalleryWorkerOnce(workerDependencies(mock, generate, { now: () => failedAt + 29_999 }));
  assert.equal(calls, 1);
  await runGalleryWorkerOnce(workerDependencies(mock, generate, { now: () => failedAt + 30_001 }));
  assert.equal(calls, 2);
  assert.equal(mock.row.attempts, 2);
  failedAt = Date.parse(mock.row.updated_at);
  await runGalleryWorkerOnce(workerDependencies(mock, generate, { now: () => failedAt + 59_999 }));
  assert.equal(calls, 2);
  await runGalleryWorkerOnce(workerDependencies(mock, generate, { now: () => failedAt + 60_001 }));
  assert.equal(calls, 3);
  await runGalleryWorkerOnce(workerDependencies(mock, generate, { now: () => failedAt + 1_000_000 }));
  assert.equal(calls, 3);
  assert.equal(mock.trace.filter(entry => entry.name === 'retry_personalized_artwork').length, 2);
});

test('durable retry RPC refuses unsettled charges and excludes uncertain/manual failures', async () => {
  const jobs = ['provider_rate_limited', 'provider_charge_unknown', 'asset_processing_failed'].map((error_code, i) =>
    job(`art-${i}`, { generation_status: 'failed', retry_safe: true, error_code, updated_at: '2020-01-01T00:00:00.000Z' }));
  const mock = mockClient(jobs);
  await runGalleryWorkerOnce(workerDependencies(mock, async () => assert.fail('No settled eligible job')));
  assert.equal(mock.trace.filter(entry => entry.name === 'retry_personalized_artwork').length, 1);
  assert.ok(mock.tables.artworks.every(row => row.generation_status === 'failed'));
});

test('settled transient preprovider failures are retried through the durable RPC', async () => {
  const mock = mockClient([job('art-1', { generation_status: 'failed', retry_safe: true,
    error_code: 'generation_preflight_failed', updated_at: '2020-01-01T00:00:00.000Z' })]);
  mock.ledger.get('art-1').actual = 0;
  await runGalleryWorkerOnce(workerDependencies(mock));
  assert.equal(mock.row.generation_status, 'ready');
  assert.equal(mock.row.attempts, 2);
  assert.equal(mock.trace.filter(entry => entry.name === 'retry_personalized_artwork').length, 1);
});

test('stale running jobs retain their reservations and are marked for review', async () => {
  const mock = mockClient([job('art-1', { updated_at: '2020-01-01T00:00:00.000Z' })]);
  await runGalleryWorkerOnce(workerDependencies(mock, async () => assert.fail('Never retry stale provider work')));
  assert.equal(mock.row.generation_status, 'failed');
  assert.equal(mock.row.error_code, 'provider_charge_unknown');
  assert.equal(mock.row.retry_safe, false);
  assert.equal(mock.ledger.get('art-1').actual, null);
  assert.deepEqual(mock.events.map(entry => entry[1]), ['preview_generation_failed', 'generation_failed']);
});

test('worker cleanup runs once and failure does not block three concurrent globally capped claims', async t => {
  const previous = process.env.GENERATION_WORKER_CONCURRENCY;
  delete process.env.GENERATION_WORKER_CONCURRENCY;
  t.after(() => {
    if (previous === undefined) delete process.env.GENERATION_WORKER_CONCURRENCY;
    else process.env.GENERATION_WORKER_CONCURRENCY = previous;
  });
  const mock = mockClient(Array.from({ length: 4 }, (_, i) => job(`art-${i}`, { generation_status: 'queued', attempts: 0 })));
  let cleanupCalls = 0; let entered = 0;
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  await runGalleryWorkerOnce(workerDependencies(mock, async () => {
    entered++;
    if (entered === 3) release();
    await barrier;
    return output();
  }, { cleanup: async () => { cleanupCalls++; throw new Error('Cleanup offline'); } }));
  assert.equal(cleanupCalls, 1);
  assert.equal(entered, 3);
  assert.equal(mock.tables.artworks.filter(row => row.generation_status === 'ready').length, 3);
  assert.equal(mock.tables.artworks[3].generation_status, 'queued');
});

test('worker obeys each database global-cap claim and cleans uploads even when provider is unavailable', async () => {
  const mock = mockClient(Array.from({ length: 3 }, (_, i) => job(`art-${i}`, { generation_status: 'queued', attempts: 0 })), { globalCap: 1 });
  await runGalleryWorkerOnce(workerDependencies(mock));
  assert.equal(mock.tables.artworks.filter(row => row.generation_status === 'ready').length, 1);
  let cleanupCalls = 0;
  await runGalleryWorkerOnce(workerDependencies(mock, undefined, { ready: () => false, cleanup: async () => { cleanupCalls++; } }));
  assert.equal(cleanupCalls, 1);
});

test('local concurrency configuration is bounded from one to three', async t => {
  const previous = process.env.GENERATION_WORKER_CONCURRENCY;
  t.after(() => {
    if (previous === undefined) delete process.env.GENERATION_WORKER_CONCURRENCY;
    else process.env.GENERATION_WORKER_CONCURRENCY = previous;
  });
  for (const [configured, expected] of [['0', 1], ['-2', 1], ['2', 2], ['100', 3], ['invalid', 3]]) {
    process.env.GENERATION_WORKER_CONCURRENCY = configured;
    const mock = mockClient(Array.from({ length: 4 }, (_, i) => job(`art-${i}`, { generation_status: 'queued', attempts: 0 })));
    await runGalleryWorkerOnce(workerDependencies(mock));
    assert.equal(mock.tables.artworks.filter(row => row.generation_status === 'ready').length, expected);
  }
});

test('queued artwork for failed photos settles zero and stays manual instead of retrying', async () => {
  const mock = mockClient([job('art-1', { generation_status: 'queued', attempts: 0 })]);
  mock.tables.pet_photos[0].validation_status = 'failed';
  await runGalleryWorkerOnce(workerDependencies(mock, async () => assert.fail('Failed photos must not generate')));
  assert.equal(mock.row.generation_status, 'failed');
  assert.equal(mock.row.retry_safe, false);
  assert.equal(mock.row.error_code, 'photo_validation_failed');
  assert.equal(mock.ledger.get('art-1').actual, 0);
  assert.deepEqual(mock.events.map(entry => entry[1]), ['preview_generation_failed', 'generation_failed']);
});