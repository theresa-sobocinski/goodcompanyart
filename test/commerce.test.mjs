import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { commerceRpc, validateDestination, processStripeEvent, getOrder } from '../commerce.mjs';

// Unit trust seam: events below represent externally signature-verified bytes.
// Actual raw signature rejection is exercised through the HTTP server tests.
// All providers are in-memory doubles; no fetch, dotenv or inherited keys.
const env = { STRIPE_SECRET_KEY: 'sk_test_fixture_only', STRIPE_INTEGRATION_KEY: 'fixture-integration' };
const orderId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const customerId = '33333333-3333-4333-8333-333333333333';
const eventUuid = '44444444-4444-4444-8444-444444444444';
const destination = { country: 'US', state: 'CA', postalCode: '90210' };
const event = (type = 'checkout.session.completed', object = {}) => ({ id: 'evt_fixture', type, livemode: false,
  data: { object: { id: 'cs_test_fixture', amount_total: 1, amount_subtotal: 1, currency: 'eur',
    metadata: { orderId: 'forged-order', storefront: 'forged' }, payment_status: 'paid', ...object } } });
const session = () => ({ id: 'cs_test_fixture', livemode: false, metadata: { storefront: 'goodcompanyart', orderId },
  payment_status: 'paid', amount_subtotal: 8900, amount_total: 10290, currency: 'usd',
  total_details: { amount_shipping: 750, amount_tax: 640, amount_discount: 0 },
  collected_information: { shipping_details: { name: 'Fixture Guest', address: { country: 'US', state: 'CA',
    postal_code: '90210', line1: '123 Example Street', line2: null, city: 'Example' } } },
  customer_details: { email: 'fixture@example.test' },
  payment_intent: { id: 'pi_fixture', latest_charge: { id: 'ch_fixture', outcome: { risk_level: 'normal', type: 'authorized' }, review: null } } });

function paymentFixture(value = session()) {
  const calls = [], retrieved = [];
  const client = { async rpc(name, args) {
    calls.push({ name, args });
    assert.ok(['commerce_receive_webhook', 'commerce_process_webhook'].includes(name));
    return { data: name === 'commerce_receive_webhook' ? eventUuid : { ok: true }, error: null };
  } };
  const stripe = { checkout: { sessions: { async retrieve(id, options) {
    retrieved.push({ id, options }); return structuredClone(value);
  } } } };
  return { client, stripe, calls, retrieved };
}
const run = (f, e = event(), options = env) => processStripeEvent(f.client, f.stripe, e, Buffer.from(JSON.stringify(e)), options);
const envelope = f => f.calls.find(call => call.name === 'commerce_receive_webhook').args.envelope;
const safeError = (status, code) => error => {
  assert.equal(error.statusCode, status);
  if (code) assert.equal(error.code, code);
  assert.doesNotMatch(error.message, /private-secret|internal\/|supplier_cost/);
  return true;
};

test('destination trims state/ZIP, accepts contiguous US and ZIP+4, and drops untrusted fields', () => {
  assert.deepEqual(validateDestination({ country: 'US', state: ' ca ', postalCode: ' 90210 ', cost: 1 }), destination);
  assert.deepEqual(validateDestination({ country: 'US', state: 'DC', postalCode: '20001-1234' }),
    { country: 'US', state: 'DC', postalCode: '20001-1234' });
});
for (const [name, patch] of [['foreign country', { country: 'CA' }], ['lowercase country', { country: 'us' }],
  ['Alaska', { state: 'AK' }], ['Hawaii', { state: 'HI' }], ['territory', { state: 'PR' }], ['military state', { state: 'AE' }],
  ['unknown state', { state: 'XX' }], ['short ZIP', { postalCode: '9021' }], ['trailing text', { postalCode: '90210oops' }],
  ['military ZIP', { postalCode: '09012' }], ['territory ZIP', { postalCode: '34001' }], ['Hawaii ZIP', { postalCode: '96701' }],
  ['Alaska ZIP', { postalCode: '99501' }], ['zero ZIP', { postalCode: '00001' }], ['numeric ZIP', { postalCode: 90210 }]]) {
  test(`destination rejects ${name}`, () => assert.throws(() => validateDestination({ ...destination, ...patch }), safeError(400, 'shipping_ineligible')));
}
test('destination rejects absent and malformed input', () => {
  for (const value of [null, undefined, [], {}, 'US']) assert.throws(() => validateDestination(value), safeError(400, 'shipping_ineligible'));
});

test('verified event normalization retrieves authoritative amount, destination, intent and risk, not forged embedded data', async () => {
  const f = paymentFixture(); const e = event(); const raw = Buffer.from(JSON.stringify(e));
  assert.deepEqual(await processStripeEvent(f.client, f.stripe, e, raw, env), { received: true });
  assert.deepEqual(f.retrieved, [{ id: 'cs_test_fixture', options: { expand: ['payment_intent.latest_charge'] } }]);
  assert.deepEqual(f.calls.map(call => call.name), ['commerce_receive_webhook', 'commerce_process_webhook']);
  assert.deepEqual(envelope(f), { orderId, sessionId: 'cs_test_fixture', paymentStatus: 'paid', totalCents: 10290,
    merchandiseCents: 8900, shippingCents: 750, taxCents: 640, discountCents: 0, currency: 'usd',
    paymentIntentId: 'pi_fixture', riskHold: false, shippingAddress: { name: 'Fixture Guest', ...destination,
      line1: '123 Example Street', line2: null, city: 'Example' }, email: 'fixture@example.test' });
  const receive = f.calls[0].args;
  assert.equal(receive.hash, createHash('sha256').update(raw).digest('hex'));
  assert.equal(receive.external_id, e.id); assert.equal(receive.event_kind, e.type);
  assert.equal(receive.integration, 'fixture-integration'); assert.equal(receive.live, false);
  assert.deepEqual(f.calls[1].args, { event_uuid: eventUuid });
  assert.doesNotMatch(JSON.stringify(receive), /forged|latest_charge|outcome|metadata|amount_total/);
});

for (const [name, modify, hold] of [
  ['high retrieved risk despite safe embedded event', s => { s.payment_intent.latest_charge.outcome.risk_level = 'highest'; }, true],
  ['missing charge', s => { s.payment_intent = 'pi_fixture'; }, true],
  ['unexpanded charge', s => { s.payment_intent.latest_charge = 'ch_fixture'; }, true],
  ['missing outcome', s => { delete s.payment_intent.latest_charge.outcome; }, true],
  ['manual review', s => { s.payment_intent.latest_charge.outcome.type = 'manual_review'; }, true],
  ['open review', s => { s.payment_intent.latest_charge.review = 'prv_fixture'; }, true],
  ['threshold equality', s => { s.amount_total = 50000; }, true],
  ['not assessed', s => { s.payment_intent.latest_charge.outcome.risk_level = 'not_assessed'; }, false],
  ['unpaid missing charge', s => { s.payment_status = 'unpaid'; s.payment_intent = null; }, false],
]) test(`payment risk: ${name}`, async () => {
  const s = session(); modify(s); const f = paymentFixture(s);
  await run(f, event('checkout.session.completed', { payment_intent: { latest_charge: { outcome: { risk_level: 'normal' } } } }));
  assert.equal(envelope(f).riskHold, hold);
});
test('invalid review threshold fails closed', async () => {
  const f = paymentFixture(); await run(f, event(), { ...env, COMMERCE_REVIEW_THRESHOLD_CENTS: 'NaN' });
  assert.equal(envelope(f).riskHold, true);
});
test('legacy shipping and order metadata normalize from retrieved session', async () => {
  const s = session(); s.shipping_details = s.collected_information.shipping_details; delete s.collected_information;
  s.metadata = { storefront: 'goodcompanyart', gallery_order_id: orderId }; s.customer_email = s.customer_details.email;
  delete s.customer_details; delete s.total_details; s.shipping_cost = { amount_total: 750 };
  const f = paymentFixture(s); await run(f);
  assert.equal(envelope(f).orderId, orderId); assert.equal(envelope(f).shippingCents, 750);
  assert.equal(envelope(f).taxCents, 0); assert.equal(envelope(f).shippingAddress.postalCode, '90210');
});
for (const type of ['checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired']) {
  test(`${type} retrieves current Stripe state and forwards the original lifecycle type`, async () => {
    const s = session();
    if (type !== 'checkout.session.async_payment_succeeded') { s.payment_status = 'unpaid'; s.payment_intent = 'pi_fixture'; }
    const f = paymentFixture(s); await run(f, event(type));
    assert.equal(f.retrieved.length, 1); assert.equal(f.calls[0].args.event_kind, type);
    assert.equal(envelope(f).paymentStatus, s.payment_status);
    assert.equal(envelope(f).riskHold, false);
  });
}
test('live signed events are rejected with test keys before provider or database access', async () => {
  const f = paymentFixture(); await assert.rejects(run(f, { ...event(), livemode: true }), safeError(400, 'environment_mismatch'));
  assert.deepEqual(f.calls, []); assert.deepEqual(f.retrieved, []);
});
test('retrieved livemode mismatch is rejected before database ingress', async () => {
  const s = session(); s.livemode = true; const f = paymentFixture(s);
  await assert.rejects(run(f), safeError(400)); assert.deepEqual(f.calls, []);
});
test('foreign storefront is ignored based on retrieved metadata, not embedded metadata', async () => {
  const s = session(); s.metadata.storefront = 'another-store'; const f = paymentFixture(s);
  assert.deepEqual(await run(f), { ignored: true }); assert.deepEqual(f.calls, []);
});
test('duplicate delivery is forwarded to durable receive/process each time, never locally short-circuited', async () => {
  const f = paymentFixture(); await run(f); await run(f);
  assert.equal(f.retrieved.length, 2);
  assert.deepEqual(f.calls.slice(2), f.calls.slice(0, 2));
});
test('unknown verified event forwards an empty normalized envelope to durable processing', async () => {
  const f = paymentFixture(); await run(f, event('unhandled.fixture'));
  assert.deepEqual(envelope(f), {}); assert.deepEqual(f.retrieved, []);
});
for (const stage of ['commerce_receive_webhook', 'commerce_process_webhook']) {
  for (const failure of ['error', 'throw', ...(stage === 'commerce_process_webhook' ? ['verdict'] : [])]) {
    test(`${stage} ${failure} returns safe 503 and never acknowledges failed processing`, async () => {
      const f = paymentFixture(); const rpc = f.client.rpc;
      f.client.rpc = async (name, args) => {
        if (name !== stage) return rpc(name, args);
        f.calls.push({ name, args });
        if (failure === 'throw') throw new Error('private-secret internal/path');
        return failure === 'verdict' ? { data: { ok: false, error: 'private-secret' } } : { error: { message: 'private-secret' } };
      };
      await assert.rejects(run(f), safeError(503, failure === 'verdict' ? 'webhook_processing_failed' : 'commerce_unavailable'));
      assert.equal(f.calls.at(-1).name, stage);
    });
  }
}
test('Stripe retrieval failure never manufactures a paid verdict or database envelope', async () => {
  const f = paymentFixture(); f.stripe.checkout.sessions.retrieve = async () => { throw new Error('fixture provider unavailable'); };
  await assert.rejects(run(f), /fixture provider unavailable/); assert.deepEqual(f.calls, []);
});
test('commerce RPC destination and approval errors use safe public messages', async () => {
  for (const [message, status] of [['shipping_destination_ineligible private-secret', 400], ['payment_destination_mismatch private-secret', 400],
    ['commerce_cost_unapproved private-secret', 409], ['private-secret', 503]]) {
    await assert.rejects(commerceRpc({ rpc: async () => ({ error: { message } }) }, 'fixture', {}), safeError(status));
  }
});

const refund = (id = 're_fixture') => ({ id, livemode: false, payment_intent: { id: 'pi_fixture' }, amount: 1250,
  currency: 'usd', status: 'succeeded', created: 1800000000, metadata: { requestId: eventUuid, private: 'private-secret' } });
for (const kind of ['refund.created', 'refund.updated', 'refund.failed', 'charge.refund.updated']) {
  test(`${kind} retrieves authoritative refund, not embedded amount/status`, async () => {
    const f = paymentFixture(); const ids = [];
    f.stripe.refunds = { retrieve: async id => { ids.push(id); return refund(); } };
    await run(f, event(kind, { id: 're_fixture', amount: 999999, status: 'failed' }));
    assert.deepEqual(ids, ['re_fixture']);
    assert.deepEqual(envelope(f), { refundId: 're_fixture', paymentIntentId: 'pi_fixture', amountCents: 1250,
      currency: 'usd', status: 'succeeded', createdAt: '2027-01-15T08:00:00.000Z', requestId: eventUuid });
  });
}
test('charge.refunded paginates authoritative refunds and uses per-refund external IDs', async () => {
  const f = paymentFixture(); const calls = [];
  const second = refund('re_second'); second.metadata.requestId = 'forged-request';
  f.stripe.refunds = { list(args) { calls.push(args); return { async autoPagingToArray(options) { calls.push(options); return [refund(), second]; } }; } };
  await run(f, event('charge.refunded', { id: 'ch_fixture', refunds: { data: [refund('forged')] } }));
  assert.deepEqual(calls, [{ charge: 'ch_fixture', limit: 100 }, { limit: 10000 }]);
  assert.deepEqual(f.calls.filter(call => call.name === 'commerce_receive_webhook').map(call => call.args.external_id),
    ['evt_fixture/re_fixture', 'evt_fixture/re_second']);
  assert.equal('requestId' in f.calls[2].args.envelope, false);
});
for (const kind of ['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed']) {
  test(`${kind} retrieves dispute and falls back to authoritative charge intent`, async () => {
    const f = paymentFixture(); const ids = [];
    f.stripe.disputes = { retrieve: async id => { ids.push(id); return { id, livemode: false, charge: { id: 'ch_fixture' },
      amount: 10290, currency: 'usd', status: 'won' }; } };
    f.stripe.charges = { retrieve: async id => { ids.push(id); return { payment_intent: { id: 'pi_fixture' } }; } };
    await run(f, event(kind, { id: 'dp_fixture', payment_intent: 'pi_forged', amount: 1, status: 'lost' }));
    assert.deepEqual(ids, ['dp_fixture', 'ch_fixture']);
    assert.deepEqual(envelope(f), { disputeId: 'dp_fixture', paymentIntentId: 'pi_fixture', amountCents: 10290, currency: 'usd', status: 'won' });
  });
}
test('dispute with retrieved payment intent needs no charge lookup', async () => {
  const f = paymentFixture(); f.stripe.disputes = { retrieve: async () => ({ id: 'dp_fixture', livemode: false,
    payment_intent: 'pi_fixture', amount: 100, currency: 'usd', status: 'needs_response' }) };
  await run(f, event('charge.dispute.created', { id: 'dp_fixture' })); assert.equal(envelope(f).paymentIntentId, 'pi_fixture');
});
for (const kind of ['refund.updated', 'charge.dispute.created']) test(`${kind} retrieved live objects fail closed with test events`, async () => {
  const f = paymentFixture(); f.stripe.refunds = { retrieve: async () => ({ ...refund(), livemode: true }) };
  f.stripe.disputes = { retrieve: async () => ({ id: 'dp_fixture', livemode: true }) };
  await assert.rejects(run(f, event(kind)), safeError(400)); assert.deepEqual(f.calls, []);
});

function orderFixture() {
  const calls = [], signs = [];
  const order = { id: orderId, session_id: ownerId, customer_id: customerId, status: 'paid', created_at: '2026-12-06T00:00:00Z',
    subtotal_cents: 8900, discount_cents: 500, total_cents: 8400, shipping_cents: 750, procurement_snapshot: { supplier_cost: 999 },
    items: [{ id: 'line-fixture', artworkVersionId: eventUuid, productId: 'oil-0', petName: 'Miso', size: '12 × 16', frame: 'oak',
      quantity: 1, unitPriceCents: 8900, discountCents: 500, linePayableCents: 8400, previewStoragePath: 'internal/preview.webp',
      masterStoragePath: 'internal/master.png', productionCostCents: 1000, supplierProductId: 'private-secret', prompt: 'private-secret' }] };
  const results = { gallery_orders: { data: order }, checkout_sessions: { data: { payment_status: 'paid', fulfillment_status: 'preparing',
    request_params: null, created_at: new Date().toISOString() } },
    payments: { data: { status: 'partially_refunded', shipping_cents: 750, tax_cents: 640, settled_cents: 9790, supplier_cost: 10 } },
    print_fulfillments: { data: { status: 'held', manual_hold: true, shipping_address: destination, supplier_status: 'Printing' } },
    designs: { data: [{ id: 'oil-0', name: 'Approved oil', prompt: 'private-secret' }] } };
  const client = { from(table) {
    assert.ok(Object.hasOwn(results, table));
    const query = { select(fields) { calls.push({ table, fields }); return query; },
      eq(key, value) { calls.push({ table, key, value }); return query; },
      async maybeSingle() { return results[table]; }, then(resolve, reject) { return Promise.resolve(results[table]).then(resolve, reject); } };
    return query;
  }, storage: { from(bucket) { assert.equal(bucket, 'artworks'); return { async createSignedUrl(path, ttl) {
    signs.push({ path, ttl }); return { data: { signedUrl: 'http://127.0.0.1/fixture-preview' } };
  } }; } } };
  return { client, calls, signs, order, results };
}
test('getOrder authorizes guest or linked customer before any downstream read/signing and curates output', async () => {
  for (const owner of [{ id: ownerId }, { id: eventUuid, customer_id: customerId }]) {
    const f = orderFixture(); const result = await getOrder(f.client, owner, orderId);
    assert.equal(result.id, orderId); assert.equal(result.orderNumber, 'GC-11111111');
    assert.equal(result.items[0].designName, 'Approved oil'); assert.equal(result.items[0].previewUrl, 'http://127.0.0.1/fixture-preview');
    assert.equal(result.paymentStatus, 'partially_refunded'); assert.equal(result.fulfillmentStatus, 'awaiting_review');
    assert.equal(result.totalCents, 9790); assert.equal(result.taxCents, 640);
    assert.deepEqual(result.shippingAddress, { name: null, line1: null, line2: null, city: null, ...destination });
    assert.deepEqual(f.signs, [{ path: 'internal/preview.webp', ttl: 300 }]);
    assert.doesNotMatch(JSON.stringify(result), /internal\/|private-secret|supplier_cost|productionCost|StoragePath|procurement|prompt|session_id|customer_id/);
    assert.ok(f.calls.filter(call => call.fields).every(call => !/\*|cost|prompt|procurement|request_params/.test(call.fields)));
  }
});
test('getOrder normalizes actual supplier stored address keys into the exact customer shape', async () => {
  const f = orderFixture();
  f.results.print_fulfillments.data.shipping_address = {
    name: 'Fixture Guest', street1: '123 Example Street', street2: 'Unit 4', city: 'Example',
    state: 'CA', zipcode: '90210', country: 'US', supplier_cost: 999, supplier_note: 'private-secret',
  };
  const result = await getOrder(f.client, { id: ownerId }, orderId);
  assert.deepEqual(result.shippingAddress, { name: 'Fixture Guest', line1: '123 Example Street', line2: 'Unit 4',
    city: 'Example', state: 'CA', postalCode: '90210', country: 'US' });
  assert.doesNotMatch(JSON.stringify(result), /street1|street2|zipcode|supplier_cost|supplier_note|private-secret/);
});
test('getOrder missing/foreign session returns 404 before downstream queries and signing', async () => {
  for (const owner of [null, { id: eventUuid }, { id: eventUuid, customer_id: eventUuid }]) {
    const f = orderFixture(); await assert.rejects(getOrder(f.client, owner, orderId), safeError(404));
    assert.equal(f.calls.filter(call => call.fields).length, 1); assert.deepEqual(f.signs, []);
  }
});
test('getOrder invalid ID or absent order never signs', async () => {
  const f = orderFixture(); await assert.rejects(getOrder(f.client, { id: ownerId }, 'not-a-uuid'), safeError(404));
  assert.deepEqual(f.calls, []); f.results.gallery_orders.data = null;
  await assert.rejects(getOrder(f.client, { id: ownerId }, orderId), safeError(404)); assert.deepEqual(f.signs, []);
});
for (const table of ['gallery_orders', 'checkout_sessions', 'payments', 'print_fulfillments', 'designs']) {
  test(`getOrder ${table} database error is safe 503 with no signed preview leak`, async () => {
    const f = orderFixture(); f.results[table].error = { message: 'private-secret internal/path supplier_cost' };
    await assert.rejects(getOrder(f.client, { id: ownerId }, orderId), safeError(503)); assert.deepEqual(f.signs, []);
  });
}
test('getOrder pending totals retain unknown tax and missing payment state without leaking internal rows', async () => {
  const f = orderFixture(); for (const table of ['payments', 'checkout_sessions', 'print_fulfillments']) f.results[table].data = null;
  const result = await getOrder(f.client, { id: ownerId }, orderId);
  assert.equal(result.paymentStatus, 'pending'); assert.equal(result.fulfillmentStatus, 'not_started');
  assert.equal(result.taxCents, null); assert.equal(result.totalCents, 9150); assert.equal(result.shippingAddress, null);
});
test('getOrder storage error or thrown signing returns null preview, never a raw path', async () => {
  for (const throws of [false, true]) {
    const f = orderFixture(); f.client.storage.from = () => ({ async createSignedUrl() {
      if (throws) throw new Error('private-secret'); return { error: { message: 'private-secret' } };
    } });
    const result = await getOrder(f.client, { id: ownerId }, orderId);
    assert.equal(result.items[0].previewUrl, null); assert.doesNotMatch(JSON.stringify(result), /internal\/|private-secret/);
  }
});