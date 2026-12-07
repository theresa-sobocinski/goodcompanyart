import { createHash } from 'node:crypto';
import { PhotoError } from './photo-processing.mjs';
import { assertStripeEnvironment } from './environment.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const CHECKOUT = new Set(['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','checkout.session.expired']);
const REFUND = new Set(['refund.created','refund.updated','refund.failed','charge.refund.updated']);
const DISPUTE = new Set(['charge.dispute.created','charge.dispute.updated','charge.dispute.closed']);
const id = value => typeof value === 'string' ? value : value?.id;

export async function verifyTaxSetup(stripe, productCode, live) {
  const [settings, registrations, code] = await Promise.all([
    stripe.tax.settings.retrieve(), stripe.tax.registrations.list({ status: 'active', limit: 100 }),
    stripe.taxCodes.retrieve(productCode),
  ]);
  if (settings.status !== 'active' || settings.livemode !== live || !registrations.data.length ||
      code.id !== productCode || registrations.data.some(registration => registration.livemode !== live)) {
    throw new PhotoError('Stripe Tax settings and active registrations must be verified in this payment environment.', 503);
  }
}

export async function commerceRpc(client, name, args) {
  let result;
  try { result = await client.rpc(name, args); }
  catch { throw new PhotoError('Commerce is temporarily unavailable. Your bag is saved.', 503, 'commerce_unavailable'); }
  if (result.error) {
    const message = result.error.message || '';
    const destination = /shipping_destination|payment_destination/.test(message);
    const conflict = /idempotency|immutable|revision|margin|unapproved|unknown|unverified/.test(message);
    throw new PhotoError(destination ? 'Shipping is available only to eligible contiguous US addresses. Check your state and ZIP code.' : conflict ? 'This configuration is not approved or has changed. Review your bag or contact support.' : 'Commerce is temporarily unavailable. Your bag is saved.', destination ? 400 : conflict ? 409 : 503, destination ? 'shipping_ineligible' : 'commerce_unavailable');
  }
  return result.data;
}

export function validateDestination(value) {
  const state = typeof value?.state === 'string' ? value.state.trim().toUpperCase() : '';
  const postalCode = typeof value?.postalCode === 'string' ? value.postalCode.trim() : '';
  const states = 'AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
  if (value?.country !== 'US' || !states.includes(state) || !/^\d{5}(-\d{4})?$/.test(postalCode) || /^(000|09\d|340|967|968|969|99[5-9])/.test(postalCode)) {
    throw new PhotoError('Enter an eligible contiguous US state and ZIP code before checkout.', 400, 'shipping_ineligible');
  }
  return { country: 'US', state, postalCode };
}

/** Only call after raw-body signature verification. Stripe retrieval failures
 * return a non-2xx response for Stripe redelivery; normalized envelopes are
 * durable once received by the database.
 */
export async function processStripeEvent(client, stripe, event, rawBody, env = process.env) {
  assertStripeEnvironment(env);
  if (event.livemode === true && !/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || '')) throw new PhotoError('Live events are not accepted in this environment.', 400, 'environment_mismatch');
  const integration = env.STRIPE_INTEGRATION_KEY || 'goodcompany';
  const rawHash = createHash('sha256').update(rawBody).digest('hex');
  const object = event.data.object;
  const envelopes = [];
  if (CHECKOUT.has(event.type)) {
    const session = await stripe.checkout.sessions.retrieve(object.id, { expand: ['payment_intent.latest_charge'] });
    if (session.metadata?.storefront !== 'goodcompanyart') return { ignored: true };
    if (session.livemode !== (event.livemode === true)) throw new PhotoError('Stripe environment mismatch.', 400);
    const shipping = session.collected_information?.shipping_details || session.shipping_details;
    const address = shipping?.address;
    const intent = session.payment_intent;
    const charge = intent && typeof intent === 'object' ? intent.latest_charge : null;
    const risk = typeof charge === 'object' ? charge?.outcome : null;
    const highValue = Number(env.COMMERCE_REVIEW_THRESHOLD_CENTS || 50000);
    const riskHold = session.payment_status === 'paid' && (!charge || typeof charge !== 'object' ||
      !['normal','not_assessed'].includes(risk?.risk_level) || charge.review || risk?.type === 'manual_review' ||
      !Number.isSafeInteger(highValue) || session.amount_total >= highValue);
    envelopes.push({ orderId: session.metadata.orderId || session.metadata.gallery_order_id, sessionId: session.id,
      paymentStatus: session.payment_status, totalCents: session.amount_total, merchandiseCents: session.amount_subtotal,
      shippingCents: session.total_details?.amount_shipping ?? session.shipping_cost?.amount_total ?? 0,
      taxCents: session.total_details?.amount_tax ?? 0, discountCents: session.total_details?.amount_discount ?? 0,
      currency: session.currency, paymentIntentId: id(intent), riskHold: Boolean(riskHold),
      ...(address ? { shippingAddress: { name: shipping.name, country: address.country, state: address.state,
        postalCode: address.postal_code, line1: address.line1, line2: address.line2, city: address.city } } : {}),
      email: session.customer_details?.email || session.customer_email });
  } else if (REFUND.has(event.type) || event.type === 'charge.refunded') {
    const refunds = event.type === 'charge.refunded'
      ? await stripe.refunds.list({ charge: object.id, limit: 100 }).autoPagingToArray({ limit: 10000 })
      : [await stripe.refunds.retrieve(object.id)];
    for (const refund of refunds) {
      if (refund.livemode !== (event.livemode === true)) throw new PhotoError('Stripe environment mismatch.', 400);
      envelopes.push({ refundId: refund.id, paymentIntentId: id(refund.payment_intent), amountCents: refund.amount,
        currency: refund.currency, status: refund.status, createdAt: new Date(refund.created * 1000).toISOString(),
        ...(UUID.test(refund.metadata?.requestId || '') ? { requestId: refund.metadata.requestId } : {}) });
    }
  } else if (DISPUTE.has(event.type)) {
    const dispute = await stripe.disputes.retrieve(object.id);
    if (dispute.livemode !== (event.livemode === true)) throw new PhotoError('Stripe environment mismatch.', 400);
    let intent = id(dispute.payment_intent);
    if (!intent) intent = id((await stripe.charges.retrieve(id(dispute.charge))).payment_intent);
    envelopes.push({ disputeId: dispute.id, paymentIntentId: intent, amountCents: dispute.amount,
      currency: dispute.currency, status: dispute.status });
  } else envelopes.push({});
  for (const envelope of envelopes) {
    const externalId = event.type === 'charge.refunded' ? `${event.id}/${envelope.refundId}` : event.id;
    const eventId = await commerceRpc(client, 'commerce_receive_webhook', { external_id: externalId,
      event_kind: event.type, live: event.livemode === true, hash: rawHash, envelope, integration });
    const result = await commerceRpc(client, 'commerce_process_webhook', { event_uuid: eventId });
    if (!result?.ok) throw new PhotoError('Payment processing is queued for retry.', 503, 'webhook_processing_failed');
  }
  return { received: true };
}

/** Cookie/account authorization precedes storage signing. Never project internal
 * supplier costs, storage paths, model prompts or full Stripe objects. */
export async function getOrder(client, session, orderId) {
  if (!UUID.test(orderId || '')) throw new PhotoError('Order not found.', 404);
  const result = await client.from('gallery_orders').select('id,session_id,customer_id,status,items,created_at,subtotal_cents,discount_cents,total_cents,shipping_cents,settled_amount_cents').eq('id', orderId).maybeSingle();
  if (result.error) throw new PhotoError('Order confirmation is temporarily unavailable.', 503);
  const order = result.data;
  if (!order || !session || (order.session_id !== session.id && (!session.customer_id || order.customer_id !== session.customer_id))) throw new PhotoError('Order not found.', 404);
  const [checkoutResult, paymentResult, fulfillmentResult, designResult] = await Promise.all([
    client.from('checkout_sessions').select('payment_status,fulfillment_status').eq('order_id', orderId).maybeSingle(),
    client.from('payments').select('merchandise_cents,shipping_cents,tax_cents,settled_cents,status').eq('order_id', orderId).maybeSingle(),
    client.from('print_fulfillments').select('status,shipping_address,supplier_status,manual_hold').eq('order_id', orderId).maybeSingle(),
    client.from('designs').select('id,name'),
  ]);
  if ([checkoutResult,paymentResult,fulfillmentResult,designResult].some(result => result.error)) throw new PhotoError('Order confirmation is temporarily unavailable.', 503);
  const payment = paymentResult.data, checkout = checkoutResult.data, fulfillment = fulfillmentResult.data;
  const names = new Map((designResult.data || []).map(design => [design.id, design.name]));
  const items = [];
  for (const item of order.items) {
    let previewUrl = null;
    try { const signed = await client.storage.from('artworks').createSignedUrl(item.previewStoragePath, 300); if (!signed.error) previewUrl = signed.data?.signedUrl || null; } catch {}
    items.push({ id: item.id, artworkVersionId: item.artworkVersionId, designId: item.productId,
      designName: names.get(item.productId) || 'Personalized artwork', petName: item.petName, size: item.size,
      frame: item.frame, frameMaterial: item.frameMaterial, frameFinish: item.frameFinish, quantity: item.quantity,
      printWidthInches: item.printWidthInches, printHeightInches: item.printHeightInches,
      paperType: item.paperType, matConfiguration: item.matConfiguration, unitPriceCents: item.unitPriceCents,
      discountCents: item.discountCents, linePayableCents: item.linePayableCents, previewUrl });
  }
  return { id: order.id, orderNumber: `GC-${order.id.slice(0,8).toUpperCase()}`, createdAt: order.created_at,
    paymentStatus: payment?.status || checkout?.payment_status || 'pending',
    fulfillmentStatus: fulfillment?.manual_hold ? 'awaiting_review' : fulfillment?.supplier_status || checkout?.fulfillment_status || 'not_started',
    items, currency: 'usd', subtotalCents: order.subtotal_cents, discountCents: order.discount_cents,
    shippingCents: payment?.shipping_cents ?? order.shipping_cents, taxCents: payment?.tax_cents ?? null,
    totalCents: payment?.settled_cents ?? order.total_cents + order.shipping_cents,
    shippingAddress: fulfillment?.shipping_address ? {
      name: fulfillment.shipping_address.name || null, line1: fulfillment.shipping_address.street1 || fulfillment.shipping_address.line1 || null,
      line2: fulfillment.shipping_address.street2 || fulfillment.shipping_address.line2 || null,
      city: fulfillment.shipping_address.city || null, state: fulfillment.shipping_address.state || null,
      postalCode: fulfillment.shipping_address.zipcode || fulfillment.shipping_address.postalCode || null,
      country: fulfillment.shipping_address.country || null,
    } : null, productionEstimate: 'Production timing will be confirmed after artwork review.',
    deliveryEstimate: 'Delivery timing will be confirmed with your shipping update.', supportEmail: process.env.COMMERCE_SUPPORT_EMAIL || null };
}