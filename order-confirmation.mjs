import { createHmac, timingSafeEqual } from 'node:crypto';
import { PhotoError } from './photo-processing.mjs';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const LIFETIME = 30 * 86400;
function secret(env) {
  if (typeof env.SESSION_HMAC_SECRET !== 'string' || env.SESSION_HMAC_SECRET.length < 32) throw new Error('confirmation_unavailable');
  return env.SESSION_HMAC_SECRET;
}
/** Stable across leases/retries: only immutable job identity and creation time. */
export function confirmationToken(orderId, jobId, createdAt, env = process.env) {
  const issued = Math.floor(Date.parse(createdAt) / 1000);
  if (!UUID.test(orderId || '') || !UUID.test(jobId || '') || !Number.isSafeInteger(issued) || issued < 0) throw new Error('confirmation_identity_invalid');
  const payload = `v1.${orderId.toLowerCase()}.${jobId.toLowerCase()}.${issued + LIFETIME}`;
  return `${payload}.${createHmac('sha256', secret(env)).update(`goodcompany:order-confirmation:${payload}`).digest('base64url')}`;
}
export function verifyConfirmationToken(token, orderId, env = process.env, now = Date.now()) {
  try {
    if (typeof token !== 'string' || token.length > 256 || !UUID.test(orderId || '')) return false;
    const parts = token.split('.');
    if (parts.length !== 5 || parts[0] !== 'v1' || parts[1] !== orderId.toLowerCase() || !UUID.test(parts[2])
      || !/^\d{1,12}$/.test(parts[3]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[4])) return false;
    const expiry = Number(parts[3]);
    if (!Number.isFinite(now) || expiry <= now / 1000 || expiry > now / 1000 + LIFETIME + 60) return false;
    const expected = createHmac('sha256', secret(env)).update(`goodcompany:order-confirmation:${parts.slice(0,4).join('.')}`).digest();
    const supplied = Buffer.from(parts[4], 'base64url');
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  } catch { return false; }
}
/** Query strings are deliberately not accepted. Invalid supplied credentials fail closed. */
export function confirmationCredential(request, orderId, env = process.env) {
  const headers = request.headers;
  const header = name => typeof headers.get === 'function' ? headers.get(name) : headers[name];
  const dedicated = header('x-order-confirmation-token'), authorization = header('authorization');
  if (dedicated == null && authorization == null) return null;
  const token = dedicated ?? (typeof authorization === 'string' && /^Bearer \S+$/.test(authorization) ? authorization.slice(7) : '');
  if ((dedicated != null && authorization != null) || !verifyConfirmationToken(token, orderId, env)) throw new PhotoError('Order not found.', 404);
  return token;
}
export function confirmationLink(orderId, jobId, createdAt, env = process.env) {
  const origin = new URL(env.APP_ORIGIN || env.APP_URL);
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
    || (origin.protocol !== 'https:' && !(env.COMMUNICATIONS_MODE === 'sandbox' && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname)))) throw new Error('communications_origin_invalid');
  return new URL(`/?order=${orderId}#confirmation=${confirmationToken(orderId, jobId, createdAt, env)}`, origin).href;
}
export function confirmationAddress(address) {
  if (!address) return null;
  return { name: address.name || null, line1: address.street1 || address.line1 || null,
    line2: address.street2 || address.line2 || null, city: address.city || null, state: address.state || null,
    postalCode: address.zipcode || address.postalCode || address.postal_code || null, country: address.country || null };
}
export function confirmationProgress(status, held = false, localStatus = null) {
  if (held) return 'awaiting_review';
  return ({ Delivered: 'delivered', Shipped: 'shipped', Canceled: 'canceled', InProduction: 'in_production',
    Printing: 'in_production', Received: 'preparing', ImagesProcessing: 'preparing', PendingFulfillmentAction: 'awaiting_review' })[status]
    || ({ preparing: 'preparing', ready: 'preparing', submitting: 'preparing', submitted: 'preparing',
      queued: 'preparing', rendering: 'preparing', uploading: 'preparing', held: 'awaiting_review',
      supplier_review: 'awaiting_review', failed: 'failed', canceled: 'canceled' })[localStatus] || 'not_started';
}
/** An intent/request is not evidence of provider acceptance. Terminal failures
 * must never become a successful send simply because a provider ID exists. */
export function confirmationEmailStatus(evidence) {
  if (['failed', 'bounced', 'complained', 'suppressed'].includes(evidence?.status)) return 'failed';
  return ['accepted', 'sent', 'delivered'].includes(evidence?.status)
    && typeof (evidence.provider_id ?? evidence.providerId) === 'string'
    && Boolean((evidence.provider_id ?? evidence.providerId).trim()) ? 'sent' : null;
}

/** Public delivery evidence only; never project provider identity or errors. */
export function confirmationEmailDelivery(evidence) {
  const status = evidence?.deliveryStatus ?? evidence?.status;
  const allowed = ['queued', 'running', 'retry', 'review', 'accepted', 'sent', 'delivered',
    'failed', 'bounced', 'complained', 'suppressed', 'disabled'];
  const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
  return { deliveryStatus: allowed.includes(status) ? status : null,
    acceptedAt: timestamp(evidence?.accepted_at ?? evidence?.acceptedAt),
    deliveredAt: timestamp(evidence?.delivered_at ?? evidence?.deliveredAt) };
}