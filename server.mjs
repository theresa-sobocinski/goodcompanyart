import 'dotenv/config';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { db, checked, guestSession, handleGalleryRequest, rateLimit } from './gallery.mjs';
import { snapshotCheckout, stripeLineItems, expireCartCheckout } from './cart.mjs';
import { startGalleryWorker } from './gallery-worker.mjs';
import { PhotoError } from './photo-processing.mjs';
import { startPrintWorker } from './fulfillment.mjs';
import { handlePrintAdmin } from './print-admin.mjs';

const projectDir = path.dirname(fileURLToPath(import.meta.url));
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
const eventLogPath = path.join(projectDir, '.local', 'paid-sessions.jsonl');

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

  assertCheckoutReady();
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
  const lineItems = stripeLineItems(order);
  if (taxEnabled) for (const item of lineItems) {
    item.price_data.tax_behavior = 'exclusive';
    item.price_data.product_data.tax_code = productTaxCode;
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
    shipping_options: [{ shipping_rate: selectedShippingRate }],
    success_url: `${appOrigin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${appOrigin}/?checkout=cancel`,
    client_reference_id: order.id,
    integration_identifier: order.checkoutIdentifier,
    metadata: order.checkoutMetadata,
  };
  if (taxEnabled) sessionParams.automatic_tax = { enabled: true };

  const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey: `gallery-order-${order.id}` });
  checked(await db.from('gallery_orders').update({ stripe_session_id: session.id }).eq('id', order.id));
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
  });
}

async function recordPaidSession(event, session) {
  if (session.metadata?.storefront !== 'goodcompanyart') return;
  if (db && session.metadata?.gallery_order_id) {
    // Checkout signs the address as part of the verified webhook payload.
    const shipping = session.collected_information?.shipping_details || session.shipping_details;
    const address = shipping?.address;
    checked(await db.rpc('record_print_payment', { order_uuid: session.metadata.gallery_order_id,
      checkout_id: session.id, total_cents: session.amount_total,
      merchandise_cents: session.amount_subtotal, currency_code: session.currency, stripe_live: session.livemode === true,
      shipping: address ? { name: shipping.name, street1: address.line1, street2: address.line2,
        city: address.city, state: address.state, zipcode: address.postal_code, country: address.country } : null }));
    return;
  }
  await mkdir(path.dirname(eventLogPath), { recursive: true });
  const previous = await readFile(eventLogPath, 'utf8').catch(() => '');
  const rows = previous.split('\n').filter(Boolean);
  if (rows.some((row) => {
    try {
      return JSON.parse(row).sessionId === session.id;
    } catch {
      return false;
    }
  })) return;

  const record = {
    eventId: event.id,
    sessionId: session.id,
    paymentStatus: session.payment_status,
    amountTotal: session.amount_total,
    currency: session.currency,
    fulfillmentStatus: 'pending_manual_fulfillment',
    recordedAt: new Date().toISOString(),
  };
  await appendFile(eventLogPath, `${JSON.stringify(record)}\n`, { mode: 0o600 });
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

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data.object;
    if (session.payment_status === 'paid') await recordPaidSession(event, session);
  } else if (event.type === 'checkout.session.async_payment_failed') {
    console.info(`Verified asynchronous payment failure event ${event.id}.`);
  }

  sendJson(response, 200, { received: true });
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url || '/', appOrigin);
  if (await handleGalleryRequest(request, response, requestUrl, { readBody, sendJson })) return;
  if (await handlePrintAdmin(request, response, requestUrl, { readBody, sendJson })) return;
  if (request.method === 'GET' && requestUrl.pathname === '/api/health') {
    return sendJson(response, 200, {
      status: 'ok',
      stripeConfigured: Boolean(stripe),
      shippingConfigured: Boolean(shippingRateId && freeShippingRateId),
      taxEnabled,
      webhookConfigured: Boolean(webhookSecret),
      galleryConfigured: Boolean(db && process.env.SESSION_HMAC_SECRET),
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
    '/print-admin.js': 'print-admin.js', '/product-catalog.js': 'product-catalog.js', '/lucide.js': 'node_modules/lucide/dist/umd/lucide.min.js',
    '/heic2any.js': 'node_modules/heic2any/dist/heic2any.min.js' };
  if (request.method === 'GET' && Object.hasOwn(staticAssets, requestUrl.pathname)) {
    const script = await readFile(path.join(projectDir, staticAssets[requestUrl.pathname]));
    response.writeHead(200, {
      'content-type': requestUrl.pathname.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    return response.end(script);
  }
  if (request.method === 'GET' && ['/', '/index.html', '/admin/print'].includes(requestUrl.pathname)) {
    const html = await readFile(path.join(projectDir, requestUrl.pathname === '/admin/print' ? 'print-admin.html' : 'index.html'));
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

createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    const statusCode = error instanceof HttpError || error instanceof PhotoError ? error.statusCode : 500;
    if (statusCode >= 500) console.error(`Request failed (${error.type || error.name || 'Error'}).`);
    sendJson(response, statusCode, {
      error: error instanceof HttpError || error instanceof PhotoError ? error.message : 'Unable to process your request.',
      code: error.code,
    });
  });
}).listen(port, host, () => {
  console.info(`Goodcompany server listening on http://${host}:${port}`);
  if (!stripe) console.info('Stripe secret key is missing; checkout requests will be disabled.');
  if (process.env.GALLERY_WORKER_ENABLED !== 'false') startGalleryWorker();
  if (process.env.PRINT_WORKER_ENABLED === 'true') startPrintWorker();
});
