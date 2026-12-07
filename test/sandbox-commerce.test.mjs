import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sandboxEnabled, createSandboxStore, handleSandboxRequest, handleSandboxEvent } from '../sandbox-commerce.mjs';

const env = { APP_ENV: 'development', APP_URL: 'http://127.0.0.1:4242', STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_SANDBOX_TEST_MODE: 'true' };
test('sandbox requires explicit local development/test environment and test-only keys', () => {
  assert.equal(sandboxEnabled(env), true);
  for (const override of [{ STRIPE_SANDBOX_TEST_MODE: 'false' }, { STRIPE_SECRET_KEY: 'sk_live_fixture' },
    { STRIPE_SECRET_KEY: '' }, { APP_ENV: 'production' }, { APP_ENV: 'preview' }, { VERCEL_ENV: 'development' },
    { APP_URL: 'https://example.com' }, { APP_URL: 'http://example.com' }]) assert.equal(sandboxEnabled({ ...env, ...override }), false);
});

test('sandbox bag is durable, owner-scoped, validates photos, pins checkout retries and settles signed events without production orders', async () => {
  const original = { ...process.env };
  Object.assign(process.env, env, { STRIPE_WEBHOOK_SECRET: 'whsec_fixture' });
  delete process.env.VERCEL_ENV;
  const dir = await mkdtemp(path.join(tmpdir(), 'goodcompany-sandbox-test-'));
  const file = path.join(dir, 'bags.json');
  const owner = randomUUID(), stranger = randomUUID(), photoId = randomUUID();
  let sessionOwner = owner, failCreate = true, calls = [], response;
  const remote = { id: 'cs_test_fixture', url: 'https://checkout.stripe.com/c/pay/cs_test_fixture',
    status: 'open', payment_status: 'unpaid', livemode: false, currency: 'usd',
    metadata: { storefront: 'goodcompany-local-sandbox', owner }, amount_total: 8900 };
  const dependencies = { store: createSandboxStore(file), db: null,
    guestSession: async () => ({ id: sessionOwner }), gallerySnapshot: async () => ({ photos: [], artworks: [] }),
    rateLimit: async () => {}, signed: async () => 'https://storage.invalid/thumbnail',
    ownedPhoto: async (id, photo) => { assert.equal(id, owner); assert.equal(photo, photoId); return { id: photo, pet_id: randomUUID(), thumbnail_storage_path: 'private/source.webp', validation_status: 'queued' }; },
    DESIGN_IDS: new Set(['oil-0']), sendJson: (res, code, value) => { response = { code, value }; },
    stripe: { checkout: { sessions: {
      create: async (params, options) => { calls.push({ params: structuredClone(params), options }); if (failCreate) { failCreate = false; throw new Error('Lost response'); } return remote; },
      retrieve: async () => remote,
    } } },
  };
  const request = async (pathname, method = 'GET', body) => {
    response = null;
    await handleSandboxRequest({ method, headers: { origin: env.APP_URL } }, {}, new URL(pathname, env.APP_URL),
      { ...dependencies, readBody: async () => Buffer.from(JSON.stringify(body)) });
    return response.value;
  };
  try {
    const snapshot = await request('/api/gallery');
    assert.equal(snapshot.sandbox.enabled, true); assert.equal(snapshot.persistentCart.items.length, 0);
    const mutation = { type: 'add', mutationId: randomUUID(), revision: 0,
      item: { photoId, productId: 'oil-0', size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: false } };
    const cart = await request('/api/gallery/cart', 'PUT', mutation);
    assert.equal(cart.revision, 1); assert.equal(cart.items[0].sandbox, true); assert.equal(cart.items[0].artworkId, undefined);
    assert.equal((await request('/api/gallery/cart', 'PUT', mutation)).items[0].quantity, 1);
    await assert.rejects(request('/api/gallery/cart', 'PUT', { ...mutation, item: { ...mutation.item, quantity: 2 } }), /receipt changed/);
    dependencies.store = createSandboxStore(file);
    assert.equal((await request('/api/gallery/cart')).items.length, 1);
    const checkout = { revision: 1, mutationId: randomUUID() };
    await assert.rejects(request('/api/create-checkout-session', 'POST', checkout), /Lost response/);
    assert.equal((await request('/api/create-checkout-session', 'POST', checkout)).sandbox, true);
    assert.deepEqual(calls[0], calls[1]); assert.equal(calls[0].params.payment_method_types, undefined);
    assert.equal(calls[0].params.metadata.no_fulfillment, 'true');
    sessionOwner = stranger;
    await assert.rejects(request('/api/checkout-session?session_id=cs_test_fixture'), /not found/);
    assert.equal((await request('/api/gallery/cart')).items.length, 0);
    sessionOwner = owner;
    remote.payment_status = 'paid';
    assert.equal((await request('/api/checkout-session?session_id=cs_test_fixture')).webhookConfirmed, false);
    const event = { id: 'evt_test', type: 'checkout.session.completed', livemode: false, data: { object: remote } };
    await handleSandboxEvent(event, dependencies.stripe, dependencies.store);
    await handleSandboxEvent(event, dependencies.stripe, dependencies.store);
    assert.equal((await request('/api/checkout-session?session_id=cs_test_fixture')).webhookConfirmed, true);
    assert.equal((await request('/api/gallery/cart')).items.length, 1);
    await assert.rejects(handleSandboxEvent({ ...event, livemode: true }, dependencies.stripe, dependencies.store), /Live events/);
    assert.equal(await handleSandboxEvent({ ...event, data: { object: { metadata: { storefront: 'goodcompanyart' } } } }, dependencies.stripe, dependencies.store), false);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
    await rm(dir, { recursive: true, force: true });
  }
});