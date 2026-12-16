import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sandboxEnabled, createSandboxStore, handleSandboxRequest, handleSandboxEvent } from '../sandbox-commerce.mjs';
import { publicCatalog } from '../catalog.mjs';
import { confirmationToken } from '../order-confirmation.mjs';

async function catalogDatabase(priceCents = 8900, standardShippingCents = 695, thresholdCents = 9900) {
  const catalog = await publicCatalog(null);
  const spec = catalog.sizes['12 × 16'];
  const rows = {
    product_variants: [{ id: randomUUID(), size: '12 × 16', frame: 'oak', price_cents: priceCents,
      currency: 'usd', available: true, frame_tier: 'standard', print_width_inches: spec.width,
      print_height_inches: spec.height, aspect_ratio: spec.aspectRatio, orientation: spec.orientation,
      target_ppi: spec.targetPpi, bleed_inches: spec.bleed, safe_margin_inches: spec.safeMargin }],
    cart_settings: { gallery_three_price_cents: 21900, standard_shipping_cents: standardShippingCents,
      free_shipping_threshold_cents: thresholdCents },
    commerce_settings: { shipping_approved_at: null, shipping_approved_by: null },
    artelo_variant_mappings: [], commerce_bundle_prices: [],
  };
  return { from: table => ({ select: () => ({ data: rows[table],
    maybeSingle: async () => ({ data: rows[table] }) }) }) };
}

const env = { APP_ENV: 'development', APP_URL: 'http://127.0.0.1:4242', STRIPE_SECRET_KEY: 'sk_test_fixture', STRIPE_SANDBOX_TEST_MODE: 'true' };
test('sandbox confirmation verifies intent on both read routes without settling receipts and preserves gross discounted pricing', async () => {
  const original = { ...process.env };
  Object.assign(process.env, env); delete process.env.VERCEL_ENV;
  const owner = randomUUID(), orderId = randomUUID();
  const receipt = { id: 'cs_test_confirm', orderId, owner, status: 'pending', currency: 'usd', expectedCents: 17295,
    subtotalCents: 17800, discountCents: 1200, shippingCents: 695,
    items: [{ designName: 'Pinned design', size: '12 × 16', frame: 'oak', quantity: 2, unitPriceCents: 8900, discountCents: 1200 }] };
  const state = { carts: {}, checkouts: { [receipt.id]: receipt }, events: {} };
  const remote = { id: receipt.id, livemode: false, metadata: { storefront: 'goodcompany-local-sandbox', owner },
    currency: 'usd', amount_subtotal: 16600, amount_total: 17295, payment_status: 'paid', payment_intent: { id: 'pi_confirm' },
    total_details: { amount_discount: 0, amount_shipping: 695, amount_tax: 0 } };
  const good = { id: 'pi_confirm', livemode: false, status: 'succeeded', amount: 17295, amount_received: 17295, currency: 'usd' };
  let intent = good, response, reads = 0, unavailable = false;
  const dependencies = { db: null, store: async work => work(state), guestSession: async () => ({ id: owner }), rateLimit: async () => {},
    sendJson: (_, code, value) => { assert.equal(code, 200); response = value; },
    stripe: { checkout: { sessions: { retrieve: async () => remote } }, paymentIntents: { retrieve: async id => {
      reads++; assert.equal(id, good.id); if (unavailable) throw new Error('private-provider-error'); return intent;
    } } } };
  const read = async pathname => {
    await handleSandboxRequest({ method: 'GET', headers: {} }, {}, new URL(pathname, env.APP_URL), dependencies);
    return response;
  };
  try {
    for (const route of [`/api/checkout-session?session_id=${receipt.id}`, `/api/orders/${orderId}`]) {
      intent = good;
      const result = await read(route);
      assert.equal(result.order.paymentStatus, 'paid'); assert.equal(receipt.status, 'pending');
      assert.equal(result.order.subtotalCents, 17800); assert.equal(result.order.discountCents, 1200);
      assert.equal(result.order.items[0].unitPriceCents, 8900); assert.equal(result.order.items[0].linePayableCents, 16600);
      assert.equal(result.order.subtotalCents - result.order.discountCents + result.order.shippingCents + result.order.taxCents, result.order.totalCents);
      for (const change of [{ id: 'pi_other' }, { status: 'processing' }, { livemode: true }, { livemode: undefined },
        { amount: 1 }, { amount_received: 1 }, { amount_received: undefined }, { currency: 'eur' }]) {
        intent = { ...good, ...change };
        assert.equal((await read(route)).order.paymentStatus, 'pending'); assert.equal(receipt.status, 'pending');
      }
      intent = good; unavailable = true;
      assert.equal((await read(route)).order.paymentStatus, 'pending'); unavailable = false;
      remote.payment_intent = null;
      assert.equal((await read(route)).order.paymentStatus, 'pending'); remote.payment_intent = good.id;
      remote.payment_status = 'unpaid';
      assert.equal((await read(route)).order.paymentStatus, 'pending'); remote.payment_status = 'paid';
      receipt.status = 'paid'; const before = reads;
      assert.equal((await read(route)).order.paymentStatus, 'paid'); assert.equal(reads, before);
      receipt.status = 'pending';
    }
    assert.equal(state.orders, undefined); assert.deepEqual(state.events, {});
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
  }
});
test('Artelo sandbox checkout requires ready personalized artwork, pins the purchased version and queues once from verified payment only', async () => {
  const original = { ...process.env };
  Object.assign(process.env, env, { STRIPE_WEBHOOK_SECRET: 'whsec_fixture', ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED: 'true',
    SESSION_HMAC_SECRET: 'fixture-only-confirmation-secret-at-least-32-characters',
    ARTELO_API_KEY: 'fixture-only', SANDBOX_CONFIRMATION_EMAIL: 'approved@example.invalid' });
  delete process.env.VERCEL_ENV;
  const owner = randomUUID(), photoId = randomUUID(), artworkId = randomUUID(), versionId = randomUUID();
  const state = { carts: {}, checkouts: {}, events: {} };
  const version = { id: versionId, artwork_id: artworkId, master_storage_path: 'private/master.png', preview_storage_path: 'private/art.webp',
    content_hash: 'a'.repeat(64), width_px: 30, height_px: 40 };
  const artwork = { id: artworkId, pet_photo_id: photoId, design_id: 'oil-0', generation_status: 'ready',
    preview_storage_path: version.preview_storage_path, print_source: { versionId, master: version.master_storage_path } };
  const catalogDb = await catalogDatabase();
  const db = { from(table) {
    if (table !== 'artwork_versions') return catalogDb.from(table);
    const query = { select() { return query; }, eq() { return query; }, single: async () => ({ data: version }) }; return query;
  } };
  let response, params, remote;
  const dependencies = { store: async work => work(state), db, guestSession: async () => ({ id: owner }), rateLimit: async () => {},
    gallerySnapshot: async () => ({}), signed: async (bucket, key) => `${bucket}:${key}`, DESIGN_IDS: new Set(['oil-0']),
    ownedPhoto: async () => ({ id: photoId, pet_id: randomUUID(), thumbnail_storage_path: 'private/photo.webp', validation_status: 'valid' }),
    ownedArtwork: async (id, artId) => { assert.equal(id, owner); assert.equal(artId, artworkId); return artwork; },
    sendJson: (res, code, value) => { response = value; },
    stripe: { checkout: { sessions: { create: async value => {
      params = structuredClone(value);
      remote = { id: 'cs_test_personalized', url: 'https://checkout.stripe.com/c/pay/test', livemode: false,
        amount_total: 9595, currency: 'usd', metadata: value.metadata, client_reference_id: value.client_reference_id, payment_status: 'unpaid' };
      return remote;
    }, retrieve: async () => remote } }, paymentIntents: { retrieve: async id => ({ id, livemode: false, status: 'succeeded', amount: 9595, amount_received: 9595,
      currency: 'usd', metadata: params.payment_intent_data.metadata }) } } };
  const request = async (pathname, method = 'GET', body) => {
    await handleSandboxRequest({ method, headers: { origin: env.APP_URL } }, {}, new URL(pathname, env.APP_URL),
      { ...dependencies, readBody: async () => Buffer.from(JSON.stringify(body)) }); return response;
  };
  try {
    const snapshot = await request('/api/gallery'); assert.equal(snapshot.sandbox.arteloTestOrders, true);
    const mutation = { type: 'add', mutationId: randomUUID(), revision: 0,
      item: { photoId, productId: 'oil-0', size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: false } };
    await assert.rejects(request('/api/gallery/cart', 'PUT', mutation), /personalized artwork/);
    mutation.item = { ...mutation.item, artworkId, artworkVersionId: versionId };
    const cart = await request('/api/gallery/cart', 'PUT', mutation);
    assert.equal(cart.items[0].artworkVersionId, versionId);
    assert.equal(cart.items[0].previewUrl, 'artworks:private/art.webp'); assert.equal(cart.items[0].masterStoragePath, undefined);
    await request('/api/create-checkout-session', 'POST', { revision: 1, mutationId: randomUUID() });
    assert.equal(params.metadata.artelo_test_order, 'true'); assert.equal(params.customer_email, 'approved@example.invalid');
    const receipt = state.checkouts[remote.id];
    assert.equal(receipt.items[0].masterHash, version.content_hash); assert.equal(receipt.arteloTest, true);
    state.carts[owner].items[0].frame = 'black'; // Purchased snapshot must not follow later bag edits.
    remote.payment_status = 'paid'; remote.payment_intent = 'pi_personalized';
    remote.customer_details = { email: 'approved@example.invalid' };
    remote.collected_information = { shipping_details: { name: 'Test Only', address: { line1: '100 Main St', city: 'Miami', state: 'FL', postal_code: '33101', country: 'US' } } };
    const event = { id: 'evt_personalized', type: 'checkout.session.completed', livemode: false, data: { object: remote } };
    await assert.rejects(handleSandboxEvent(event, dependencies.stripe, dependencies.store), /Verified sandbox payment binding/);
    assert.equal(state.orders, undefined);
    const proof = { signatureVerified: true, rawHash: 'b'.repeat(64) };
    await handleSandboxEvent(event, dependencies.stripe, dependencies.store, proof);
    await handleSandboxEvent({ ...event, id: 'evt_personalized_repeat' }, dependencies.stripe, dependencies.store, proof);
    assert.equal(Object.keys(state.orders).length, 1);
    const order = state.orders[receipt.orderId];
    assert.equal(order.paymentIntentId, 'pi_personalized'); assert.equal(order.items[0].frame, 'oak');
    assert.equal(order.items[0].artworkVersionId, versionId); assert.equal(order.analyticsExcluded, true);
    assert.equal(order.isTestOrder, true); assert.equal(order.status, 'queued');
    const confirmation = await request(`/api/checkout-session?session_id=${remote.id}`);
    assert.equal(confirmation.order.id, receipt.orderId);
    assert.equal(confirmation.order.items[0].frame, 'oak');
    assert.equal(confirmation.order.items[0].previewUrl, 'artworks:private/art.webp');
    assert.equal(confirmation.sandbox, true); assert.equal(confirmation.order.sandbox, true);
    assert.equal(confirmation.order.fulfillmentStatus, 'preparing');
    assert.equal(confirmation.order.confirmationEmailStatus, null);
    assert.doesNotMatch(JSON.stringify(confirmation), /arteloOrderId|arteloUploadIds|stripePaymentId|fulfillmentError|webhookHash|paymentIntentId|masterHash|leaseToken|#confirmation=/);
    const token = confirmationToken(receipt.orderId, receipt.orderId, order.createdAt);
    let guestReads = 0;
    const tokenDeps = { ...dependencies, guestSession: async () => { guestReads++; throw new Error('Guest session must not be required'); } };
    await handleSandboxRequest({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, {}, new URL(`/api/orders/${receipt.orderId}`, env.APP_URL), tokenDeps);
    assert.equal(response.order.id, receipt.orderId); assert.equal(guestReads, 0);
    assert.equal(response.sandbox, true); assert.equal(response.order.sandbox, true);
    for (const status of ['accepted','sent','delivered','sending','failed','bounced','complained','suppressed','held']) {
      for (const providerId of [null, ' ', randomUUID()]) {
        order.email = { status, providerId, recipient: 'approved@example.invalid', payload: { secret: 'private-secret' } };
        await handleSandboxRequest({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, {}, new URL(`/api/orders/${receipt.orderId}`, env.APP_URL), tokenDeps);
        assert.equal(response.order.confirmationEmailStatus, ['failed','bounced','complained','suppressed'].includes(status) ? 'failed'
          : ['accepted','sent','delivered'].includes(status) && providerId?.trim() ? 'sent' : null);
        assert.equal(response.order.email, 'approved@example.invalid');
        assert.doesNotMatch(JSON.stringify(response), /providerId|private-secret|payload/);
      }
    }
    assert.ok(!JSON.stringify(response).includes(token));
    await assert.rejects(handleSandboxRequest({ method: 'GET', headers: { authorization: `Bearer ${token}x` } }, {}, new URL(`/api/orders/${receipt.orderId}`, env.APP_URL), tokenDeps), e => e.statusCode === 404);
    assert.equal(guestReads, 0);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
  }
});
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
    metadata: { storefront: 'goodcompany-local-sandbox', owner }, amount_total: 9595 };
  const dependencies = { store: createSandboxStore(file), db: await catalogDatabase(),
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
    assert.equal(cart.subtotalCents, 8900); assert.equal(cart.shippingCents, 695);
    assert.equal(cart.estimatedTotalCents, 9595); assert.equal(cart.freeShippingRemainingCents, 1000);
    assert.equal((await request('/api/gallery/cart', 'PUT', mutation)).items[0].quantity, 1);
    await assert.rejects(request('/api/gallery/cart', 'PUT', { ...mutation, item: { ...mutation.item, quantity: 2 } }), /receipt changed/);
    dependencies.store = createSandboxStore(file);
    assert.equal((await request('/api/gallery/cart')).items.length, 1);
    const checkout = { revision: 1, mutationId: randomUUID() };
    await assert.rejects(request('/api/create-checkout-session', 'POST', checkout), /Lost response/);
    assert.equal((await request('/api/create-checkout-session', 'POST', checkout)).sandbox, true);
    assert.deepEqual(calls[0], calls[1]); assert.equal(calls[0].params.payment_method_types, undefined);
    assert.equal(calls[0].params.metadata.no_fulfillment, 'true');
    assert.deepEqual(calls[0].params.line_items[0].price_data.product_data, {
      name: 'The Martini — framed pet artwork',
      description: '12 × 16 inch print · Natural oak frame. Test payment only; no print order or fulfillment.',
    });
    assert.equal(calls[0].params.shipping_options[0].shipping_rate_data.fixed_amount.amount, 695);
    // A settings change must not alter an already reserved idempotent attempt.
    dependencies.db = await catalogDatabase(8900, 1250, 5000);
    assert.equal((await request('/api/create-checkout-session', 'POST', checkout)).sandbox, true);
    assert.equal(calls.length, 2);
    sessionOwner = stranger;
    await assert.rejects(request('/api/checkout-session?session_id=cs_test_fixture'), /not found/);
    assert.equal((await request('/api/gallery/cart')).items.length, 0);
    sessionOwner = owner;
    remote.payment_status = 'paid';
    const unverified = await request('/api/checkout-session?session_id=cs_test_fixture');
    assert.equal(unverified.webhookConfirmed, false);
    assert.equal(unverified.paymentStatus, 'pending');
    remote.payment_intent = 'pi_fixture';
    dependencies.stripe.paymentIntents = { retrieve: async id => ({ id, livemode: false, status: 'succeeded',
      amount: 9595, amount_received: 9595, currency: 'usd' }) };
    const verified = await request('/api/checkout-session?session_id=cs_test_fixture');
    assert.equal(verified.paymentStatus, 'paid'); assert.equal(verified.webhookConfirmed, false);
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

test('sandbox shipping uses the configured threshold for estimates and Checkout, and fails closed without rates', async () => {
  const original = { ...process.env };
  Object.assign(process.env, env, { STRIPE_WEBHOOK_SECRET: 'whsec_fixture' });
  delete process.env.VERCEL_ENV;
  let response, params, expectedCents;
  const owner = randomUUID();
  const dependencies = { guestSession: async () => ({ id: owner }), rateLimit: async () => {},
    signed: async () => 'https://storage.invalid/thumbnail',
    sendJson: (res, code, value) => { response = value; },
    stripe: { checkout: { sessions: { create: async value => {
      params = value;
      return { id: 'cs_test_boundary', url: 'https://checkout.stripe.com/c/pay/cs_test_boundary',
        livemode: false, metadata: value.metadata, amount_total: expectedCents, currency: 'usd' };
    } } } } };
  const request = async (pathname, method = 'GET', body) => {
    await handleSandboxRequest({ method, headers: { origin: env.APP_URL } }, {}, new URL(pathname, env.APP_URL),
      { ...dependencies, readBody: async () => Buffer.from(JSON.stringify(body)) });
    return response;
  };
  try {
    for (const [basePrice, rate, threshold, shipping, digitalAddon = false] of [[8900, 695, 9900, 695], [9899, 695, 9900, 695],
      [9900, 695, 9900, 0], [9901, 695, 9900, 0], [13900, 695, 9900, 0], [8900, 1250, 10000, 1250], [8900, 695, 9900, 0, true]]) {
      const price = basePrice + (digitalAddon ? 1500 : 0);
      const state = { carts: { [owner]: { id: randomUUID(), revision: 1, receipts: {}, items: [
        { id: randomUUID(), size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon, thumbnailPath: 'private/source.webp' },
      ] } }, checkouts: {}, events: {} };
      dependencies.store = async work => work(state);
      dependencies.db = await catalogDatabase(basePrice, rate, threshold);
      const cart = await request('/api/gallery/cart');
      assert.equal(cart.shippingCents, shipping); assert.equal(cart.shippingVerified, true);
      assert.equal(cart.totalCents, price); assert.equal(cart.estimatedTotalCents, price + shipping);
      assert.equal(cart.freeShippingEligible, price >= threshold);
      assert.equal(cart.freeShippingRemainingCents, Math.max(0, threshold - price));
      expectedCents = price + shipping;
      await request('/api/create-checkout-session', 'POST', { revision: 1, mutationId: randomUUID() });
      assert.equal(params.shipping_options[0].shipping_rate_data.fixed_amount.amount, shipping);
      assert.equal(params.shipping_options[0].shipping_rate_data.display_name, shipping ? 'Standard shipping' : 'Free shipping');
    }
    dependencies.db = null;
    const cart = await request('/api/gallery/cart');
    assert.equal(cart.shippingVerified, false); assert.equal(cart.shippingCents, null);
    assert.equal(cart.estimatedTotalCents, null); assert.equal(cart.freeShippingRemainingCents, null);
    await assert.rejects(request('/api/create-checkout-session', 'POST',
      { revision: 1, mutationId: randomUUID() }), /shipping rates are unavailable/);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
    Object.assign(process.env, original);
  }
});