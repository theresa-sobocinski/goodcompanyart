import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { db, checked, guestSession, handleGalleryRequest, rateLimit, gallerySnapshot, ownedPhoto, signed, DESIGN_IDS } from './gallery.mjs';
import { snapshotCheckout, stripeLineItems, expireCartCheckout } from './cart.mjs';
import { startGalleryWorker } from './gallery-worker.mjs';
import { PhotoError } from './photo-processing.mjs';
import { startPrintWorker } from './fulfillment.mjs';
import { handlePrintAdmin } from './print-admin.mjs';
import { handlePersonalizationAdmin } from './personalization-admin.mjs';
import { assertStripeEnvironment } from './environment.mjs';
import { catalogScript } from './catalog.mjs';
import { heicAsset } from './heic-assets.mjs';
import { commerceRpc, getOrder, processStripeEvent, validateDestination, verifyTaxSetup } from './commerce.mjs';
import { handleCommerceAdmin } from './commerce-admin.mjs';
import { handleSandboxRequest, handleSandboxEvent, sandboxEnabled } from './sandbox-commerce.mjs';
import { handleOperationsAdmin } from './operations-admin.mjs';
import { handleCommunicationsWebhook } from './customer-communications.mjs';
import { handleAnalyticsRequest } from './analytics-http.mjs';
import { handleArteloWebhook } from './supplier-lifecycle.mjs';

const projectDir = process.cwd();
const port = Number(process.env.PORT || 4242);
const host = process.env.HOST || '127.0.0.1';
const appOrigin = new URL(process.env.APP_URL || `http://localhost:${port}`).origin;
const secretKey = process.env.STRIPE_SECRET_KEY || '';
const stripe = secretKey ? new Stripe(secretKey, { maxNetworkRetries: 2 }) : null;
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';
const shippingRateId = process.env.STRIPE_SHIPPING_RATE_ID || '';
const freeShippingRateId = process.env.STRIPE_FREE_SHIPPING_RATE_ID || '';
const taxEnabled = process.env.STRIPE_TAX_ENABLED === 'true';
const taxRegistrationConfirmed = process.env.STRIPE_TAX_REGISTRATION_CONFIRMED === 'true';
const productTaxCode = process.env.STRIPE_PRODUCT_TAX_CODE || '';
const allowLivePayments = process.env.STRIPE_ALLOW_LIVE_PAYMENTS === 'true';
const liveKey = /^(sk|rk)_live_/.test(secretKey);

class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(data));
}

async function readBody(request, limit = 64 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function assertCheckoutReady() {
  assertStripeEnvironment();
  if (!stripe) throw new HttpError(503, 'Stripe is not configured. Add a sandbox secret key to the local .env file.');
  if (!webhookSecret) throw new HttpError(503, 'Verified payment webhooks must be configured before checkout.');
  if (liveKey && !allowLivePayments) throw new HttpError(503, 'Live payments are disabled until shipping, fulfillment, and tax setup are ready.');
  if (!/^shr_[a-zA-Z0-9]+$/.test(shippingRateId) || !/^shr_[a-zA-Z0-9]+$/.test(freeShippingRateId)) {
    throw new HttpError(503, 'Configure both standard and free Stripe shipping rates before checkout is available.');
  }
  if (taxEnabled && (!taxRegistrationConfirmed || !/^txcd_\d{8}$/.test(productTaxCode))) {
    throw new HttpError(503, 'Stripe Tax requires a confirmed active registration and product tax code before it can be enabled.');
  }
}

async function createCheckoutSession(request, response) {
  if (request.headers.origin !== appOrigin) throw new HttpError(403, 'Checkout requests must come from this storefront.');
  let body;
  try {
    body = JSON.parse((await readBody(request)).toString('utf8'));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'Request body must be valid JSON.');
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Checkout body must be an object.');
  assertCheckoutReady();
  // Older clients can still supply a preflight; new clients collect the actual
  // address only in hosted Checkout. The webhook enforces the pinned policy.
  if (body.shippingAddress !== undefined) validateDestination(body.shippingAddress);
  const gallerySession = await guestSession(request, response);
  await rateLimit(`checkout:${gallerySession.id}`, 20, 60);
  let order = await snapshotCheckout(db, gallerySession, body);
  if (order.stripeSessionId) {
    const existing = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    if (existing.status === 'open' && existing.url) return sendJson(response, 200, { url: existing.url });
    if (existing.status === 'expired') {
      order = await expireCartCheckout(db, gallerySession, order.id, existing.id);
      if (order.status === 'paid') throw new HttpError(409, 'Payment was confirmed. Refresh your bag before checking out.');
      order = await snapshotCheckout(db, gallerySession, { ...body, mutationId: randomUUID() });
    } else throw new HttpError(409, 'This checkout is processing or paid. Your bag is saved; refresh before trying again.');
  } else if (order.checkoutExpired || order.status === 'paid') {
    order = await snapshotCheckout(db, gallerySession, { ...body, mutationId: randomUUID() });
  }
  const attempt = checked(await db.from('checkout_sessions').select('request_params,created_at').eq('order_id', order.id).maybeSingle());
  if (attempt?.request_params) {
    // Never recreate an ambiguously created session after Stripe may prune the
    // idempotency record. Operations must reconcile this attempt first.
    if (Date.now() - new Date(attempt.created_at).getTime() >= 23 * 60 * 60 * 1000) throw new HttpError(409, 'This checkout needs reconciliation. Your bag is saved; contact support before retrying.');
    const recovered = await stripe.checkout.sessions.create(attempt.request_params, { idempotencyKey: `gallery-order-${order.id}` });
    await commerceRpc(db, 'commerce_bind_checkout', { order_uuid: order.id, stripe_id: recovered.id, params: attempt.request_params });
    if (!recovered.url) throw new HttpError(409, 'Checkout is processing. Refresh your bag before retrying.');
    return sendJson(response, 200, { url: recovered.url });
  }
  const lineItems = stripeLineItems(order);
  if (taxEnabled) {
    // Read existing account setup; never create registrations or alter business
    // settings. A flag alone is not proof that Stripe can calculate tax.
    await verifyTaxSetup(stripe, productTaxCode, liveKey);
    for (const item of lineItems) {
      item.price_data.tax_behavior = 'exclusive';
      item.price_data.product_data.tax_code = productTaxCode;
    }
  }
  const freeShippingEligible = order.shippingCents === 0;
  const selectedShippingRate = freeShippingEligible ? freeShippingRateId : shippingRateId;
  const shippingRate = await stripe.shippingRates.retrieve(selectedShippingRate);
  if (!shippingRate.active || shippingRate.type !== 'fixed_amount' || shippingRate.fixed_amount?.currency !== order.currency || shippingRate.fixed_amount?.amount !== order.shippingCents) {
    throw new HttpError(503, 'Shipping configuration has changed. Please contact us before checking out.');
  }
  const sessionParams = {
    mode: 'payment',
    line_items: lineItems,
    shipping_address_collection: { allowed_countries: ['US'] },
    // The retrieved approved Stripe rate is pinned as inline data. This keeps
    // snapshot cents immutable even if an administrator replaces Dashboard rates.
    shipping_options: [{ shipping_rate_data: { type: 'fixed_amount',
      display_name: freeShippingEligible ? 'Free standard shipping' : 'Standard shipping',
      fixed_amount: { amount: order.shippingCents, currency: order.currency },
      ...(taxEnabled ? { tax_behavior: 'exclusive', tax_code: process.env.STRIPE_SHIPPING_TAX_CODE || undefined } : {}) } }],
    success_url: `${appOrigin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appOrigin}/?checkout=cancel`,
    client_reference_id: order.id,
    integration_identifier: order.checkoutIdentifier,
    metadata: order.checkoutMetadata,
  };
  if (taxEnabled) sessionParams.automatic_tax = { enabled: true };

  const stored = await commerceRpc(db, 'commerce_store_checkout_params', { order_uuid: order.id, params: sessionParams });
  const session = await stripe.checkout.sessions.create(stored.requestParams, { idempotencyKey: `gallery-order-${order.id}` });
  await commerceRpc(db, 'commerce_bind_checkout', { order_uuid: order.id, stripe_id: session.id, params: stored.requestParams });
  if (!session.url) throw new Error('Stripe did not return a Checkout URL.');
  sendJson(response, 200, { url: session.url, shipping: freeShippingEligible ? 'free' : 'standard' });
}

async function getCheckoutSession(request, requestUrl, response) {
  if (!stripe) throw new HttpError(503, 'Stripe is not configured.');
  const sessionId = requestUrl.searchParams.get('session_id') || '';
  if (!/^cs_(test|live)_[a-zA-Z0-9]+$/.test(sessionId)) throw new HttpError(400, 'A valid Checkout Session ID is required.');
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.metadata?.storefront !== 'goodcompanyart') throw new HttpError(404, 'Checkout Session not found.');
  const gallerySession = await guestSession(request, response);
  const order = checked(await db.from('gallery_orders').select('id,status,session_id,customer_id').eq('stripe_session_id', session.id).maybeSingle());
  if (!order || (order.session_id !== gallerySession.id && (!gallerySession.customer_id || order.customer_id !== gallerySession.customer_id))) {
    throw new HttpError(404, 'Checkout Session not found.');
  }
  sendJson(response, 200, {
    status: session.status,
    orderStatus: order.status,
    paymentStatus: session.payment_status,
    amountTotal: session.amount_total,
    currency: session.currency,
    order: await getOrder(db, gallerySession, order.id),
  });
}

async function handleWebhook(request, response) {
  if (!stripe || !webhookSecret) throw new HttpError(503, 'Stripe webhook signing is not configured.');
  const rawBody = await readBody(request, 1024 * 1024);
  const signature = request.headers['stripe-signature'];
  if (typeof signature !== 'string') throw new HttpError(400, 'Stripe signature header is missing.');

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch {
    throw new HttpError(400, 'Stripe webhook signature verification failed.');
  }

  if (await handleSandboxEvent(event, stripe)) return sendJson(response, 200, { received: true, sandbox: true });
  if (!db) throw new HttpError(503, 'Durable payment storage is not configured.');
  await processStripeEvent(db, stripe, event, rawBody);

  sendJson(response, 200, { received: true });
}

export async function handleRequest(request, response) {
  const requestUrl = new URL(request.url || '/', appOrigin);
  if (await handleCommunicationsWebhook(request, response, requestUrl, { readBody, sendJson, client: db })) return;
  if (await handleArteloWebhook(request, response, requestUrl, { readBody, sendJson, client: db })) return;
  if (await handleAnalyticsRequest(request, response, requestUrl, { client: db, guestSession, rateLimit, readBody, sendJson })) return;
  if (await handleSandboxRequest(request, response, requestUrl, {
    db, stripe, readBody, sendJson, guestSession, gallerySnapshot, ownedPhoto, signed, DESIGN_IDS, rateLimit,
  })) return;
  if (await handleGalleryRequest(request, response, requestUrl, { readBody, sendJson })) return;
  if (await handlePrintAdmin(request, response, requestUrl, { readBody, sendJson })) return;
  if (await handlePersonalizationAdmin(request, response, requestUrl, { readBody, sendJson })) return;
  if (await handleCommerceAdmin(request, response, requestUrl, { readBody, sendJson, stripe })) return;
  if (await handleOperationsAdmin(request, response, requestUrl, { readBody, sendJson, stripe })) return;
  if (request.method === 'GET' && /^\/api\/orders\/[a-f0-9-]+$/i.test(requestUrl.pathname)) {
    const session = await guestSession(request, response);
    await rateLimit(`order:${session.id}`, 60, 60);
    return sendJson(response, 200, { order: await getOrder(db, session, requestUrl.pathname.split('/').at(-1)) });
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/health') {
    return sendJson(response, 200, {
      status: 'ok',
      stripeConfigured: Boolean(stripe),
      shippingConfigured: Boolean(shippingRateId && freeShippingRateId),
      taxEnabled,
      webhookConfigured: Boolean(webhookSecret),
      galleryConfigured: Boolean(db && process.env.SESSION_HMAC_SECRET),
      sandboxTestMode: sandboxEnabled(),
    });
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/create-checkout-session') {
    return createCheckoutSession(request, response);
  }
  if (request.method === 'GET' && requestUrl.pathname === '/api/checkout-session') {
    return getCheckoutSession(request, requestUrl, response);
  }
  if (request.method === 'POST' && requestUrl.pathname === '/api/stripe/webhook') {
    return handleWebhook(request, response);
  }
  const staticAssets = { '/stripe-client.js': 'stripe-client.js', '/gallery-client.js': 'gallery-client.js', '/gallery.css': 'gallery.css',
    '/operations-admin.js': 'operations-admin.js',
    '/print-admin.js': 'print-admin.js', '/commerce-admin.js': 'commerce-admin.js', '/product-catalog.js': 'product-catalog.js', '/lucide.js': 'node_modules/lucide/dist/umd/lucide.min.js',
    '/heic2any.js': 'node_modules/heic2any/dist/heic2any.min.js', '/heic-worker.js': 'node_modules/heic2any/dist/heic2any.min.js' };
  if (request.method === 'GET' && Object.hasOwn(staticAssets, requestUrl.pathname)) {
    // The fixed allowlist is explicitly traced in next.config.ts, never user paths.
    const script = requestUrl.pathname === '/product-catalog.js'
      ? await catalogScript(db)
      : ['/heic2any.js','/heic-worker.js'].includes(requestUrl.pathname)
      ? await heicAsset(requestUrl.pathname === '/heic-worker.js')
      : await readFile(path.join(/* turbopackIgnore: true */ projectDir, staticAssets[requestUrl.pathname]));
    response.writeHead(200, {
      'content-type': requestUrl.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    return response.end(script);
  }
  if (request.method === 'GET' && ['/', '/index.html', '/admin', '/admin/print', '/admin/orders'].includes(requestUrl.pathname)) {
    const html = requestUrl.pathname === '/admin' ? await readFile(path.join(projectDir, 'operations-admin.html')) : requestUrl.pathname === '/admin/orders' ? await readFile(path.join(projectDir, 'commerce-admin.html')) : requestUrl.pathname === '/admin/print'
      ? await readFile(path.join(projectDir, 'print-admin.html'))
      : await readFile(path.join(projectDir, 'index.html'));
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    });
    return response.end(html);
  }
  sendJson(response, 404, { error: 'Not found.' });
}

export function serveRequest(request, response) {
  return handleRequest(request, response).catch((error) => {
    const statusCode = error instanceof HttpError || error instanceof PhotoError || error.name === 'EnvironmentError' ? error.statusCode : 500;
    if (statusCode >= 500) console.error(`Request failed (${error.type || error.name || 'Error'}).`);
    sendJson(response, statusCode, {
      error: error instanceof HttpError || error instanceof PhotoError || error.name === 'EnvironmentError' ? error.message : 'Unable to process your request.',
      code: error.code,
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) createServer(serveRequest).listen(port, host, () => {
  console.info(`Goodcompany server listening on http://${host}:${port}`);
  if (!stripe) console.info('Stripe secret key is missing; checkout requests will be disabled.');
  if (process.env.GALLERY_WORKER_ENABLED !== 'false') startGalleryWorker();
  if (process.env.PRINT_WORKER_ENABLED === 'true') startPrintWorker();
});
