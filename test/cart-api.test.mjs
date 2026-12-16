import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { getCart, mutateCart, claimCart, snapshotCheckout, expireCartCheckout, stripeLineItems } from '../cart.mjs';
import { publicCatalog } from '../catalog.mjs';

const session = { id: randomUUID() };
const item = {
  id: randomUUID(), artworkId: randomUUID(), artworkVersionId: randomUUID(),
  productId: 'oil-0', petId: randomUUID(), photoId: randomUUID(), petName: 'Miso',
  designId: 'oil-0', productVariantId: randomUUID(), printWidthInches: 12, printHeightInches: 16,
  aspectRatio: '3:4', orientation: 'portrait', frameMaterial: 'oak', frameFinish: 'natural', frameTier: 'wood',
  paperType: '230 gsm archival matte', matConfiguration: 'generous white mat', supplierProductId: null,
  bundleId: null, updatedAt: '2026-12-05T12:00:00Z',
  size: '12 × 16', frame: 'oak', quantity: 3, digitalAddon: false, bundle: 'auto',
  unitPriceCents: 8900, lineSubtotalCents: 26700, discountCents: 4799, linePayableCents: 21901,
  masterStoragePath: 'private/master.png', previewStoragePath: 'private/preview.webp', available: true,
};
const cart = { id: randomUUID(), revision: 1, currency: 'usd', guestSessionId: session.id, customerId: null,
  expiresAt: '2027-06-03T12:00:00Z', status: 'active', items: [item], subtotalCents: 26700, discountCents: 4799, totalCents: 21901, freeShippingEligible: true, notices: [] };

test('cart adapter validates operations before issuing RPCs and trusts SQL, not session customer fields', async () => {
  const calls = [];
  const db = {
    rpc: async (name, args) => { calls.push({ name, args }); return { data: structuredClone(cart), error: null }; },
    storage: { from: bucket => ({ createSignedUrl: async (path, seconds) => {
      assert.equal(bucket, 'artworks'); assert.equal(path, item.previewStoragePath); assert.equal(seconds, 300);
      return { data: { signedUrl: `https://private.example/?nonce=${randomUUID()}` }, error: null };
    } }) },
  };
  for (const body of [null, {}, { mutationId: randomUUID(), revision: -1 }, { mutationId: 'no', revision: 0 },
    { mutationId: randomUUID(), revision: 0.5 }, { mutationId: randomUUID(), revision: 0, type: 'add', item: [] },
    { mutationId: randomUUID(), revision: 0, type: 'remove', itemId: 'other' }]) {
    await assert.rejects(mutateCart(db, session, body), error => error.statusCode === 400);
  }
  await assert.rejects(getCart(db, null), error => error.statusCode === 401);
  await assert.rejects(claimCart(db, session, 'not-a-uuid'), error => error.statusCode === 401);
  assert.equal(calls.length, 0);
  const first = await getCart(db, { ...session, customer_id: randomUUID() });
  const second = await getCart(db, session);
  assert.deepEqual(calls[0], { name: 'get_cart', args: { owner_id: session.id } });
  assert.notEqual(first.items[0].previewUrl, second.items[0].previewUrl);
  assert.equal(first.items[0].artworkId, item.artworkId);
  for (const key of ['designId', 'productVariantId', 'printWidthInches', 'printHeightInches', 'aspectRatio',
    'orientation', 'frameMaterial', 'frameFinish', 'frameTier', 'paperType', 'matConfiguration',
    'supplierProductId', 'unitPriceCents', 'bundleId', 'updatedAt']) assert.equal(first.items[0][key], item[key]);
  assert.equal(first.guestSessionId, session.id);
  assert.equal(first.expiresAt, cart.expiresAt);
  assert.equal('masterStoragePath' in first.items[0], false);
  assert.equal('previewStoragePath' in first.items[0], false);
  const body = { type: 'update', mutationId: randomUUID(), revision: 1, itemId: item.id, item: { quantity: 4, unitPriceCents: 1 } };
  await mutateCart(db, session, body);
  assert.deepEqual(calls.at(-1), { name: 'mutate_cart', args: { owner_id: session.id, body } });
});

test('storage errors do not drop selections, leak masters, or substitute artwork', async () => {
  const db = {
    rpc: async () => ({ data: structuredClone(cart), error: null }),
    storage: { from: () => ({ createSignedUrl: async () => { throw new Error('storage down'); } }) },
  };
  const result = await getCart(db, session);
  assert.equal(result.items[0].previewUrl, null);
  assert.equal(result.items[0].artworkVersionId, item.artworkVersionId);
  assert.deepEqual(result.notices, [{ code: 'preview_unavailable', itemId: item.id }]);
});

test('restore and mutation preserve SQL price_changed notices and revised prices', async () => {
  const notice = { code: 'price_changed', itemId: item.id, previousUnitPriceCents: 8800, unitPriceCents: 8900 };
  const db = {
    rpc: async () => ({ data: { ...structuredClone(cart), revision: 2, notices: [notice] }, error: null }),
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://private.example/preview' } }) }) },
  };
  for (const result of [await getCart(db, session), await mutateCart(db, session, {
    mutationId: randomUUID(), revision: 1, type: 'update', itemId: item.id, item: { quantity: 3 },
  })]) {
    assert.equal(result.revision, 2);
    assert.deepEqual(result.notices, [notice]);
    assert.equal(result.items[0].unitPriceCents, 8900);
    assert.equal('masterStoragePath' in result.items[0], false);
  }
});

test('RPC errors map to safe PhotoErrors without leaking SQL or network details', async () => {
  for (const [message, status, code] of [
    ['revision_conflict', 409, 'revision_conflict'], ['idempotency_conflict', 409, 'idempotency_conflict'],
    ['artwork_not_found', 404, 'artwork_not_found'], ['session_expired', 401, 'session_expired'],
    ['order_not_found', 404, 'order_not_found'],
    ['cart_unavailable', 409, 'cart_unavailable'], ['invalid_variant', 400, 'invalid_cart'],
    ['secret database diagnostics', 503, 'cart_failed'],
  ]) {
    await assert.rejects(getCart({ rpc: async () => ({ data: null, error: { message } }) }, session), error =>
      error.statusCode === status && error.code === code && !error.message.includes('secret'));
  }
  await assert.rejects(getCart({ rpc: async () => { throw new Error('secret host'); } }, session), error => error.statusCode === 503 && !error.message.includes('secret'));
});

test('checkout output keeps server-only immutable paths; Stripe handles remainder cents without double discount', async () => {
  const raw = { id: randomUUID(), session_id: session.id, customer_id: null, cart_id: cart.id, cart_revision: 1,
    currency: 'usd', status: 'pending', items: [structuredClone(item)], subtotal_cents: 26700,
    discount_cents: 4799, total_cents: 21901, shipping_cents: 0, amount_cents: 21901 };
  const db = { rpc: async (name, args) => {
    assert.equal(name, 'snapshot_checkout'); assert.equal(args.owner_id, session.id);
    return { data: raw, error: null };
  } };
  const order = await snapshotCheckout(db, session, { mutationId: randomUUID(), revision: 1 });
  assert.equal(order.cartRevision, 1);
  assert.equal(order.settledAmountCents, null);
  assert.equal(order.stripeSessionId, null);
  assert.equal(order.checkoutExpired, false);
  assert.equal(order.checkoutState, 'pending');
  assert.match(order.checkoutIdentifier, /^goodcompany_web_[a-z]{8}$/);
  assert.equal((await snapshotCheckout(db, session, { mutationId: randomUUID(), revision: 1 })).checkoutIdentifier, order.checkoutIdentifier);
  assert.deepEqual(order.checkoutMetadata, { storefront: 'goodcompanyart', orderId: raw.id, gallery_order_id: raw.id, cart_id: cart.id, cart_revision: '1' });
  assert.equal(order.items[0].matConfiguration, item.matConfiguration);
  assert.equal(order.items[0].masterStoragePath, item.masterStoragePath);
  const lines = stripeLineItems(order, await publicCatalog(null));
  assert.deepEqual(lines.map(line => [line.price_data.unit_amount, line.quantity]), [[7300, 2], [7301, 1]]);
  assert.equal(lines.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0), order.totalCents);
  assert.equal(lines[0].price_data.product_data.metadata.artwork_version_id, item.artworkVersionId);
  assert.equal(lines[0].price_data.product_data.metadata.cart_item_id, item.id);
  assert.equal(lines[0].price_data.product_data.name, 'The Martini — framed pet artwork');
  assert.equal(lines[0].price_data.product_data.description, '12 × 16 inch print · Natural oak frame.');
  const digital = stripeLineItems({ ...order, items: [{ ...item, productId: 'character-1', frame: 'metal-gold', digitalAddon: true }] }, await publicCatalog(null));
  assert.equal(digital[0].price_data.product_data.name, 'The Boop — framed pet artwork');
  assert.equal(digital[0].price_data.product_data.description, '12 × 16 inch print · Gold metal frame · Digital copy included.');
  await assert.rejects(snapshotCheckout(db, session, { revision: 1 }), error => error.statusCode === 400);
  assert.throws(() => stripeLineItems({ ...order, totalCents: 1 }), /snapshot total/);
  assert.throws(() => stripeLineItems({ ...order, items: [{ ...item, quantity: 0 }] }), /snapshot/);
});

test('checkout replay and expiration expose live state and validate the trusted RPC interface', async () => {
  const raw = { id: randomUUID(), session_id: session.id, cart_id: cart.id, cart_revision: 1,
    currency: 'usd', status: 'pending', items: [item], stripe_session_id: 'cs_test_binding',
    checkout_expired: false, retention_required_until: '2027-06-03T12:00:00Z' };
  const calls = [];
  const db = { rpc: async (name, args) => { calls.push({ name, args }); return { data: { ...raw }, error: null }; } };
  const body = { mutationId: randomUUID(), revision: 1 };
  const open = await snapshotCheckout(db, session, body);
  assert.equal(open.checkoutState, 'open');
  assert.equal(open.stripeSessionId, raw.stripe_session_id);
  assert.equal(open.retentionRequiredUntil, raw.retention_required_until);
  for (const args of [[null, raw.id, raw.stripe_session_id], [session, 'invalid', raw.stripe_session_id],
    [session, raw.id, ''], [session, raw.id, 'not-a-session'], [session, raw.id, {}]]) {
    await assert.rejects(expireCartCheckout(db, ...args), error => [400, 401].includes(error.statusCode));
  }
  assert.equal(calls.length, 1);
  raw.checkout_expired = true;
  const expired = await expireCartCheckout(db, session, raw.id, raw.stripe_session_id);
  assert.deepEqual(calls.at(-1), { name: 'expire_cart_checkout', args: {
    owner_id: session.id, order_uuid: raw.id, checkout_id: raw.stripe_session_id,
  } });
  assert.equal(expired.checkoutState, 'expired');
  assert.equal(expired.checkoutIdentifier, open.checkoutIdentifier);
  raw.status = 'paid'; raw.settled_amount_cents = 9650;
  const paid = await snapshotCheckout(db, session, body);
  assert.equal(paid.checkoutState, 'completed');
  assert.equal(paid.status, 'paid');
  assert.equal(paid.settledAmountCents, 9650);
});