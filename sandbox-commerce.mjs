import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { appEnvironment } from './environment.mjs';
import { PhotoError } from './photo-processing.mjs';
import { publicCatalog, resolveVariant } from './catalog.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION = /^cs_test_[a-zA-Z0-9]+$/;
const marker = 'goodcompany-local-sandbox';
const events = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed', 'checkout.session.expired']);

export function sandboxEnabled(env = process.env) {
  if (env.STRIPE_SANDBOX_TEST_MODE !== 'true' || env.VERCEL_ENV ||
      !['development', 'test'].includes(appEnvironment(env)) ||
      !/^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY || '')) return false;
  try {
    const url = new URL(env.APP_URL || 'http://127.0.0.1:4242');
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  } catch { return false; }
}

// Separate durable development receipts; never insert fake approved artwork,
// supplier mappings, production orders or fulfillment jobs into Supabase.
export function createSandboxStore(file = path.join(process.cwd(), '.local', 'stripe-sandbox-bags.json')) {
  let tail = Promise.resolve();
  return work => {
    const task = tail.then(async () => {
      let state;
      try { state = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; state = { carts: {}, checkouts: {}, events: {} }; }
      const result = await work(state);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
      await rename(temp, file);
      return result;
    });
    tail = task.catch(() => {});
    return task;
  };
}

const defaultStore = createSandboxStore();
function bag(state, owner) {
  return state.carts[owner] ||= { id: randomUUID(), revision: 0, items: [], receipts: {} };
}
function fail(message, status = 400, code = 'sandbox_failed') { throw new PhotoError(message, status, code); }

async function cartView(cart, dependencies) {
  const { db, signed } = dependencies;
  const catalog = await publicCatalog(db);
  const items = await Promise.all(cart.items.map(async item => {
    const variant = resolveVariant(catalog, item.size, item.frame);
    const available = Boolean(variant && Number.isSafeInteger(variant.priceCents) && variant.priceCents > 0);
    return { ...item, unitPriceCents: available ? variant.priceCents : 0,
      previewUrl: await signed('pet-photos', item.thumbnailPath), available,
      artworkAvailable: available, variantAvailable: available, sandbox: true };
  }));
  items.forEach(item => { delete item.thumbnailPath; });
  const subtotalCents = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  return { id: cart.id, revision: cart.revision, items, currency: 'usd', subtotalCents,
    discountCents: 0, totalCents: subtotalCents, estimatedTotalCents: subtotalCents,
    shippingCents: 0, shippingVerified: true, taxCents: 0, notices: [],
    digitalAddonPriceCents: null, bundleSuggestions: [], sandbox: true };
}

export async function handleSandboxRequest(request, response, url, dependencies) {
  if (!sandboxEnabled()) return false;
  const paths = ['/api/gallery', '/api/gallery/cart', '/api/create-checkout-session', '/api/checkout-session'];
  if (!paths.includes(url.pathname)) return false;
  if (request.method !== 'GET' && request.headers.origin !== new URL(process.env.APP_URL).origin) fail('Request must come from this storefront.', 403);
  const { guestSession, gallerySnapshot, readBody, sendJson, ownedPhoto, DESIGN_IDS, db, stripe, rateLimit } = dependencies;
  const store = dependencies.store || defaultStore;
  const session = await guestSession(request, response, request.method === 'GET' && url.pathname === '/api/gallery');
  await rateLimit(`sandbox:${session.id}`, 60, 60);
  if (request.method === 'GET' && url.pathname === '/api/gallery') {
    const snapshot = await gallerySnapshot(session);
    snapshot.sandbox = { enabled: true, webhookReady: Boolean(process.env.STRIPE_WEBHOOK_SECRET) };
    snapshot.persistentCart = await store(state => cartView(bag(state, session.id), dependencies));
    sendJson(response, 200, snapshot); return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/gallery/cart') {
    sendJson(response, 200, await store(state => cartView(bag(state, session.id), dependencies))); return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/checkout-session') {
    const id = url.searchParams.get('session_id');
    if (!SESSION.test(id || '')) fail('Invalid test Checkout session.', 400);
    const result = await store(async state => {
      const receipt = state.checkouts[id];
      if (!receipt || receipt.owner !== session.id) fail('Test checkout not found.', 404);
      const remote = await stripe.checkout.sessions.retrieve(id);
      if (remote.livemode !== false || remote.metadata?.storefront !== marker) fail('Not a sandbox checkout.', 400);
      return { sandbox: true, paymentStatus: receipt.status, orderStatus: receipt.status,
        stripePaymentStatus: remote.payment_status, webhookConfirmed: receipt.status === 'paid', noFulfillment: true };
    });
    sendJson(response, 200, result); return true;
  }
  let body;
  try { body = JSON.parse((await readBody(request)).toString()); } catch { fail('Invalid test bag request.'); }
  if (!body || !UUID.test(body.mutationId || '') || !Number.isSafeInteger(body.revision)) fail('Invalid test bag receipt.');
  if (request.method === 'PUT' && url.pathname === '/api/gallery/cart') {
    const result = await store(async state => {
      const cart = bag(state, session.id);
      const hash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      if (cart.receipts[body.mutationId]) {
        if (cart.receipts[body.mutationId] !== hash) fail('Test bag receipt changed.', 409);
        return cartView(cart, dependencies);
      }
      if (body.revision !== cart.revision) {
        const error = new PhotoError('Test bag changed. Refresh and retry.', 409, 'revision_conflict');
        throw error;
      }
      if (Object.keys(cart.receipts).length >= 1000 || cart.items.length >= 50) fail('Test bag limit reached.', 429);
      if (body.type === 'add') {
        const item = body.item;
        if (!item || !UUID.test(item.photoId || '') || !DESIGN_IDS.has(item.productId) || item.quantity !== 1 || item.digitalAddon !== false) fail('Choose an uploaded photo and design for this test.');
        const photo = await ownedPhoto(session.id, item.photoId);
        if (!photo.thumbnail_storage_path || ['failed', 'invalid', 'processing'].includes(photo.validation_status)) fail('Save your photo before testing the bag.', 409);
        const variant = resolveVariant(await publicCatalog(db), item.size, item.frame);
        if (!variant || !Number.isSafeInteger(variant.priceCents) || variant.priceCents <= 0) fail('Unknown test size or frame.');
        const existing = cart.items.find(row => row.photoId === item.photoId && row.productId === item.productId && row.size === item.size && row.frame === item.frame);
        if (existing) { if (existing.quantity >= 99) fail('Quantity limit reached.'); existing.quantity++; }
        else cart.items.push({ id: randomUUID(), photoId: photo.id, petId: photo.pet_id,
          productId: item.productId, petName: 'Your pet', thumbnailPath: photo.thumbnail_storage_path,
          size: item.size, frame: item.frame, quantity: 1, digitalAddon: false });
      } else if (body.type === 'remove' || body.type === 'update') {
        const item = cart.items.find(item => item.id === body.itemId);
        if (!item) fail('Test bag item not found.', 404);
        if (body.type === 'remove') cart.items = cart.items.filter(row => row !== item);
        else {
          const update = body.item;
          if (!update || Object.keys(update).some(key => !['quantity', 'size', 'frame', 'digitalAddon'].includes(key))) fail('Invalid test bag update.');
          if (update.digitalAddon === true || (update.quantity !== undefined && (!Number.isInteger(update.quantity) || update.quantity < 1 || update.quantity > 99))) fail('Invalid test quantity or add-on.');
          if (!resolveVariant(await publicCatalog(db), update.size || item.size, update.frame || item.frame)) fail('Unknown test size or frame.');
          Object.assign(item, update);
        }
      } else fail('Only single-item test purchases are supported.');
      cart.revision++; cart.receipts[body.mutationId] = hash;
      return cartView(cart, dependencies);
    });
    sendJson(response, 200, result); return true;
  }
  if (request.method === 'POST' && url.pathname === '/api/create-checkout-session') {
    if (!process.env.STRIPE_WEBHOOK_SECRET) fail('Start the sandbox webhook listener before checkout.', 503);
    // Persist the exact price/parameter snapshot before calling Stripe. A lost
    // response must retry the same idempotency key with identical parameters.
    const requestKey = `${session.id}:${body.mutationId}`;
    await store(async state => {
      state.requests ||= {};
      const cart = bag(state, session.id);
      if (body.revision !== cart.revision) fail('Test bag changed. Refresh before checkout.', 409, 'revision_conflict');
      const previous = state.requests[requestKey];
      if (previous) {
        if (previous.revision !== cart.revision || Date.now() - previous.createdAt > 23 * 60 * 60 * 1000) fail('This test checkout needs a new bag revision.', 409);
        return;
      }
      const view = await cartView(cart, dependencies);
      if (!view.items.length || view.items.some(item => !item.available)) fail('Review your test bag before checkout.', 409);
      if (view.totalCents > 100000) fail('Test checkout is limited to $1,000 simulated.');
      const suffix = Array.from(randomBytes(8), n => String.fromCharCode(97 + n % 26)).join('');
      state.requests[requestKey] = { revision: cart.revision, expectedCents: view.totalCents, createdAt: Date.now(), params: {
        mode: 'payment',
        shipping_address_collection: { allowed_countries: ['US'] },
        line_items: view.items.map(item => ({ quantity: item.quantity, price_data: { currency: 'usd', unit_amount: item.unitPriceCents,
          product_data: { name: `TEST ONLY — ${item.productId} · ${item.size} · ${item.frame}`,
            description: 'Simulated payment for a photo framing preview. No print order or fulfillment.' } } })),
        integration_identifier: `goodcompany-local-sandbox-${suffix}`,
        metadata: { storefront: marker, no_fulfillment: 'true', owner: session.id },
        payment_intent_data: { metadata: { storefront: marker, no_fulfillment: 'true' } },
        success_url: `${process.env.APP_URL}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${process.env.APP_URL}/?checkout=cancel`,
      } };
    });
    const result = await store(async state => {
      const cart = bag(state, session.id);
      if (cart.revision !== body.revision) fail('Test bag changed. Refresh before checkout.', 409, 'revision_conflict');
      const view = await cartView(cart, dependencies);
      if (!view.items.length || view.items.some(item => !item.available)) fail('Review your test bag before checkout.', 409);
      if (view.totalCents > 100000) fail('Test checkout is limited to $1,000 simulated.');
      const previous = Object.values(state.checkouts).find(row => row.owner === session.id && row.requestId === body.mutationId);
      if (previous) {
        if (previous.revision !== cart.revision) fail('Test checkout receipt changed.', 409);
        const remote = await stripe.checkout.sessions.retrieve(previous.id);
        if (remote.livemode !== false || !SESSION.test(remote.id) || remote.metadata?.storefront !== marker ||
          remote.metadata?.owner !== session.id || remote.amount_total !== previous.expectedCents || remote.currency !== previous.currency ||
          !remote.url?.startsWith('https://checkout.stripe.com/')) fail('Unexpected sandbox checkout receipt.', 503);
        if (remote.status !== 'open' || !remote.url) fail('This test checkout is closed. Refresh the bag.', 409);
        return { url: remote.url, sandbox: true };
      }
      const reservation = state.requests[requestKey];
      const remote = await stripe.checkout.sessions.create(reservation.params,
        { idempotencyKey: `sandbox-bag-${session.id}-${body.mutationId}` });
        if (remote.livemode !== false || !SESSION.test(remote.id) || !remote.url?.startsWith('https://checkout.stripe.com/') ||
          remote.metadata?.storefront !== marker || remote.metadata?.owner !== session.id ||
          remote.amount_total !== reservation.expectedCents || remote.currency !== 'usd') fail('Unexpected sandbox checkout response.', 503);
      state.checkouts[remote.id] = { id: remote.id, owner: session.id, revision: cart.revision,
        requestId: body.mutationId, status: 'pending', expectedCents: reservation.expectedCents, currency: 'usd' };
      return { url: remote.url, sandbox: true };
    });
    sendJson(response, 200, result); return true;
  }
  fail('Unsupported sandbox request.', 405);
}

export async function handleSandboxEvent(event, stripe, store = defaultStore) {
  const object = event.data?.object;
  if (object?.metadata?.storefront !== marker) return false;
  if (!sandboxEnabled() || event.livemode !== false || object.livemode !== false) fail('Live events cannot enter the sandbox.', 400);
  if (!events.has(event.type)) return true;
  return store(async state => {
    const receipt = state.checkouts[object.id];
    if (!receipt) fail('Sandbox receipt not found; retry webhook.', 503);
    if (state.events[event.id]) return true;
    const remote = await stripe.checkout.sessions.retrieve(object.id);
    if (remote.livemode !== false || remote.metadata?.owner !== receipt.owner || remote.metadata?.storefront !== marker ||
        remote.amount_total !== receipt.expectedCents || remote.currency !== receipt.currency) fail('Sandbox payment does not match its receipt.', 400);
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) && remote.payment_status === 'paid') receipt.status = 'paid';
    else if (receipt.status !== 'paid' && event.type === 'checkout.session.async_payment_failed') receipt.status = 'failed';
    else if (receipt.status !== 'paid' && event.type === 'checkout.session.expired') receipt.status = 'expired';
    state.events[event.id] = { type: event.type, sessionId: object.id };
    // The test bag stays intact. No production order/stock/email/print mutations.
    return true;
  });
}