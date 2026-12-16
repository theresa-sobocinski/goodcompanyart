import { checkoutBranding } from './checkout-branding.mjs';
import { readFile, writeFile, mkdir, rename, open, unlink } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import path from 'node:path';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { appEnvironment } from './environment.mjs';
import { PhotoError } from './photo-processing.mjs';
import { publicCatalog, resolveVariant } from './catalog.mjs';
import { checkoutProductDisplay } from './cart.mjs';
import { sandboxArteloEnabled, sandboxArtwork } from './sandbox-policy.mjs';
import { confirmationCredential, confirmationAddress, confirmationProgress, confirmationEmailStatus, confirmationEmailDelivery } from './order-confirmation.mjs';
import { sandboxEmailEnabled, sandboxEmailEvidence, enqueueSandboxEmail, sandboxEmailStatus } from './sandbox-email.mjs';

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

// Separate durable development receipts; email-only sandbox snapshots may enter
// Supabase, never production orders, financial records or fulfillment jobs.
export function createSandboxStore(file = path.join(process.cwd(), '.local', 'stripe-sandbox-bags.json')) {
  let tail = Promise.resolve();
  return work => {
    const task = tail.then(async () => {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      let lock;
      for (let attempt = 0; !lock; attempt++) {
        try { lock = await open(`${file}.lock`, 'wx', 0o600); }
        catch (error) { if (error.code !== 'EEXIST' || attempt >= 300) throw error; await pause(100); }
      }
      try {
      let state;
      try { state = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; state = { carts: {}, checkouts: {}, events: {} }; }
      const result = await work(state);
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${randomUUID()}.tmp`;
      const saved = await open(temp, 'wx', 0o600);
      try { await saved.writeFile(JSON.stringify(state)); await saved.sync(); } finally { await saved.close(); }
      await rename(temp, file);
      return result;
      } finally { await lock.close(); await unlink(`${file}.lock`); }
    });
    tail = task.catch(() => {});
    return task;
  };
}

export const defaultSandboxStore = createSandboxStore();
const defaultStore = defaultSandboxStore;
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
    return { ...item, unitPriceCents: available ? variant.priceCents + (item.digitalAddon ? 1500 : 0) : 0,
      previewUrl: await signed(item.previewStoragePath ? 'artworks' : 'pet-photos', item.previewStoragePath || item.thumbnailPath), available,
      artworkAvailable: available, variantAvailable: available, sandbox: true };
  }));
  items.forEach(item => { for (const key of ['thumbnailPath', 'masterStoragePath', 'previewStoragePath', 'masterHash', 'width', 'height']) delete item[key]; });
  const subtotalCents = items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
  // Simulate the configured retail shipping policy, not unconditional free
  // shipping. This does not approve production supplier/fulfillment policy.
  const { standardShippingCents, freeShippingThresholdCents } = catalog.settings;
  const shippingVerified = [standardShippingCents, freeShippingThresholdCents]
    .every(value => Number.isSafeInteger(value) && value >= 0);
  const shippingCents = shippingVerified
    ? subtotalCents >= freeShippingThresholdCents ? 0 : standardShippingCents : null;
  return { id: cart.id, revision: cart.revision, items, currency: 'usd', subtotalCents,
    discountCents: 0, totalCents: subtotalCents,
    estimatedTotalCents: shippingVerified ? subtotalCents + shippingCents : null,
    shippingCents, shippingVerified, taxCents: 0, notices: [],
    freeShippingEligible: shippingVerified && subtotalCents >= freeShippingThresholdCents,
    freeShippingRemainingCents: shippingVerified ? Math.max(0, freeShippingThresholdCents - subtotalCents) : null,
    digitalAddonPriceCents: 1500, bundleSuggestions: [], sandbox: true };
}

async function confirmationView(receipt, remote, order, dependencies) {
  // Every displayed Stripe value comes from a retrieved, bound test session.
  if (remote.id !== receipt.id || remote.livemode !== false || remote.metadata?.storefront !== marker
    || remote.metadata?.owner !== receipt.owner || remote.amount_total !== receipt.expectedCents || remote.currency !== receipt.currency) fail('Order confirmation is temporarily unavailable.', 503);
  const catalog = await publicCatalog(dependencies.db);
  const items = await Promise.all((receipt.items || []).map(async item => {
    let previewUrl = null;
    try { if (item.previewStoragePath) previewUrl = await dependencies.signed('artworks', item.previewStoragePath); } catch {}
    return { designName: item.designName || checkoutProductDisplay(item, catalog, true).name.split(' — ')[0],
      petName: item.petName, size: item.size, frame: item.frame, quantity: item.quantity, digitalAddon: item.digitalAddon === true,
      unitPriceCents: item.unitPriceCents ?? null, discountCents: item.discountCents ?? 0,
      linePayableCents: item.linePayableCents ?? (Number.isSafeInteger(item.unitPriceCents)
        ? item.unitPriceCents * item.quantity - (item.discountCents ?? 0) : null), previewUrl };
  }));
  const shipping = remote.collected_information?.shipping_details || remote.shipping_details;
  let paid = receipt.status === 'paid';
  // A return-page flag is not settlement evidence. Keep this read-only and
  // retain durable webhook receipts (including legacy offline receipts).
  if (!paid && remote.payment_status === 'paid' && Number.isSafeInteger(remote.amount_total)) {
    const intentId = typeof remote.payment_intent === 'string' ? remote.payment_intent : remote.payment_intent?.id;
    if (/^pi_[a-zA-Z0-9]+$/.test(intentId || '')) {
      try {
        const intent = await dependencies.stripe.paymentIntents.retrieve(intentId);
        paid = intent.id === intentId && intent.status === 'succeeded' && intent.livemode === false
          && intent.amount === remote.amount_total && intent.amount_received === remote.amount_total && intent.currency === remote.currency;
      } catch { /* Missing evidence leaves the receipt status unchanged. */ }
    }
  }
  const emailEvidence = receipt.email ? await sandboxEmailStatus(dependencies.client, receipt.orderId, receipt.email) : order?.email;
  const delivery = confirmationEmailDelivery(emailEvidence || receipt.email);
  return { id: receipt.orderId, orderNumber: receipt.orderId ? `GC-${receipt.orderId.slice(0,8).toUpperCase()}` : null,
    createdAt: Number.isSafeInteger(remote.created) ? new Date(remote.created * 1000).toISOString() : receipt.createdAt || order?.createdAt || null,
    paymentStatus: paid ? 'paid' : receipt.status || 'pending',
    fulfillmentStatus: confirmationProgress(order?.supplierStatus, order?.status === 'held', order?.status),
    confirmationEmailStatus: confirmationEmailStatus(emailEvidence), sandbox: true,
    confirmationEmailDeliveryStatus: delivery.deliveryStatus,
    confirmationEmailAcceptedAt: delivery.acceptedAt, confirmationEmailDeliveredAt: delivery.deliveredAt,
    // Checkout unit amounts already include our allocated retail discount;
    // the receipt preserves gross prices and the actual discount for display.
    items, currency: remote.currency, subtotalCents: receipt.subtotalCents ?? remote.amount_subtotal ?? null,
    discountCents: receipt.discountCents ?? remote.total_details?.amount_discount ?? null,
    shippingCents: remote.total_details?.amount_shipping ?? remote.shipping_cost?.amount_total ?? receipt.shippingCents ?? null,
    taxCents: remote.total_details?.amount_tax ?? null, totalCents: remote.amount_total,
    email: remote.customer_details?.email || remote.customer_email || order?.customerEmail || null,
    shippingAddress: confirmationAddress(shipping ? { ...shipping.address, name: shipping.name } : order?.shippingAddress),
    productionEstimate: 'Sandbox test only; no manufacturing or shipping.',
    deliveryEstimate: 'Sandbox test only; no delivery is scheduled.', supportEmail: process.env.COMMERCE_SUPPORT_EMAIL || null };
}

export async function handleSandboxRequest(request, response, url, dependencies) {
  if (!sandboxEnabled()) return false;
  const paths = ['/api/gallery', '/api/gallery/cart', '/api/create-checkout-session', '/api/checkout-session'];
  const orderRoute = request.method === 'GET' && /^\/api\/orders\/[a-f0-9-]+$/i.test(url.pathname);
  if (!paths.includes(url.pathname) && !orderRoute) return false;
  if (request.method !== 'GET' && request.headers.origin !== new URL(process.env.APP_URL).origin) fail('Request must come from this storefront.', 403);
  const { guestSession, gallerySnapshot, readBody, sendJson, ownedPhoto, DESIGN_IDS, db, stripe, rateLimit } = dependencies;
  const store = dependencies.store || defaultStore;
  const orderId = orderRoute ? url.pathname.split('/').at(-1) : null;
  const token = orderRoute ? confirmationCredential(request, orderId) : null;
  const session = token ? null : await guestSession(request, response, request.method === 'GET' && url.pathname === '/api/gallery');
  await rateLimit(`sandbox:${token ? orderId : session.id}`, 60, 60);
  if (orderRoute) {
    const result = await store(async state => {
      const receipt = Object.values(state.checkouts).find(row => row.orderId === orderId);
      // Unknown local orders may be genuine production DB orders in test mode.
      if (!receipt) return null;
      if (!token && receipt.owner !== session.id) fail('Order not found.', 404);
      const remote = await stripe.checkout.sessions.retrieve(receipt.id);
      return { sandbox: true, order: await confirmationView(receipt, remote, state.orders?.[orderId], dependencies) };
    });
    if (!result) return false;
    sendJson(response, 200, result); return true;
  }
  if (request.method === 'GET' && url.pathname === '/api/gallery') {
    const snapshot = await gallerySnapshot(session);
    snapshot.sandbox = { enabled: true, webhookReady: Boolean(process.env.STRIPE_WEBHOOK_SECRET), arteloTestOrders: sandboxArteloEnabled() };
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
      const order = state.orders?.[receipt.orderId];
      const confirmation = await confirmationView(receipt, remote, order, dependencies);
      return { sandbox: true, paymentStatus: confirmation.paymentStatus, orderStatus: confirmation.paymentStatus,
        webhookConfirmed: receipt.status === 'paid', fulfillmentStatus: confirmation.fulfillmentStatus, order: confirmation };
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
        if (!item || !UUID.test(item.photoId || '') || !DESIGN_IDS.has(item.productId) || item.quantity !== 1 || typeof item.digitalAddon !== 'boolean') fail('Choose an uploaded photo and design for this test.');
        const photo = await ownedPhoto(session.id, item.photoId);
        if (!photo.thumbnail_storage_path || ['failed', 'invalid', 'processing'].includes(photo.validation_status)) fail('Save your photo before testing the bag.', 409);
        const variant = resolveVariant(await publicCatalog(db), item.size, item.frame);
        if (!variant || !Number.isSafeInteger(variant.priceCents) || variant.priceCents <= 0) fail('Unknown test size or frame.');
        let personalized = {};
        if (sandboxArteloEnabled() || sandboxEmailEnabled()) {
          try { personalized = await sandboxArtwork(dependencies, session.id, item); }
          catch { fail('Create and finish your personalized artwork before adding it to the test bag.', 409); }
        }
        const existing = cart.items.find(row => row.photoId === item.photoId && row.productId === item.productId && row.size === item.size && row.frame === item.frame && row.digitalAddon === item.digitalAddon && row.artworkVersionId === personalized.artworkVersionId);
        if (existing) { if (existing.quantity >= 99) fail('Quantity limit reached.'); existing.quantity++; }
        else cart.items.push({ id: randomUUID(), photoId: photo.id, petId: photo.pet_id,
          productId: item.productId, petName: 'Your pet', thumbnailPath: photo.thumbnail_storage_path,
          size: item.size, frame: item.frame, quantity: 1, digitalAddon: item.digitalAddon, ...personalized });
      } else if (body.type === 'remove' || body.type === 'update') {
        const item = cart.items.find(item => item.id === body.itemId);
        if (!item) fail('Test bag item not found.', 404);
        if (body.type === 'remove') cart.items = cart.items.filter(row => row !== item);
        else {
          const update = body.item;
          if (!update || Object.keys(update).some(key => !['quantity', 'size', 'frame', 'digitalAddon'].includes(key))) fail('Invalid test bag update.');
          if ((update.digitalAddon !== undefined && typeof update.digitalAddon !== 'boolean') || (update.quantity !== undefined && (!Number.isInteger(update.quantity) || update.quantity < 1 || update.quantity > 99))) fail('Invalid test quantity or add-on.');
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
      if (!view.shippingVerified) fail('Test shipping rates are unavailable. Refresh the bag before checkout.', 503);
      if (view.estimatedTotalCents > 100000) fail('Test checkout is limited to $1,000 simulated.');
      const catalog = await publicCatalog(db);
      const arteloTest = sandboxArteloEnabled();
      const emailTest = sandboxEmailEnabled();
      if (arteloTest) {
        if (!process.env.ARTELO_API_KEY) fail('Artelo sandbox credentials are missing.', 503);
      }
      if (arteloTest || emailTest) {
        for (const item of cart.items) {
          try {
            const actual = await sandboxArtwork(dependencies, session.id, item);
            if (JSON.stringify(actual) !== JSON.stringify(Object.fromEntries(Object.keys(actual).map(key => [key, item[key]])))) throw new Error();
          } catch { fail('The test bag needs current personalized artwork. Remove old source-photo items and add your ready artwork.', 409); }
        }
      }
      const suffix = Array.from(randomBytes(8), n => String.fromCharCode(97 + n % 26)).join('');
      const orderId = randomUUID();
      state.requests[requestKey] = { revision: cart.revision, expectedCents: view.estimatedTotalCents, createdAt: Date.now(),
        orderId, arteloTest, subtotalCents: view.subtotalCents, discountCents: view.discountCents, shippingCents: view.shippingCents,
        items: cart.items.map(item => ({ ...structuredClone(item), designName: checkoutProductDisplay(item, catalog, true).name.split(' — ')[0],
          digitalAddonPriceCents: item.digitalAddon ? 1500 : 0,
          unitPriceCents: view.items.find(row => row.id === item.id).unitPriceCents })), params: {
        mode: 'payment',
        ...checkoutBranding(),
        client_reference_id: orderId,
        ...((arteloTest || emailTest) && process.env.SANDBOX_CONFIRMATION_EMAIL ? { customer_email: process.env.SANDBOX_CONFIRMATION_EMAIL } : {}),
        shipping_address_collection: { allowed_countries: ['US'] },
        shipping_options: [{ shipping_rate_data: { type: 'fixed_amount',
          fixed_amount: { amount: view.shippingCents, currency: 'usd' },
          display_name: view.shippingCents === 0 ? 'Free shipping' : 'Standard shipping' } }],
        line_items: view.items.map(item => ({ quantity: item.quantity, price_data: { currency: 'usd', unit_amount: item.unitPriceCents,
          product_data: checkoutProductDisplay(item, catalog, true) } })),
        integration_identifier: `goodcompany-local-sandbox-${suffix}`,
        metadata: { storefront: marker, no_fulfillment: 'true', owner: session.id, goodcompany_order_id: orderId,
          ...(arteloTest ? { artelo_test_order: 'true', no_live_fulfillment: 'true' } : {}) },
        payment_intent_data: { metadata: { storefront: marker, no_fulfillment: 'true', goodcompany_order_id: orderId,
          ...(arteloTest ? { artelo_test_order: 'true' } : {}) } },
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
        requestId: body.mutationId, status: 'pending', expectedCents: reservation.expectedCents, currency: 'usd',
        orderId: reservation.orderId, arteloTest: reservation.arteloTest, items: reservation.items };
      Object.assign(state.checkouts[remote.id], { createdAt: new Date(reservation.createdAt).toISOString(),
        subtotalCents: reservation.subtotalCents, discountCents: reservation.discountCents, shippingCents: reservation.shippingCents });
      return { url: remote.url, sandbox: true };
    });
    sendJson(response, 200, result); return true;
  }
  fail('Unsupported sandbox request.', 405);
}

export async function handleSandboxEvent(event, stripe, store = defaultStore, verification = {}) {
  const object = event.data?.object;
  if (object?.metadata?.storefront !== marker) return false;
  if (!sandboxEnabled() || event.livemode !== false || object.livemode !== false) fail('Live events cannot enter the sandbox.', 400);
  if (!events.has(event.type)) return true;
  return store(async state => {
    const receipt = state.checkouts[object.id];
    if (!receipt) fail('Sandbox receipt not found; retry webhook.', 503);
    const emailTest = sandboxEmailEnabled();
    if (state.events[event.id]) {
      if (emailTest && (verification.signatureVerified !== true || state.events[event.id].rawHash !== verification.rawHash)) fail('Sandbox webhook receipt changed.', 400);
      if (!emailTest || receipt.email?.durable) return true;
    }
    const remote = await stripe.checkout.sessions.retrieve(object.id);
    if (remote.id !== object.id || remote.livemode !== false || remote.metadata?.owner !== receipt.owner || remote.metadata?.storefront !== marker ||
        remote.amount_total !== receipt.expectedCents || remote.currency !== receipt.currency) fail('Sandbox payment does not match its receipt.', 400);
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) && remote.payment_status === 'paid') {
      let emailPayment;
      if (emailTest) {
        if (verification.signatureVerified !== true || !/^[a-f0-9]{64}$/.test(verification.rawHash || '')
          || !/^pi_[a-zA-Z0-9]+$/.test(remote.payment_intent || '')) fail('Verified sandbox payment binding is required.', 400);
        emailPayment = await stripe.paymentIntents.retrieve(remote.payment_intent);
        sandboxEmailEvidence(receipt, remote, emailPayment, verification);
        receipt.email = await enqueueSandboxEmail({ client: verification.client, receipt, remote, payment: emailPayment,
          proof: verification, event });
      }
      if (receipt.arteloTest) {
        if (!sandboxArteloEnabled() || verification.signatureVerified !== true || !/^[a-f0-9]{64}$/.test(verification.rawHash || '') ||
            remote.metadata?.artelo_test_order !== 'true' || remote.metadata?.goodcompany_order_id !== receipt.orderId ||
            remote.client_reference_id !== receipt.orderId || !/^pi_[a-zA-Z0-9]+$/.test(remote.payment_intent || '')) fail('Verified sandbox payment binding is required.', 400);
        const payment = emailPayment || await stripe.paymentIntents.retrieve(remote.payment_intent);
        if (payment.id !== remote.payment_intent || payment.livemode !== false || payment.status !== 'succeeded' || payment.amount_received !== receipt.expectedCents ||
            payment.currency !== receipt.currency || payment.metadata?.goodcompany_order_id !== receipt.orderId ||
            payment.metadata?.storefront !== marker || payment.metadata?.artelo_test_order !== 'true') fail('Sandbox PaymentIntent mismatch.', 400);
        state.orders ||= {};
        const shipping = remote.collected_information?.shipping_details || remote.shipping_details;
        const a = shipping?.address;
        const shippingAddress = { name: shipping?.name, street1: a?.line1, ...(a?.line2 ? { street2: a.line2 } : {}),
          city: a?.city, state: a?.state, zipcode: a?.postal_code, country: a?.country };
        const validAddress = ['name', 'street1', 'city', 'state', 'zipcode'].every(key => typeof shippingAddress[key] === 'string' && shippingAddress[key].trim()) && shippingAddress.country === 'US';
        state.orders[receipt.orderId] ||= { id: receipt.orderId, owner: receipt.owner, checkoutSessionId: receipt.id,
          paymentIntentId: payment.id, livemode: false, isTestOrder: true, createdAt: new Date().toISOString(),
          status: validAddress ? 'queued' : 'held', ...(validAddress ? {} : { error: 'sandbox_shipping_address_invalid' }),
          items: receipt.items, paidCents: receipt.expectedCents, currency: receipt.currency, shippingAddress,
          customerEmail: remote.customer_details?.email || remote.customer_email || null, signatureVerified: true, webhookHash: verification.rawHash,
          analyticsExcluded: true, files: [] };
        receipt.paymentIntentId = payment.id;
      }
      receipt.status = 'paid';
    }
    else if (receipt.status !== 'paid' && event.type === 'checkout.session.async_payment_failed') receipt.status = 'failed';
    else if (receipt.status !== 'paid' && event.type === 'checkout.session.expired') receipt.status = 'expired';
    state.events[event.id] = { type: event.type, sessionId: object.id, ...(verification.rawHash ? { rawHash: verification.rawHash, signatureVerified: verification.signatureVerified === true } : {}) };
    // The test bag stays intact. Only the isolated email outbox may enter Supabase.
    return true;
  });
}