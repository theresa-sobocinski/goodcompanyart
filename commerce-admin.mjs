import { db, checked, UUID, rateLimit, signed } from './gallery.mjs';
import { printAdminUser } from './print-admin.mjs';
import { PhotoError } from './photo-processing.mjs';
import { assertStripeReady } from './environment.mjs';
import { supplierTrackingConfiguration, orderLifecycle } from './supplier-lifecycle.mjs';

const BASE = '/api/admin/orders';
const ORDER_FIELDS = 'id,status,created_at,subtotal_cents,discount_cents,shipping_cents,total_cents,settled_amount_cents';
const CHECKOUT_FIELDS = 'id,order_id,stripe_session_id,tax_status,payment_status,fulfillment_status,risk_hold,shipping_review,created_at';
const PAYMENT_FIELDS = 'id,order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents,refunded_cents,status,disputes,created_at';
const WEBHOOK_FIELDS = 'id,order_id,external_event_id,event_type,livemode,status,attempts,last_error,next_attempt_at,received_at,processed_at';
const ITEM_FIELDS = ['id', 'artworkId', 'artworkVersionId', 'productId', 'petId', 'photoId', 'petName',
  'designId', 'productVariantId', 'printWidthInches', 'printHeightInches', 'aspectRatio', 'orientation',
  'frameMaterial', 'frameFinish', 'frameTier', 'paperType', 'matConfiguration', 'supplierProductId',
  'bundleId', 'updatedAt', 'size', 'frame', 'variantId', 'quantity', 'digitalAddon', 'bundle',
  'unitPriceCents', 'lineSubtotalCents', 'discountCents', 'linePayableCents',
  'artworkAvailable', 'variantAvailable', 'available'];
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value || {}, key))
  .map(key => [key, value[key]]));
const MAPPING_FIELDS = ['product_variant_id', 'supplier_product_id', 'print_canvas_width_inches',
  'print_canvas_height_inches', 'frame_outer_width_inches', 'frame_outer_height_inches', 'frame_lip_inches',
  'mat_opening_width_inches', 'mat_opening_height_inches', 'max_file_bytes', 'verified_at',
  'verification_status', 'verified_by', 'verification_evidence_sha256', 'last_verified_at', 'verified_until',
  'production_cost_cents', 'production_cost_currency', 'shipping_estimate_cents', 'shipping_estimate_currency'];
const ADDRESS_FIELDS = ['name', 'street1', 'street2', 'city', 'state', 'zipcode', 'country'];

function sameOrigin(request, env) {
  let expected;
  try {
    const app = new URL(env.APP_URL);
    if (!['http:', 'https:'].includes(app.protocol) || app.username || app.password) throw new Error();
    expected = app.origin;
  } catch { throw new PhotoError('Application origin is not configured.', 503); }
  // Origin must be present and canonical; never trust Host or forwarded headers.
  if (!request.headers.origin || request.headers.origin !== expected) {
    throw new PhotoError('A same-origin administration request is required.', 403);
  }
}

async function inputBody(request, readBody) {
  try {
    const input = JSON.parse(await readBody(request));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    return input;
  } catch { throw new PhotoError('Invalid administration action.', 400); }
}

async function actionRpc(client, name, args) {
  const result = await client.rpc(name, args);
  if (result.error) {
    // SQL errors can contain private values. Only classify known conflicts.
    if (/P0002/.test(result.error.code || '')) throw new PhotoError('Order or event not found.', 404);
    if (/idempotency_conflict|payment_unresolved|refund_exceeds_payment|refund_binding_|refund_reservation_mismatch|shipping_.*(?:invalid|mismatch|ineligible|not_pending)|fulfillment_already_claimed|invalid_.*action|invalid_refund_request|admin_justification_required/.test(result.error.message || '')) {
      throw new PhotoError('Action conflicts with the current payment, fulfillment, or refund request. Reuse the original refund details when retrying.', 409);
    }
    throw new PhotoError('Administration action is temporarily unavailable.', 503);
  }
  return result.data;
}

async function orders(client,env) {
  const tracking = supplierTrackingConfiguration(env);
  const list = checked(await client.from('gallery_orders').select(`${ORDER_FIELDS},items`)
    .order('created_at', { ascending: false }).limit(100));
  if (!list.length) return { list: [],tracking };
  const ids = list.map(row => row.id);
  const [checkouts, payments, fulfillments, progress, jobs, shipments] = await Promise.all([
    client.from('checkout_sessions').select('order_id,payment_status,fulfillment_status,tax_status,risk_hold,shipping_review')
      .in('order_id', ids).limit(100).then(checked),
    client.from('payments').select('order_id,status').in('order_id', ids).limit(100).then(checked),
    client.from('print_fulfillments').select('order_id,shipping_address,manual_hold,status,supplier_order_id,supplier_status')
      .in('order_id', ids).limit(100).then(checked),
    client.from('supplier_order_progress').select('order_id,snapshot,last_checked_at,last_error').in('order_id',ids).limit(100).then(checked),
    client.from('print_preparation_jobs').select('order_id,status').in('order_id', ids).limit(500).then(checked),
    client.from('shipments').select('order_id,carrier,tracking_number,tracking_url,status,shipped_at,delivered_at').in('order_id', ids).limit(500).then(checked),
  ]);
  // One signed thumbnail per order, requested in a single storage call.
  const firstItem = row => (row.items || [])[0] || {};
  const previewPaths = [...new Set(list.map(row => firstItem(row).previewStoragePath).filter(path => typeof path === 'string' && path))];
  const thumbs = new Map();
  if (previewPaths.length) {
    const signedUrls = await client.storage.from('artworks').createSignedUrls(previewPaths, 300);
    for (const entry of signedUrls.data || []) if (!entry.error && entry.signedUrl) thumbs.set(entry.path, entry.signedUrl);
  }
  const checkoutById = new Map(checkouts.map(row => [row.order_id, row]));
  const paymentById = new Map(payments.map(row => [row.order_id, row]));
  const fulfillmentById = new Map(fulfillments.map(row => [row.order_id, row]));
  const progressById = new Map(progress.map(row => [row.order_id,row]));
  return {tracking, list: list.map(row => ({ ...row, checkout: checkoutById.has(row.id)
    ? pick(checkoutById.get(row.id), ['order_id','payment_status','fulfillment_status','tax_status','risk_hold','shipping_review']) : null,
    payment: paymentById.has(row.id) ? pick(paymentById.get(row.id), ['order_id','status']) : null,
    customerName: typeof fulfillmentById.get(row.id)?.shipping_address?.name === 'string'
      ? fulfillmentById.get(row.id).shipping_address.name.slice(0,200) : null,
    fulfillment: pick(fulfillmentById.get(row.id), ['status','manual_hold','supplier_status']),
    lifecycle:orderLifecycle({order:row,payment:paymentById.get(row.id),fulfillment:fulfillmentById.get(row.id),progress:progressById.get(row.id),tracking}),
    printsAwaitingApproval: jobs.filter(job => job.order_id === row.id && job.status === 'review').length,
    printProblems: jobs.filter(job => job.order_id === row.id && ['held', 'failed'].includes(job.status)).length,
    shipments: shipments.filter(item => item.order_id === row.id).map(item => pick(item, ['carrier','tracking_number','tracking_url','status','shipped_at','delivered_at'])),
    summary: (row.items || []).map(item => ({ size: item.size, frame: item.frame, quantity: item.quantity, digital: item.digitalAddon === true })),
    thumbnailUrl: thumbs.get(firstItem(row).previewStoragePath) || null,
    items: undefined })) };
}

async function failedWebhooks(client) {
  return { list: checked(await client.from('webhook_events').select(WEBHOOK_FIELDS)
    .eq('provider', 'stripe').eq('status', 'failed').order('received_at', { ascending: false }).limit(100)) };
}

async function inspection(id, client, sign, env) {
  const order = checked(await client.from('gallery_orders').select(`${ORDER_FIELDS},items,procurement_snapshot`)
    .eq('id', id).maybeSingle());
  if (!order) throw new PhotoError('Order not found.', 404);
  const [checkout, payment, refunds, fulfillment, audit, progress, history, jobs, shipments] = await Promise.all([
    client.from('checkout_sessions').select(`${CHECKOUT_FIELDS},commerce_cost_snapshot,product_snapshot`).eq('order_id', id).maybeSingle().then(checked),
    client.from('payments').select(PAYMENT_FIELDS).eq('order_id', id).maybeSingle().then(checked),
    client.from('refunds').select('id,order_id,external_id,request_uuid,actor,reason,amount_cents,currency,status,stripe_created_at,created_at')
      .eq('order_id', id).order('created_at', { ascending: false }).limit(100).then(checked),
    client.from('print_fulfillments').select('order_id,status,error_message,manual_hold,supplier_order_id,supplier_status,attempt_count,submission_started,shipping_address')
      .eq('order_id', id).maybeSingle().then(checked),
    client.from('print_fulfillment_audit').select('created_at,actor,action,reason,job_id')
      .eq('order_id', id).order('created_at', { ascending: false }).limit(100).then(checked),
    client.from('supplier_order_progress').select('order_id,snapshot,last_checked_at,last_error').eq('order_id',id).maybeSingle().then(checked),
    client.from('supplier_status_history').select('observed_at,snapshot,source').eq('order_id',id).order('observed_at',{ascending:false}).limit(50).then(checked),
    client.from('print_preparation_jobs').select('id,status,error_message,created_at,completed_at').eq('order_id',id).limit(100).then(checked),
    client.from('shipments').select('carrier,tracking_number,tracking_url,status,shipped_at,delivered_at,updated_at').eq('order_id',id).limit(100).then(checked),
  ]);
  const [emails, contact] = await Promise.all([
    // Email status is a convenience: never let it block opening an order.
    client.from('customer_communication_jobs').select('kind,status,created_at,updated_at').eq('order_id', id)
      .order('created_at', { ascending: false }).limit(50).then(checked).catch(() => []),
    client.from('order_email_outbox').select('recipient').eq('order_id', id).eq('kind', 'confirmation').maybeSingle().then(checked).catch(() => null),
  ]);
  const items = [];
  // Preserve immutable purchased identity/configuration/prices, never reprice or
  // substitute the artwork's current version. Private paths never cross HTTP.
  for (const [index, item] of (order.items || []).entries()) {
    let previewPath = item.previewStoragePath;
    if (!previewPath && UUID.test(item.artworkVersionId || '')) {
      const version = checked(await client.from('artwork_versions').select('preview_storage_path')
        .eq('id', item.artworkVersionId).maybeSingle());
      previewPath = version?.preview_storage_path;
    }
    const snapshot = Object.fromEntries(ITEM_FIELDS.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]]));
    // Paid digital copies: a short-lived download of the exact file the customer bought.
    let digitalDownloadUrl = null;
    const paid = ['paid', 'partially_refunded', 'disputed'].includes(payment?.status);
    if (item.digitalAddon === true && paid && typeof item.masterStoragePath === 'string' && item.masterStoragePath) {
      const extension = (item.masterStoragePath.match(/\.(png|jpe?g|webp)$/i)?.[1] || 'png').toLowerCase();
      const name = `companion-piece-${String(id).slice(0, 8)}-${index + 1}.${extension}`;
      const link = await client.storage.from('artworks').createSignedUrl(item.masterStoragePath, 300, { download: name });
      digitalDownloadUrl = link.error ? null : link.data?.signedUrl || null;
    }
    items.push({ ...snapshot, previewUrl: await sign('artworks', previewPath), digitalDownloadUrl });
  }
  if (checkout) checkout.product_snapshot = (checkout.product_snapshot || []).map(line => ({
    ...pick(line, ['lineNumber', 'orderItemId']),
    mapping: { ...pick(line.mapping, MAPPING_FIELDS), product_info: pick(line.mapping?.product_info,
      ['catalogProductId', 'size', 'orientation', 'frameColor', 'paperType', 'includeMats']) },
    variant: pick(line.variant, ['id', 'product_id', 'size', 'frame', 'price_cents', 'supplier_product_id',
      'print_width_inches', 'print_height_inches', 'aspect_ratio', 'orientation', 'frame_material',
      'frame_finish', 'frame_tier', 'paper_type', 'mat_configuration', 'production_cost_cents',
      'supplier_mapping_verified_at', 'supplier_mapping_verified_by']),
  }));
  if (fulfillment?.shipping_address) fulfillment.shipping_address = pick(fulfillment.shipping_address, ADDRESS_FIELDS);
  const tracking = supplierTrackingConfiguration(env);
  return { order: { ...order, items }, checkout, payment, refunds, fulfillment, audit, tracking, shipments, supplierHistory:history,
    customerEmail: contact?.recipient || null, emails,
    lifecycle:orderLifecycle({order,payment,fulfillment,jobs,progress,tracking}),
    reconciliation: 'Costs shown are immutable estimates, not reconciled actuals. Manually compare supplier invoices, Stripe balance transaction fees, shipping, generation and print-processing expenses against these snapshots; retain evidence in the operations ledger. Refund and payment states are authoritative only after verified webhook processing.' };
}

export async function performRefund(client, stripe, env, { id, actor, input }) {
  if (!UUID.test(input.requestId || '') || !Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new PhotoError('A UUID request ID and positive integer amount in cents are required.', 400);
  }
  if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000) {
    throw new PhotoError('Enter a refund reason (up to 1,000 characters).', 400);
  }
  assertStripeReady(env);
  if (!stripe?.refunds?.create || !stripe?.refunds?.retrieve) throw new PhotoError('Refund service is unavailable.', 503);
  const payment = checked(await client.from('payments').select('payment_intent_id,livemode').eq('order_id', id).maybeSingle());
  if (!payment) throw new PhotoError('Settled payment not found.', 404);
  const live = /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || '');
  if (typeof payment.livemode !== 'boolean' || payment.livemode !== live) {
    throw new PhotoError('Payment environment does not match the configured refund service.', 409);
  }
  const reservation = await actionRpc(client, 'commerce_prepare_refund', { order_uuid: id, actor,
    request_uuid: input.requestId, amount_cents: input.amountCents, reason: input.reason.trim() });
  // Read the original timestamp after reservation, never reset the retention
  // clock on retry. A missing/invalid clock must not permit another creation.
  const attempt = checked(await client.from('refunds').select('created_at')
    .eq('request_uuid', reservation.requestId).eq('order_id', id).maybeSingle());
  let result;
  try {
    if (reservation.refundId) {
      result = await stripe.refunds.retrieve(reservation.refundId);
    } else {
      const createdAt = typeof attempt?.created_at === 'string' ? Date.parse(attempt.created_at) : NaN;
      if (!Number.isFinite(createdAt) || createdAt > Date.now()) {
        throw new PhotoError('Refund reservation timestamp is unresolved. Manual reconciliation required; reservation and hold retained.', 409);
      }
      if (Date.now() - createdAt >= 23 * 60 * 60 * 1000) {
        if (!stripe.refunds.list) throw new Error();
        // Stripe may discard an idempotency key after 24 hours. Never create
        // against an old ambiguous attempt, even when a complete search is empty.
        const refunds = await stripe.refunds.list({ payment_intent: reservation.paymentIntentId, limit: 100 })
          .autoPagingToArray({ limit: 10000 });
        const matches = refunds.filter(row => row.metadata?.requestId === reservation.requestId);
        if (refunds.length >= 10000 || matches.length !== 1) {
          throw new PhotoError(matches.length > 1
            ? 'Multiple Stripe refunds match this request. Conflict: manual reconciliation required; reservation and hold retained.'
            : 'Stripe refund reconciliation is incomplete or has no match. Manual reconciliation required; reservation and hold retained.', 409);
        }
        result = matches[0];
      } else {
        result = await stripe.refunds.create({ payment_intent: reservation.paymentIntentId, amount: reservation.amountCents,
          metadata: { requestId: reservation.requestId } }, { idempotencyKey: reservation.idempotencyKey });
      }
    }
  } catch (error) {
    // Keep intentional reconciliation conflicts distinct from transport errors.
    if (error instanceof PhotoError) throw error;
    // An ambiguous failure may already have created the provider refund.
    throw new PhotoError('Refund service unavailable. Reservation retained; retry with the same request ID, amount and reason.', 503);
  }
  if (typeof result?.id !== 'string' || !/^re_[A-Za-z0-9_]+$/.test(result.id) || result.id.length > 255 ||
      result.amount !== reservation.amountCents || result.currency !== reservation.currency ||
      (typeof result.payment_intent === 'string' ? result.payment_intent : result.payment_intent?.id) !== reservation.paymentIntentId ||
      result.livemode !== live || (reservation.refundId && result.id !== reservation.refundId)) {
    throw new PhotoError('Stripe refund response does not match the reservation. Manual reconciliation required; reservation and hold retained.', 409);
  }
  await actionRpc(client, 'commerce_bind_refund', { order_uuid: id, request_uuid: reservation.requestId, external_id: result.id });
  // Binding persists identity only. Settlement and financial audit remain
  // exclusively authoritative after verified webhook processing.
  return { status: 'requested', refundId: result.id, requestId: reservation.requestId,
    message: 'Refund requested. Verified webhook processing is pending; the payment state has not been changed by this response.' };
}

// Dependencies are server-owned, never sourced from the HTTP action body.
export async function handleCommerceAdmin(request, response, url, {
  readBody, sendJson, stripe, client = db, env = process.env, limit = rateLimit, sign = signed,
}) {
  if (url.pathname !== BASE && !url.pathname.startsWith(BASE + '/')) return false;
  const actor = await printAdminUser(client, request.headers.authorization,
    env.COMMERCE_ADMIN_USER_IDS || env.PRINT_ADMIN_USER_IDS);
  if (request.method === 'POST') sameOrigin(request, env);
  await limit(`commerce-admin:${actor}`, 30, 60);
  response.setHeader('Cache-Control', 'private, no-store');
  if (request.method === 'GET' && url.pathname === BASE) {
    sendJson(response, 200, await orders(client,env));
    return true;
  }
  if (request.method === 'GET' && url.pathname === BASE + '/webhooks') {
    sendJson(response, 200, await failedWebhooks(client));
    return true;
  }
  const eventMatch = /^\/api\/admin\/orders\/webhooks\/([^/]+)$/.exec(url.pathname);
  if (eventMatch && UUID.test(eventMatch[1])) {
    if (request.method !== 'POST') throw new PhotoError('Method not allowed.', 405);
    const input = await inputBody(request, readBody);
    if (input.action !== 'retry') throw new PhotoError('Choose retry for a failed webhook.', 400);
    const event = checked(await client.from('webhook_events').select('id,status').eq('id', eventMatch[1])
      .eq('provider', 'stripe').maybeSingle());
    if (!event) throw new PhotoError('Webhook not found.', 404);
    if (event.status !== 'failed') throw new PhotoError('Only failed webhooks can be retried.', 409);
    const result = await actionRpc(client, 'commerce_process_webhook', { event_uuid: event.id });
    sendJson(response, result?.ok ? 200 : 409, result?.ok ? { ok: true } : {
      error: 'Webhook processing failed again. The durable event remains available for investigation and retry.' });
    return true;
  }
  const orderMatch = /^\/api\/admin\/orders\/([^/]+)$/.exec(url.pathname);
  if (!orderMatch || !UUID.test(orderMatch[1])) throw new PhotoError('Administration route not found.', 404);
  const id = orderMatch[1];
  if (request.method === 'GET') {
    sendJson(response, 200, await inspection(id, client, sign,env));
    return true;
  }
  if (request.method !== 'POST') throw new PhotoError('Method not allowed.', 405);
  const input = await inputBody(request, readBody);
  if (!['hold', 'release', 'refund', 'resolve-shipping'].includes(input.action) || typeof input.reason !== 'string' ||
      !input.reason.trim() || input.reason.length > 1000) {
    throw new PhotoError('Choose an action and enter a reason (up to 1,000 characters).', 400);
  }
  let result;
  if (input.action === 'refund') result = await performRefund(client, stripe, env, { id, actor, input });
  else if (input.action === 'resolve-shipping') {
    const fields = ['name', 'line1', 'line2', 'city', 'state', 'postalCode', 'country'];
    const destination = input.destination;
    if (!destination || typeof destination !== 'object' || Array.isArray(destination) ||
        fields.some(key => key === 'line2' ? destination[key] != null && typeof destination[key] !== 'string'
          : typeof destination[key] !== 'string' || !destination[key].trim()) ||
        fields.some(key => typeof destination[key] === 'string' &&
          (destination[key].length > 300 || /[\x00-\x1f\x7f]/.test(destination[key])))) {
      throw new PhotoError('Confirm the complete actual persisted shipping address.', 400);
    }
    result = await actionRpc(client, 'commerce_resolve_shipping', { order_uuid: id, actor,
      reason: input.reason.trim(), destination: Object.fromEntries(fields.map(key => [key, destination[key] ?? null])) });
  } else result = await actionRpc(client, 'commerce_admin_action', {
    order_uuid: id, actor, action: input.action, reason: input.reason.trim(),
  });
  sendJson(response, 200, result);
  return true;
}