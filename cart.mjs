import { createHash } from 'node:crypto';
import { PhotoError } from './photo-processing.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFLICTS = /revision_conflict|idempotency_conflict|already_claimed|artwork_identity_immutable/;
const UNAVAILABLE = /artwork_unavailable|cart_unavailable|cart_empty/;
const INVALID = /invalid_|cart_limit|quantity.*check|cart_items_quantity_check|out of range|invalid input syntax/;

function sessionId(session) {
  if (!session || !UUID.test(session.id ?? '')) throw new PhotoError('Your cart session has expired.', 401, 'session_expired');
  return session.id;
}

async function rpc(db, name, args) {
  let result;
  try { result = await db.rpc(name, args); }
  catch { throw new PhotoError('Your cart could not be saved. Please try again.', 503, 'cart_failed'); }
  if (result.error) {
    const message = result.error.message ?? '';
    const code = message.match(/\b(?:revision_conflict|idempotency_conflict|already_claimed|artwork_identity_immutable|artwork_unavailable|cart_unavailable|cart_empty|session_expired|item_not_found|artwork_not_found|customer_not_found|order_not_found)\b/)?.[0];
    if (/session_expired/.test(message)) throw new PhotoError('Your cart session has expired.', 401, 'session_expired');
    if (CONFLICTS.test(message)) throw new PhotoError('Your cart changed. Refresh it before trying again.', 409, code);
    if (UNAVAILABLE.test(message)) throw new PhotoError('This cart cannot be checked out. Review unavailable items.', 409, code);
    if (/item_not_found|artwork_not_found|customer_not_found|order_not_found/.test(message)) throw new PhotoError('Cart selection not found.', 404, code);
    if (INVALID.test(message)) throw new PhotoError('Invalid cart selection.', 400, 'invalid_cart');
    throw new PhotoError('Your cart could not be saved. Please try again.', 503, 'cart_failed');
  }
  if (!result.data) throw new PhotoError('Your cart could not be loaded.', 503, 'cart_failed');
  return result.data;
}

function operation(body, checkout = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !UUID.test(body.mutationId ?? '') ||
      !Number.isSafeInteger(body.revision) || body.revision < 0 || body.revision > 2147483647) {
    throw new PhotoError('A mutation UUID and current cart revision are required.', 400, 'invalid_cart');
  }
  if (!checkout) {
    if (!['add', 'update', 'remove', 'replace', 'add_bundle'].includes(body.type)) throw new PhotoError('Invalid cart operation.', 400, 'invalid_cart');
    if (['update', 'remove'].includes(body.type) && !UUID.test(body.itemId ?? '')) throw new PhotoError('Invalid cart item.', 400, 'invalid_cart');
    if (['add', 'update'].includes(body.type) && (!body.item || typeof body.item !== 'object' || Array.isArray(body.item))) {
      throw new PhotoError('Invalid cart item.', 400, 'invalid_cart');
    }
    if (body.type === 'replace' && (!Array.isArray(body.items) || body.items.length > 30)) throw new PhotoError('Invalid cart items.', 400, 'invalid_cart');
    if (body.type === 'add_bundle' && (!Array.isArray(body.items) || ![2,3].includes(body.items.length))) throw new PhotoError('Choose two or three artwork versions.', 400, 'invalid_cart');
  }
  // Pass the original operation to the receipt ledger; reusing a UUID with even
  // different ignored client fields must not silently become a different write.
  return body;
}

async function publicCart(db, cart) {
  const notices = [...cart.notices];
  const items = await Promise.all(cart.items.map(async item => {
    const { masterStoragePath, previewStoragePath, ...publicItem } = item;
    let previewUrl = null;
    if (previewStoragePath) {
      try {
        const result = await db.storage.from('artworks').createSignedUrl(previewStoragePath, 300);
        if (!result.error && result.data?.signedUrl) previewUrl = result.data.signedUrl;
      } catch { /* Storage failures leave the exact selection visible, never substitute artwork. */ }
    }
    if (!previewUrl) notices.push({ code: 'preview_unavailable', itemId: item.id });
    return { ...publicItem, previewUrl };
  }));
  return { ...cart, items, notices };
}

/** db is a trusted service-role Supabase client; session is server-verified. */
export async function getCart(db, session) {
  return publicCart(db, await rpc(db, 'get_cart', { owner_id: sessionId(session) }));
}

/** Quantity on add increments a matching configuration; update sets quantity. */
export async function mutateCart(db, session, body) {
  return publicCart(db, await rpc(db, 'mutate_cart', { owner_id: sessionId(session), body: operation(body) }));
}

/** customerId MUST come from verified authentication, never from request JSON. */
export async function claimCart(db, session, customerId) {
  if (!UUID.test(customerId ?? '')) throw new PhotoError('Verified sign-in required.', 401, 'customer_not_found');
  return publicCart(db, await rpc(db, 'claim_cart', { owner_id: sessionId(session), verified_customer: customerId }));
}

/** Server-only: contains retained version paths, not signed URLs or client prices.
 * Bind gallery_orders.stripe_session_id to the created Checkout Session before
 * accepting verified paid webhooks through record_gallery_payment.
 * totalCents is merchandise; shippingCents is the configured standard charge
 * (zero when eligible). amountCents retains that immutable expected baseline.
 * Three-argument record_gallery_payment calls require an exact baseline match.
 * For authoritative Stripe shipping/tax, trusted verified paid webhooks must
 * pass merchandise_cents: session.amount_subtotal and currency_code:
 * session.currency alongside total_cents: session.amount_total. SQL validates
 * merchandise/currency and stores the final total in settled_amount_cents;
 * it cannot independently verify the shipping rate or split shipping from tax.
 * Legacy (cart_id null) orders accept verified USD totals with the original
 * JSON-cart clearing semantics, without comparing to absent cart merchandise.
 * Replays return current binding/status, including paid or expired attempts.
 * Use checkoutIdentifier in Stripe integration_identifier and the order ID in
 * its idempotency key. GET stripeSessionId before reusing a bound session; only
 * after Stripe confirms expired call expireCartCheckout, then snapshot with a
 * NEW mutation UUID (the old receipt intentionally still identifies its attempt).
 */
export async function snapshotCheckout(db, session, body) {
  const order = await rpc(db, 'snapshot_checkout', { owner_id: sessionId(session), body: operation(body, true) });
  return checkoutOrder(order);
}

function checkoutOrder(order) {
  // UUID entropy supplies a stable eight-letter suffix; retries must not change
  // Stripe create parameters under the same order-derived idempotency key.
  const suffix = [...createHash('sha256').update(order.id).digest().subarray(0, 8)]
    .map(byte => String.fromCharCode(97 + byte % 26)).join('');
  return {
    id: order.id, sessionId: order.session_id, cartId: order.cart_id,
    checkoutAttemptId: order.checkoutAttemptId || null,
    customerId: order.customer_id, cartRevision: order.cart_revision,
    currency: order.currency, status: order.status, items: order.items,
    stripeSessionId: order.stripe_session_id ?? null,
    checkoutExpired: order.checkout_expired ?? false,
    checkoutState: order.status === 'paid' ? 'completed' : order.checkout_expired ? 'expired' : order.stripe_session_id ? 'open' : 'pending',
    checkoutIdentifier: `goodcompany_web_${suffix}`,
    checkoutMetadata: { storefront: 'goodcompanyart', orderId: order.id, gallery_order_id: order.id, cart_id: order.cart_id,
      ...(order.checkoutAttemptId ? { checkout_attempt_id: order.checkoutAttemptId } : {}),
      cart_revision: String(order.cart_revision) },
    retentionRequiredUntil: order.retention_required_until ?? null,
    subtotalCents: order.subtotal_cents, discountCents: order.discount_cents,
    totalCents: order.total_cents, shippingCents: order.shipping_cents, amountCents: order.amount_cents,
    settledAmountCents: order.settled_amount_cents ?? null,
  };
}

/** Server-only: invoke only after GET of this exact bound Stripe session confirms
 * expiration. A racing verified payment wins and returns completed, not expired.
 * checkoutState=open means bound locally; Stripe GET is authoritative for state.
 */
export async function expireCartCheckout(db, session, orderId, checkoutId) {
  const ownerId = sessionId(session);
  if (!UUID.test(orderId ?? '') || typeof checkoutId !== 'string' || !/^cs_(?:test_|live_)?[a-zA-Z0-9]+$/.test(checkoutId)) {
    throw new PhotoError('Invalid checkout binding.', 400, 'invalid_cart');
  }
  return checkoutOrder(await rpc(db, 'expire_cart_checkout', {
    owner_id: ownerId, order_uuid: orderId, checkout_id: checkoutId,
  }));
}

/** Split remainder cents into at most two prices per snapshot line. Never apply
 * a second Stripe coupon: SQL has already allocated all bundle discounts.
 */
export function checkoutProductDisplay(item, catalog = {}, sandbox = false) {
  const designKey = item.productId || item.designId;
  const design = Object.hasOwn(catalog.designNames || {}, designKey) ? catalog.designNames[designKey] : 'Personalized pet artwork';
  const frame = Object.hasOwn(catalog.frameLabels || {}, item.frame) ? catalog.frameLabels[item.frame] : 'Selected frame';
  return {
    name: `${design} — framed pet artwork`,
    description: `${item.size} inch print · ${frame} frame${item.digitalAddon ? ' · Digital copy included' : ''}.${sandbox ? ' Test payment only; no print order or fulfillment.' : ''}`,
  };
}

export function stripeLineItems(order, catalog = {}) {
  if (order.currency !== 'usd' || !Array.isArray(order.items) || !order.items.length) throw new PhotoError('Invalid checkout snapshot.', 400, 'invalid_cart');
  const lines = order.items.flatMap(item => {
    if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 99 ||
        !Number.isSafeInteger(item.linePayableCents) || item.linePayableCents < item.quantity ||
        !UUID.test(item.id ?? '') || !UUID.test(item.artworkVersionId ?? '')) throw new PhotoError('Invalid checkout snapshot.', 400, 'invalid_cart');
    const unit = Math.floor(item.linePayableCents / item.quantity);
    const remainder = item.linePayableCents % item.quantity;
    return [[unit, item.quantity - remainder], [unit + 1, remainder]].filter(([, quantity]) => quantity > 0).map(([unitAmount, quantity]) => ({
      quantity,
      price_data: {
        currency: order.currency, unit_amount: unitAmount,
        product_data: {
          ...checkoutProductDisplay(item, catalog),
          metadata: { cart_item_id: item.id, artwork_version_id: item.artworkVersionId },
        },
      },
    }));
  });
  const total = lines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0);
  if (total !== order.totalCents) throw new PhotoError('Invalid checkout snapshot total.', 400, 'invalid_cart');
  return lines;
}