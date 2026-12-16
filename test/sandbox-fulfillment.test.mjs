import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, access, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import Stripe from 'stripe';

// All credentials, addresses and masters here are deliberately synthetic. No
// dotenv loader, local receipts, customer assets, or real service clients are used.
const env = {
  APP_ENV: 'test', APP_URL: 'http://127.0.0.1:4242',
  STRIPE_SECRET_KEY: ['rk', 'test', 'offline_fixture'].join('_'),
  STRIPE_SANDBOX_TEST_MODE: 'true', ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED: 'true',
  ARTELO_API_KEY: 'not-a-real-artelo-key',
};
const mailEnv = {
  SESSION_HMAC_SECRET: 'fixture-only-confirmation-secret-at-least-32-characters',
  SANDBOX_CONFIRMATION_EMAIL: 'approved@example.invalid', COMMUNICATIONS_MODE: 'sandbox',
  RESEND_API_KEY: 'not-a-real-resend-key', RESEND_FROM_EMAIL: 'sender@test.example.invalid',
  RESEND_DOMAIN_VERIFIED: 'true', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
  RESEND_SANDBOX_RECIPIENTS: 'approved@example.invalid',
  RESEND_NONPRODUCTION_DOMAINS: 'test.example.invalid', RESEND_PRODUCTION_DOMAIN: 'production.example.invalid',
};
const size = '9 × 12';
const uploadId = '11111111-1111-4111-8111-111111111111';
const supplierId = '22222222-2222-4222-8222-222222222222';
const profilePath = '/System/Library/ColorSync/Profiles/AdobeRGB1998.icc';
const originalEnvironment = { ...process.env };
const originalFetch = globalThis.fetch;
let blockedNetwork = 0;
globalThis.fetch = async () => { blockedNetwork++; throw new Error('offline_network_forbidden'); };
// Import after installing the fail-closed fetch, including modules which capture it.
const { createSandboxArteloClient, runSandboxFulfillmentOnce } = await import('../sandbox-fulfillment.mjs');
const { sandboxArteloEnabled, sandboxArtwork } = await import('../sandbox-policy.mjs');
const { createSandboxStore, handleSandboxEvent } = await import('../sandbox-commerce.mjs');
const { sha256, loadPrintProfile, validatePrintFile } = await import('../print-renderer.mjs');
const { printGeometry } = await import('../print-spec.mjs');
const { arteloProductInfo } = await import('../artelo-manufacturing.mjs');
let color, profileMissing = false;

before(async () => {
  // Do not let host credentials, flags or NODE_OPTIONS influence any fixture.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env, { DOTENV_CONFIG_PATH: '/dev/null' });
  try { await access(profilePath); }
  catch (error) { if (error.code !== 'ENOENT') throw error; profileMissing = true; return; }
  color = await loadPrintProfile(profilePath);
});
after(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnvironment);
  globalThis.fetch = originalFetch;
  assert.equal(blockedNetwork, 0, 'No test may invoke the uninjected network fetch');
});
function needsProfile(t) {
  if (profileMissing) { t.skip('Genuine host AdobeRGB1998.icc is absent; no substitute ICC is permitted'); return false; }
  return true;
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'gc-offline-sandbox-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storePath = path.join(directory, 'store.json');
  const store = createSandboxStore(storePath);
  const owner = randomUUID(), artworkId = randomUUID(), versionId = randomUUID();
  const master = await sharp({ create: { width: 30, height: 40, channels: 3,
    background: { r: 36, g: 82, b: 147 } } }).png().toBuffer();
  const version = { id: versionId, artwork_id: artworkId, master_storage_path: 'synthetic/master.png',
    preview_storage_path: 'synthetic/preview.png', content_hash: sha256(master), width_px: 30, height_px: 40 };
  const artwork = { id: artworkId, session_id: owner, generation_status: 'ready', pet_photo_id: randomUUID(),
    design_id: 'oil-0', preview_storage_path: version.preview_storage_path,
    print_source: { versionId, master: version.master_storage_path } };
  const item = { id: randomUUID(), artworkId, artworkVersionId: versionId, photoId: artwork.pet_photo_id,
    productId: artwork.design_id, size, frame: 'oak', quantity: 1, masterStoragePath: version.master_storage_path,
    previewStoragePath: version.preview_storage_path, masterHash: version.content_hash, width: 30, height: 40 };
  const orderId = randomUUID();
  const receipt = { id: 'cs_test_offline', owner, orderId, arteloTest: true, expectedCents: 6900,
    currency: 'usd', status: 'pending', items: [item] };
  const remote = { id: receipt.id, livemode: false, amount_total: receipt.expectedCents, currency: 'usd',
    payment_status: 'paid', payment_intent: 'pi_offline', client_reference_id: orderId,
    metadata: { storefront: 'goodcompany-local-sandbox', owner, goodcompany_order_id: orderId, artelo_test_order: 'true' },
    collected_information: { shipping_details: { name: 'Synthetic Recipient', address: {
      line1: '123 Synthetic Street', city: 'Test City', state: 'NY', postal_code: '10001', country: 'US' } } },
    customer_details: { email: 'unapproved@example.invalid' } };
  const payment = { id: 'pi_offline', livemode: false, status: 'succeeded', amount_received: 6900,
    currency: 'usd', metadata: { ...remote.metadata } };
  const stripe = { checkout: { sessions: { retrieve: async id => {
    assert.equal(id, receipt.id); return structuredClone(remote);
  } } }, paymentIntents: { retrieve: async id => { assert.equal(id, payment.id); return structuredClone(payment); } } };
  await store(state => { state.checkouts[receipt.id] = structuredClone(receipt); });
  const queries = [], storageCalls = [], calls = [];
  const objects = new Map([[version.master_storage_path, master]]);
  const bucket = {
    async download(key) { storageCalls.push(['download', key]); const bytes = objects.get(key);
      return bytes ? { data: new Blob([bytes]) } : { error: { message: 'missing synthetic object' } }; },
    async upload(key, bytes, options) {
      storageCalls.push(['upload', key]); assert.deepEqual(options, { contentType: 'application/pdf', upsert: false });
      if (objects.has(key)) return { error: { message: 'resource already exists' } };
      objects.set(key, Buffer.from(bytes)); return { data: { path: key } };
    },
    async createSignedUrl(key, seconds) {
      storageCalls.push(['signed', key]); assert.equal(seconds, 900); assert.ok(objects.has(key));
      return { data: { signedUrl: `https://storage.invalid/${key}?synthetic=1` } };
    },
  };
  const client = { storage: { from: name => { assert.equal(name, 'artworks'); return bucket; } },
    from(table) {
      assert.ok(['artworks', 'artwork_versions'].includes(table), 'No production commerce table may be touched');
      const filters = [];
      const query = { select() { return query; }, eq(key, value) { filters.push([key, value]); return query; },
        async single() {
          queries.push({ table, filters: structuredClone(filters) });
          const row = table === 'artworks' ? artwork : version;
          return filters.every(([key, value]) => row[key] === value)
            ? { data: structuredClone(row) } : { data: null, error: { message: 'synthetic ownership mismatch' } };
        } };
      return query;
    } };
  const behavior = { upload: 'success', order: 'success', pending: false, matches: false,
    dimensionDelta: 1, corruptOriginal: false, nonIgnored: false };
  let uploadedPdf, outgoing;
  const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
  const request = async (input, options = {}) => {
    const url = new URL(input); const endpoint = url.pathname;
    assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
    calls.push({ endpoint, method: options.method || 'GET' });
    if (url.origin === 'https://api.resend.com' && endpoint === '/emails') {
      const payload = JSON.parse(options.body); assert.deepEqual(payload.to, [mailEnv.SANDBOX_CONFIRMATION_EMAIL]);
      assert.equal(options.headers['idempotency-key'], `goodcompany-sandbox-${orderId}`);
      return json({ id: 'synthetic-email-id' });
    }
    if (url.origin === 'https://supplier.invalid' && endpoint === '/original.pdf') {
      assert.ok(uploadedPdf); return new Response(behavior.corruptOriginal ? Buffer.from('wrong PDF') : uploadedPdf);
    }
    assert.equal(url.origin, 'https://www.artelo.com', 'Unknown destination is forbidden, never forwarded');
    assert.equal(options.headers.authorization, `Bearer ${env.ARTELO_API_KEY}`);
    if (endpoint === '/api/open/uploads/files/create') {
      const payload = JSON.parse(options.body); const source = new URL(payload.imageUrl);
      assert.equal(source.origin, 'https://storage.invalid');
      uploadedPdf = objects.get(decodeURIComponent(source.pathname.slice(1))); assert.ok(uploadedPdf);
      if (behavior.upload === 'ambiguous') throw new Error('synthetic_transport_ambiguous');
      return json({ id: uploadId });
    }
    if (endpoint === '/api/open/uploads/files/get-by-id') {
      assert.equal(url.searchParams.get('id'), uploadId);
      if (behavior.pending) return json({ status: 'Pending' });
      const g = printGeometry(size);
      return json({ id: uploadId, status: 'Success', fileType: 'PDF', size: uploadedPdf.length,
        width: g.canvasWidth + behavior.dimensionDelta, height: g.canvasHeight + behavior.dimensionDelta,
        url: 'https://supplier.invalid/original.pdf' });
    }
    if (endpoint === '/api/open/orders/get') {
      assert.equal(url.searchParams.get('limit'), '100');
      assert.equal(url.searchParams.get('name'), `GC-SBX-${orderId.replaceAll('-', '')}`);
      return json(behavior.matches ? [{ id: supplierId, orderId: url.searchParams.get('name') }] : []);
    }
    if (endpoint === '/api/open/orders/create') {
      outgoing = JSON.parse(options.body); assert.equal(outgoing.isTestOrder, true);
      assert.equal(outgoing.dangerouslySkipDPICheck, false); assert.equal(outgoing.total, 0);
      if (behavior.order === 'ambiguous') throw new Error('synthetic_transport_ambiguous');
      return json({ id: supplierId });
    }
    if (endpoint === '/api/open/orders/get-by-id') {
      assert.equal(url.searchParams.get('orderId'), supplierId);
      return json({ id: supplierId, orderId: `GC-SBX-${orderId.replaceAll('-', '')}`,
        status: behavior.nonIgnored ? 'Received' : 'Ignored', productionStatus: 'Ignored',
        shippingStatus: 'Shipping Pending', shipments: [], orderItems: [{ orderItemId: item.id,
          quantity: item.quantity, product: arteloProductInfo(size, item.frame, []) }] });
    }
    assert.fail('Unexpected fake service endpoint');
  };
  const event = { id: 'evt_offline', type: 'checkout.session.completed', livemode: false, data: { object: remote } };
  // SDK signature generation/verification is purely local; no Stripe API call.
  const sdk = new Stripe(env.STRIPE_SECRET_KEY);
  const signingSecret = 'whsec_offline_synthetic_only';
  const raw = JSON.stringify(event);
  const signature = sdk.webhooks.generateTestHeaderString({ payload: raw, secret: signingSecret });
  const signedEvent = sdk.webhooks.constructEvent(raw, signature, signingSecret);
  const verification = { signatureVerified: true, rawHash: sha256(raw) };
  const queue = () => handleSandboxEvent(signedEvent, stripe, store, verification);
  const get = () => store(state => structuredClone(state.orders?.[orderId]));
  const mutate = work => store(state => work(state.orders[orderId]));
  const run = overrides => runSandboxFulfillmentOnce({ client, env, store, request, profile: color,
    outputDirectory: path.join(directory, 'pdfs'), ...overrides });
  return { directory, storePath, store, owner, artwork, version, item, master, client, queries, storageCalls,
    calls, objects, behavior, remote, payment, signedEvent, stripe, verification, queue, get, mutate, run,
    orderId, outgoing: () => outgoing, uploadedPdf: () => uploadedPdf,
    count: endpoint => calls.filter(call => call.endpoint.endsWith(endpoint)).length };
}

test('Artelo client rejects missing/false test flags and DPI bypass before any request', async () => {
  let calls = 0;
  const client = createSandboxArteloClient(env, async () => { calls++; return new Response('{}'); });
  const valid = { orderId: `GC-SBX-${'a'.repeat(32)}`, total: 0, currency: 'USD', isTestOrder: true,
    dangerouslySkipDPICheck: false, items: [{ quantity: 1, unitPrice: 0, productInfo: arteloProductInfo(size, 'oak', []) }] };
  for (const change of [{ isTestOrder: undefined }, { isTestOrder: false }, { isTestOrder: 'true' },
    { dangerouslySkipDPICheck: undefined }, { dangerouslySkipDPICheck: true }]) {
    await assert.rejects(client.submit({ ...valid, ...change }), /sandbox_explicit_test_flag_required/);
  }
  for (const change of [{ total: 1 }, { currency: 'EUR' }, { orderId: 'real-order' }, { items: [] },
    { items: [{ ...valid.items[0], quantity: 100 }] },
    { items: [{ ...valid.items[0], productInfo: { includeMats: true, orientation: 'Vertical' } }] }]) {
    await assert.rejects(client.submit({ ...valid, ...change }), /sandbox_order_payload_invalid/);
  }
  assert.equal(calls, 0);
  await client.submit(valid); assert.equal(calls, 1);
});

test('environment and live guards disable every supplier operation and worker', async () => {
  assert.equal(sandboxArteloEnabled(env), true);
  for (const change of [{ APP_ENV: 'production' }, { APP_ENV: 'preview' }, { VERCEL_ENV: 'development' },
    { APP_URL: 'https://localhost' }, { APP_URL: 'http://external.invalid' }, { APP_URL: 'invalid' },
    { STRIPE_SECRET_KEY: ['rk', 'live', 'offline_fixture'].join('_') }, { STRIPE_SECRET_KEY: '' },
    { STRIPE_PUBLISHABLE_KEY: ['pk', 'live', 'offline_fixture'].join('_') },
    { STRIPE_SANDBOX_TEST_MODE: 'false' }, { ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED: 'false' },
    { STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }, { FULFILLMENT_MODE: 'live' },
    { PRODUCTION_FULFILLMENT_ENABLED: 'true' }, { ARTELO_MODE: 'live' }, { ARTELO_PHYSICAL_QA_APPROVED: 'true' },
    { ARTELO_API_KEY: '' }]) {
    const unsafe = { ...env, ...change }; let calls = 0;
    const client = createSandboxArteloClient(unsafe, async () => { calls++; assert.fail('Supplier request forbidden'); });
    for (const work of [() => client.upload('https://storage.invalid/a.pdf', 'a.pdf'),
      () => client.uploadStatus(uploadId), () => client.orderStatus(supplierId),
      () => client.find(`GC-SBX-${'a'.repeat(32)}`), () => client.submit({})]) {
      await assert.rejects(async () => work(), /sandbox_supplier_disabled/);
    }
    assert.deepEqual(await runSandboxFulfillmentOnce({ env: unsafe, store: () => assert.fail('No claim allowed') }), { disabled: true });
    assert.equal(calls, 0);
  }
  const mutable = { ...env }; const client = createSandboxArteloClient(mutable, async () => assert.fail('Revoked client contacted supplier'));
  mutable.ARTELO_MODE = 'live'; await assert.rejects(client.find(`GC-SBX-${'a'.repeat(32)}`), /sandbox_supplier_disabled/);
});

test('personalized snapshot binds owner, ready version, master hash and 3:4 geometry', async t => {
  const f = await fixture(t);
  const dependencies = { db: f.client, ownedArtwork: async (owner, id) => {
    assert.equal(owner, f.owner); assert.equal(id, f.artwork.id); return f.artwork;
  } };
  const actual = await sandboxArtwork(dependencies, f.owner, f.item);
  assert.equal(actual.masterHash, sha256(f.master)); assert.equal(actual.width, 30); assert.equal(actual.height, 40);
  assert.equal(actual.artworkVersionId, f.version.id);
  for (const [target, key, value, error] of [
    [f.artwork, 'generation_status', 'processing', /sandbox_personalized_artwork_not_ready/],
    [f.artwork, 'pet_photo_id', randomUUID(), /sandbox_personalized_artwork_not_ready/],
    [f.version, 'content_hash', 'invalid', /sandbox_artwork_version_invalid/],
    [f.version, 'width_px', 31, /sandbox_artwork_version_invalid/],
    [f.version, 'master_storage_path', 'different/master.png', /sandbox_artwork_version_invalid/],
  ]) {
    const previous = target[key]; target[key] = value;
    await assert.rejects(sandboxArtwork(dependencies, f.owner, f.item), error); target[key] = previous;
  }
});

test('signed payment queues one genuine AdobeRGB PDF, one upload, one Ignored order; replay is idle', async t => {
  if (!needsProfile(t)) return;
  const f = await fixture(t); await f.queue();
  const queued = await f.get();
  assert.equal(queued.status, 'queued'); assert.equal(queued.signatureVerified, true);
  assert.equal(queued.webhookHash, f.verification.rawHash); assert.equal(queued.paymentIntentId, 'pi_offline');
  assert.deepEqual(queued.items, [f.item]); assert.equal(queued.analyticsExcluded, true);
  const outcomes = await Promise.all([f.run(), f.run({ store: createSandboxStore(f.storePath) })]);
  assert.ok(outcomes.some(row => row.status === 'ignored')); assert.ok(outcomes.some(row => row.idle));
  const job = await f.get(), file = job.files[0], g = printGeometry(size);
  assert.equal(job.arteloOrderId, supplierId); assert.equal(file.uploadId, uploadId);
  assert.equal(job.supplierStatus, 'Ignored'); assert.equal(job.supplierProductionStatus, 'Ignored');
  assert.equal(job.supplierShippingStatus, 'Shipping Pending');
  assert.equal(file.artworkVersionId, f.version.id); assert.equal(file.hash, sha256(f.uploadedPdf()));
  assert.deepEqual(file.geometry, g); assert.equal(file.sourcePpi, 30 / 9);
  assert.deepEqual(file.qualityFlags, ['low_native_detail']); assert.equal(file.supplierValidated, true);
  assert.deepEqual(file.supplierDimensions.actual, { width: g.canvasWidth + 1, height: g.canvasHeight + 1 });
  const pdf = f.uploadedPdf(); assert.ok(pdf.subarray(0, 8).equals(Buffer.from('%PDF-1.4')));
  assert.ok(pdf.includes(color.bytes), 'Genuine host ICC bytes must be embedded, not an invented profile');
  assert.deepEqual(await validatePrintFile(pdf, size, color), file.validation);
  const text = pdf.toString('latin1');
  assert.ok(text.includes('/MediaBox [0 0 666 882]')); assert.ok(text.includes('/TrimBox [9 9 657 873]'));
  const disk = path.join(f.directory, 'pdfs', f.orderId, `${f.item.id}.pdf`);
  assert.ok((await readFile(disk)).equals(pdf));
  if (process.platform !== 'win32') assert.equal((await stat(disk)).mode & 0o777, 0o600);
  const payload = f.outgoing(); assert.equal(payload.orderId, `GC-SBX-${f.orderId.replaceAll('-', '')}`);
  assert.equal(payload.items[0].orderItemId, f.item.id);
  assert.deepEqual(payload.items[0].productInfo.designs, [{ imageId: uploadId,
    overrides: { x: 0, y: 0, rotation: 0, width: g.canvasWidth, height: g.canvasHeight } }]);
  assert.equal(job.outgoingHash, sha256(JSON.stringify(payload)));
  assert.ok(f.queries.some(q => q.table === 'artworks' && q.filters.some(([key, value]) => key === 'session_id' && value === f.owner)));
  await f.queue(); assert.deepEqual(await f.run({ store: createSandboxStore(f.storePath) }), { idle: true });
  assert.equal(f.count('/uploads/files/create'), 1); assert.equal(f.count('/orders/create'), 1);
  assert.equal(f.count('/emails'), 0); assert.equal(job.email.status, 'disabled');
  assert.equal(job.email.reason, 'legacy_email_replaced_by_durable_outbox');
});

test('expired lease fences a stale worker while another store instance completes without duplicate writes', { timeout: 15_000 }, async t => {
  if (!needsProfile(t)) return;
  const f = await fixture(t); await f.queue();
  const bucket = f.client.storage.from('artworks');
  const download = bucket.download.bind(bucket);
  let release, reached;
  const gate = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { reached = resolve; });
  let first = true;
  bucket.download = async key => {
    if (first) { first = false; reached(); await gate; }
    return download(key);
  };
  const stale = f.run();
  await entered;
  try {
    await f.mutate(job => { job.leaseUntil = new Date(0).toISOString(); });
    assert.equal((await f.run({ store: createSandboxStore(f.storePath) })).status, 'ignored');
  } finally { release(); }
  assert.equal((await stale).error, 'sandbox_lease_lost');
  assert.equal((await f.get()).status, 'ignored', 'Stale catch must not overwrite the new lease owner');
  assert.equal(f.count('/uploads/files/create'), 1); assert.equal(f.count('/orders/create'), 1);
  assert.equal(f.storageCalls.filter(([op]) => op === 'upload').length, 1);
});

test('unsigned, wrong hash, live and mismatched PaymentIntent events cannot queue jobs', async t => {
  const f = await fixture(t);
  for (const verification of [{}, { ...f.verification, signatureVerified: false }, { ...f.verification, rawHash: 'invalid' }]) {
    await assert.rejects(handleSandboxEvent(f.signedEvent, f.stripe, f.store, verification), /Verified sandbox payment binding/);
    assert.equal(await f.get(), undefined);
  }
  await assert.rejects(handleSandboxEvent({ ...f.signedEvent, livemode: true }, f.stripe, f.store, f.verification), /Live events/);
  for (const [key, value] of [['livemode', true], ['status', 'processing'], ['amount_received', 1], ['currency', 'eur']]) {
    const previous = f.payment[key]; f.payment[key] = value;
    await assert.rejects(f.queue(), /Sandbox PaymentIntent mismatch/); f.payment[key] = previous;
  }
  assert.equal(await f.get(), undefined); assert.equal(f.calls.length, 0);
});

test('worker rejects unverified or live jobs before storage or supplier access', async t => {
  for (const change of [{ signatureVerified: false }, { livemode: true }, { isTestOrder: false }, { paymentIntentId: 'pi_bad-id' }]) {
    const f = await fixture(t); await f.queue(); await f.mutate(job => Object.assign(job, change));
    await assert.rejects(f.run(), /sandbox_unverified_payment/);
    assert.equal(f.calls.length, 0); assert.equal(f.storageCalls.length, 0);
  }
});

for (const scenario of ['wronghash', 'wrongowner', 'wrongprofile', 'wronggeometry', 'changedversion']) {
  test(`${scenario} is held before any PDF storage upload or supplier upload`, async t => {
    if (!needsProfile(t)) return;
    const f = await fixture(t); await f.queue(); let overrides;
    if (scenario === 'wronghash') f.objects.set(f.version.master_storage_path, Buffer.from('synthetic wrong master'));
    if (scenario === 'wrongowner') await f.mutate(job => { job.owner = randomUUID(); });
    if (scenario === 'wrongprofile') overrides = { profile: { path: color.path, bytes: Buffer.alloc(color.bytes.length) } };
    if (scenario === 'wronggeometry') {
      f.version.width_px = 31; await f.mutate(job => { job.items[0].width = 31; });
    }
    if (scenario === 'changedversion') f.version.content_hash = 'f'.repeat(64);
    const result = await f.run(overrides); assert.equal(result.held, true);
    const expected = { wronghash: 'sandbox_master_checksum_failed', wrongowner: 'sandbox_purchased_artwork_mismatch',
      wrongprofile: 'sandbox_processing_failed', wronggeometry: 'sandbox_master_dimensions_failed',
      changedversion: 'sandbox_purchased_artwork_mismatch' }[scenario];
    assert.equal(result.error, expected); assert.equal((await f.get()).status, 'held');
    assert.equal(f.calls.length, 0); assert.equal(f.storageCalls.filter(([op]) => op === 'upload').length, 0);
  });
}

test('Pending upload resumes without another upload and preserves original placement dimensions', async t => {
  if (!needsProfile(t)) return;
  const f = await fixture(t); await f.queue(); f.behavior.pending = true;
  assert.equal((await f.run()).pending, true); f.behavior.pending = false;
  await f.mutate(job => { job.nextAttemptAt = null; });
  assert.equal((await f.run({ store: createSandboxStore(f.storePath) })).status, 'ignored');
  assert.equal(f.count('/uploads/files/create'), 1); assert.equal(f.count('/orders/create'), 1);
  assert.equal(f.outgoing().items[0].productInfo.designs[0].overrides.width, printGeometry(size).canvasWidth);
});

for (const kind of ['upload', 'order']) {
  test(`ambiguous ${kind} is durably held; restart, webhook replay and manual requeue never duplicate`, async t => {
    if (!needsProfile(t)) return;
    const f = await fixture(t); await f.queue(); f.behavior[kind] = 'ambiguous';
    assert.equal((await f.run()).held, true);
    const held = await f.get();
    assert.ok(kind === 'upload' ? held.files[0].uploadStartedAt : held.orderStartedAt);
    await f.queue(); assert.deepEqual(await f.run({ store: createSandboxStore(f.storePath) }), { idle: true });
    f.behavior[kind] = 'success'; await f.mutate(job => { job.status = 'queued'; });
    const retried = await f.run({ store: createSandboxStore(f.storePath) });
    assert.equal(retried.error, `sandbox_${kind}_ambiguous_no_retry`);
    assert.equal(f.count('/uploads/files/create'), 1); assert.equal(f.count('/orders/create'), kind === 'order' ? 1 : 0);
    if (kind === 'order') {
      f.behavior.matches = true; await f.mutate(job => { job.status = 'queued'; });
      assert.equal((await f.run({ store: createSandboxStore(f.storePath) })).status, 'ignored');
      assert.equal(f.count('/orders/create'), 1);
    }
  });
}

for (const scenario of ['corruptOriginal', 'badSupplierDimensions', 'nonIgnored']) {
  test(`${scenario} holds before unsafe continuation`, async t => {
    if (!needsProfile(t)) return;
    const f = await fixture(t); await f.queue();
    if (scenario === 'badSupplierDimensions') f.behavior.dimensionDelta = 2;
    else f.behavior[scenario] = true;
    const result = await f.run(); assert.equal(result.held, true);
    assert.equal(result.error, { corruptOriginal: 'sandbox_supplier_original_checksum_failed',
      badSupplierDimensions: 'supplier_processed_dimensions_failed', nonIgnored: 'sandbox_order_not_ignored' }[scenario]);
    assert.equal(f.count('/orders/create'), scenario === 'nonIgnored' ? 1 : 0); assert.equal(f.count('/emails'), 0);
  });
}

test('Artelo processing never sends email, even with an approved sandbox sender', async t => {
  if (!needsProfile(t)) return;
  for (const scenario of ['unapproved', 'disabled', 'notAllowlisted', 'approved']) {
    const f = await fixture(t); await f.queue();
    if (scenario !== 'unapproved') await f.mutate(job => { job.customerEmail = mailEnv.SANDBOX_CONFIRMATION_EMAIL; });
    const configured = { ...env, ...mailEnv,
      ...(scenario === 'disabled' ? { COMMUNICATIONS_MODE: 'disabled' } : {}),
      ...(scenario === 'notAllowlisted' ? { RESEND_SANDBOX_RECIPIENTS: 'other@example.invalid' } : {}) };
    assert.equal((await f.run({ env: configured })).status, 'ignored');
    assert.equal(f.count('/emails'), 0);
    const email = (await f.get()).email;
    assert.equal(email.status, 'disabled');
    assert.equal(email.reason, 'legacy_email_replaced_by_durable_outbox');
    await f.queue(); await f.run({ env: configured, store: createSandboxStore(f.storePath) });
    assert.equal(f.count('/emails'), 0);
  }
});

test('createSandboxStore serializes independent instances and separate processes sharing one store', async t => {
  const f = await fixture(t);
  const increment = state => { state.counter = (state.counter || 0) + 1; };
  await Promise.all(Array.from({ length: 12 }, () => createSandboxStore(f.storePath)(increment)));
  const moduleUrl = new URL('../sandbox-commerce.mjs', import.meta.url).href;
  const code = `globalThis.fetch = () => { throw new Error('offline_network_forbidden'); };
    const { createSandboxStore } = await import(${JSON.stringify(moduleUrl)});
    const store = createSandboxStore(process.argv[1]);
    for (let i = 0; i < 8; i++) await store(async state => {
      const previous = state.counter || 0;
      await new Promise(resolve => setImmediate(resolve));
      state.counter = previous + 1;
    });`;
  const runChild = promisify(execFile);
  await Promise.all(Array.from({ length: 3 }, () => runChild(process.execPath,
    ['--input-type=module', '-e', code, f.storePath], { env: { APP_ENV: 'test', DOTENV_CONFIG_PATH: '/dev/null' },
      cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 15_000 })));
  assert.equal(await createSandboxStore(f.storePath)(state => state.counter), 36);
  await assert.rejects(access(`${f.storePath}.lock`), { code: 'ENOENT' });
  await assert.rejects(f.store(state => { state.counter = -1; throw new Error('synthetic_transaction_failure'); }), /synthetic_transaction_failure/);
  assert.equal(await f.store(state => state.counter), 36);
});

test('worker rejects missing signed-webhook provenance hash before upload', async t => {
  if (!needsProfile(t)) return;
  const f = await fixture(t); await f.queue(); await f.mutate(job => { delete job.webhookHash; });
  await assert.rejects(f.run(), /sandbox_unverified_payment/);
  assert.equal(f.count('/uploads/files/create'), 0);
});

test('sandboxArtwork rejects nonpositive personalized master geometry', async t => {
  const f = await fixture(t); f.version.width_px = -30; f.version.height_px = -40;
  await assert.rejects(sandboxArtwork({ db: f.client, ownedArtwork: async () => f.artwork }, f.owner, f.item),
    /sandbox_artwork_version_invalid/, 'Expected negative dimensions rejected; safe integers and 3:4 ratio alone admit -30 × -40');
});