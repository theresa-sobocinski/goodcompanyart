import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Import production modules only in a child with an explicit credential-free
// environment. Neither dotenv nor developer Supabase/Stripe keys are read.
if (process.env.COMMERCE_ADMIN_FIXTURE !== 'true') {
  test('commerce admin hermetic protected routes and UI', () => {
    const child = spawnSync(process.execPath, ['--test', new URL(import.meta.url).pathname], {
      env: { PATH: process.env.PATH, DOTENV_CONFIG_PATH: '/dev/null', APP_ENV: 'test',
        COMMERCE_ADMIN_FIXTURE: 'true' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    process.stdout.write(child.stdout);
  });
} else {
  globalThis.fetch = () => { throw new Error('Network forbidden in hermetic admin tests'); };
  const { handleCommerceAdmin } = await import('../commerce-admin.mjs');
  const orderId = '11111111-1111-4111-8111-111111111111';
  const requestId = '22222222-2222-4222-8222-222222222222';
  const adminId = '33333333-3333-4333-8333-333333333333';
  const strangerId = '44444444-4444-4444-8444-444444444444';
  const origin = 'https://admin.example.test';
  const address = { name: 'Fixture Customer', street1: '123 Test Street', street2: null,
    city: 'Test City', state: 'CA', zipcode: '90210', country: 'US' };
  const destination = { name: address.name, line1: address.street1, line2: null,
    city: address.city, state: address.state, postalCode: address.zipcode, country: address.country };
  const refundInput = { action: 'refund', requestId, amountCents: 500, reason: 'Fixture reason' };
  const validRefund = { id: 're_fixture', amount: 500, currency: 'usd', payment_intent: 'pi_fixture',
    livemode: false, metadata: { requestId } };

  function fixture() {
    const calls = [], queries = [], auth = [], stripeCalls = [], reservations = new Map(), audit = [];
    const state = { createdAt: new Date().toISOString(), result: structuredClone(validRefund),
      payment: { payment_intent_id: 'pi_fixture', livemode: false }, settled: 1000,
      refunded: 0, hold: false, createError: false, bindError: false, listError: false, matches: [],
      checkout: { order_id: orderId, shipping_review: true, product_snapshot: [{ lineNumber: 1,
        orderItemId: 'line-fixture', mapping: { supplier_product_id: 'supplier-fixture',
          print_canvas_width_inches: 12, print_canvas_height_inches: 16, frame_outer_width_inches: 14,
          frame_outer_height_inches: 18, frame_lip_inches: 0.25, mat_opening_width_inches: 10,
          mat_opening_height_inches: 14, verified_at: '2026-12-01', verification_status: 'verified',
          verified_by: adminId, verification_evidence_sha256: 'a'.repeat(64),
          last_verified_at: '2026-12-01', verified_until: '2027-12-01', private_path: 'private/mapping',
          product_info: { catalogProductId: 'catalog-fixture', includeMats: true, secret: 'hidden' } },
        variant: { id: 'variant-fixture', size: '12 × 16', private_path: 'private/variant' } }] },
      fulfillment: { order_id: orderId, status: 'held', manual_hold: true, shipping_address: address },
      event: { id: requestId, status: 'failed' }, rpcError: null };
    const env = { APP_URL: origin, APP_ENV: 'test', COMMERCE_ADMIN_USER_IDS: adminId,
      STRIPE_SECRET_KEY: 'rk_test_fixture_only', STRIPE_ALLOW_LIVE_PAYMENTS: 'false' };
    const client = {
      auth: { async getUser(token) {
        auth.push(token);
        return token === 'fixture-admin' ? { data: { user: { id: adminId } } }
          : token === 'fixture-stranger' ? { data: { user: { id: strangerId } } }
            : { data: null, error: { message: 'Invalid fixture token' } };
      } },
      from(table) {
        const query = { table, filters: [], fields: '' }; queries.push(query);
        const builder = {
          select(fields) { query.fields = fields; return builder; },
          eq(key, value) { query.filters.push([key, value]); return builder; },
          order() { return builder; }, limit() { return builder; }, in() { return builder; },
          maybeSingle() { query.single = true; return builder; },
          then(resolve, reject) {
            let data;
            if (table === 'payments') data = state.payment;
            else if (table === 'refunds') data = query.single
              ? (reservations.has(requestId) ? { created_at: state.createdAt } : null) : [...reservations.values()];
            else if (table === 'gallery_orders') data = query.single ? { id: orderId, items: [{ id: 'line-fixture',
              supplierProductId: 'supplier-fixture', masterStoragePath: 'private/master' }], procurement_snapshot: {} }
              : {id:orderId,status:'paid',total_cents:1000};
            else if (table === 'checkout_sessions') data = state.checkout;
            else if (table === 'print_fulfillments') data = state.fulfillment;
            else if (table === 'print_fulfillment_audit') data = audit;
            else if (table === 'supplier_order_progress') data = query.single ? null : [];
            else if (['supplier_status_history','print_preparation_jobs','shipments','customer_communication_jobs'].includes(table)) data = [];
            else if (table === 'order_email_outbox') data = query.single ? null : [];
            else if (table === 'webhook_events') data = query.single ? state.event : [state.event];
            else throw new Error('Unexpected table: ' + table);
            if (!query.single && !Array.isArray(data)) data = [data];
            return Promise.resolve({ data: structuredClone(data), error: null }).then(resolve, reject);
          },
        };
        return builder;
      },
      async rpc(name, args) {
        calls.push({ name, args: structuredClone(args) });
        const fail = message => ({ error: { code: 'P0001', message: message + ' PRIVATE_SQL_VALUE' } });
        if (name === 'gallery_rate_limit') return { data: true };
        if (state.rpcError) return fail(state.rpcError);
        if (name === 'commerce_prepare_refund') {
          let reserved = reservations.get(args.request_uuid);
          if (reserved) {
            if (reserved.actor !== args.actor || reserved.amountCents !== args.amount_cents || reserved.reason !== args.reason) return fail('idempotency_conflict');
          } else {
            const used = [...reservations.values()].reduce((sum, r) => sum + r.amountCents, 0);
            if (used + args.amount_cents > state.settled) return fail('refund_exceeds_payment');
            reserved = { requestId: args.request_uuid, request_uuid: args.request_uuid, actor: args.actor,
              reason: args.reason, amountCents: args.amount_cents, currency: 'usd', paymentIntentId: 'pi_fixture',
              refundId: null, status: 'requested', idempotencyKey: 'commerce-refund-' + args.request_uuid };
            reservations.set(args.request_uuid, reserved); state.hold = true;
            audit.push({ action: 'commerce_refund_requested' });
          }
          return { data: structuredClone(reserved) };
        }
        if (name === 'commerce_bind_refund') {
          if (state.bindError) return fail('refund_binding_conflict');
          const row = reservations.get(args.request_uuid);
          if (row.refundId && row.refundId !== args.external_id) return fail('refund_binding_immutable');
          if (!row.refundId) { row.refundId = args.external_id; audit.push({ action: 'commerce_refund_bound' }); }
          return { data: { status: row.status } };
        }
        if (name === 'commerce_resolve_shipping') {
          if (JSON.stringify(args.destination) !== JSON.stringify(destination)) return fail('shipping_address_mismatch');
          state.checkout.shipping_review = false; state.hold = true;
          audit.push({ action: 'commerce_shipping_resolved', actor: args.actor, reason: args.reason });
          return { data: { shippingReview: false, fulfillmentStatus: 'held' } };
        }
        if (name === 'commerce_admin_action') {
          state.hold = args.action === 'hold'; audit.push({ action: args.action });
          return { data: { ok: true } };
        }
        if (name === 'commerce_process_webhook') return { data: { ok: true } };
        throw new Error('Unexpected RPC: ' + name);
      },
    };
    const stripe = { refunds: {
      async create(params, options) {
        stripeCalls.push({ method: 'create', params, options });
        if (state.createError) throw new Error('PRIVATE_PROVIDER_VALUE');
        return structuredClone(state.result);
      },
      async retrieve(id) { stripeCalls.push({ method: 'retrieve', id }); return structuredClone(state.result); },
      list(params) {
        stripeCalls.push({ method: 'list', params });
        return { async autoPagingToArray(options) {
          stripeCalls.push({ method: 'autoPagingToArray', options });
          if (state.listError) throw new Error('PRIVATE_PROVIDER_VALUE');
          return structuredClone(state.matches);
        } };
      },
    } };
    async function invoke(body = refundInput, options = {}) {
      const request = { method: options.method || 'POST', headers: {
        authorization: 'Bearer fixture-admin', origin, ...options.headers } };
      const response = { headers: {}, setHeader(key, value) { this.headers[key] = value; } };
      try {
        const handled = await handleCommerceAdmin(request, response,
          new URL(options.path || '/api/admin/orders/' + orderId, origin), {
            client, env, stripe, readBody: async () => options.raw ?? JSON.stringify(body),
            limit: (...args) => { assert.deepEqual(args, [`commerce-admin:${adminId}`, 30, 60]);
              return client.rpc('gallery_rate_limit', {}); },
            sign: async () => null,
            sendJson: (res, code, data) => Object.assign(res, { code, data }),
          });
        return { ...response, handled };
      } catch (error) { return { code: error.statusCode || 500, data: { error: error.message } }; }
    }
    return { invoke, state, env, calls, queries, auth, stripeCalls, reservations, audit };
  }
  const mutations = f => f.calls.filter(call => call.name !== 'gallery_rate_limit');
  const binding = f => f.calls.filter(call => call.name === 'commerce_bind_refund');

  for (const authorization of [undefined, 'Basic fixture-admin', 'Bearer invalid', 'Bearer fixture-stranger']) {
    test('unauthorized admin cannot inspect or mutate: ' + String(authorization), async () => {
      for (const method of ['GET', 'POST']) {
        const f = fixture();
        assert.equal((await f.invoke(refundInput, { method, headers: { authorization } })).code, 403);
        assert.equal(f.calls.length, 0); assert.equal(f.queries.length, 0); assert.equal(f.stripeCalls.length, 0);
      }
    });
  }
  for (const value of [undefined, 'https://evil.test', origin + '/', 'null']) {
    test('absent/noncanonical/mismatched origin has no mutation: ' + String(value), async () => {
      const f = fixture();
      assert.equal((await f.invoke(refundInput, { headers: { origin: value, host: 'admin.example.test' } })).code, 403);
      assert.deepEqual(f.auth, ['fixture-admin']); assert.equal(f.calls.length, 0); assert.equal(f.stripeCalls.length, 0);
    });
  }
  test('invalid actions, refund input and malformed JSON never reserve', async () => {
    for (const input of [null, [], { action: 'other', reason: 'reason' }, { ...refundInput, reason: ' ' },
      { ...refundInput, reason: 'x'.repeat(1001) }, { ...refundInput, requestId: 'bad' },
      { ...refundInput, amountCents: 0 }, { ...refundInput, amountCents: 1.1 }, { ...refundInput, amountCents: '500' }]) {
      const f = fixture(); assert.equal((await f.invoke(input)).code, 400);
      assert.equal(mutations(f).length, 0); assert.equal(f.stripeCalls.length, 0);
    }
    assert.equal((await fixture().invoke(null, { raw: '{bad' })).code, 400);
  });
  test('SQL caps refunds and errors never disclose private SQL details', async () => {
    const f = fixture(); const response = await f.invoke({ ...refundInput, amountCents: 1001 });
    assert.equal(response.code, 409); assert.doesNotMatch(response.data.error, /PRIVATE/);
    assert.equal(f.reservations.size, 0); assert.equal(f.stripeCalls.length, 0);
  });
  test('successful response binds identity only; trusted actor, audit, hold and reservation survive', async () => {
    const f = fixture(); const response = await f.invoke({ ...refundInput, actor: strangerId });
    assert.equal(response.code, 200); assert.equal(response.headers['Cache-Control'], 'private, no-store');
    assert.equal(response.data.status, 'requested'); assert.equal(f.state.refunded, 0);
    assert.equal(f.reservations.get(requestId).actor, adminId); assert.equal(f.state.hold, true);
    assert.deepEqual(binding(f)[0].args, { order_uuid: orderId, request_uuid: requestId, external_id: 're_fixture' });
    assert.deepEqual(f.audit.map(row => row.action), ['commerce_refund_requested', 'commerce_refund_bound']);
    assert.deepEqual(f.stripeCalls[0], { method: 'create', params: { payment_intent: 'pi_fixture', amount: 500,
      metadata: { requestId } }, options: { idempotencyKey: 'commerce-refund-' + requestId } });
    const timestamp = f.queries.find(query => query.table === 'refunds');
    assert.equal(timestamp.fields, 'created_at'); assert.deepEqual(timestamp.filters, [['request_uuid', requestId], ['order_id', orderId]]);
  });
  test('bound retry retrieves, never creates, preserving immutable reservation/audit', async () => {
    const f = fixture(); await f.invoke(); const before = structuredClone(f.reservations.get(requestId));
    assert.equal((await f.invoke()).code, 200);
    assert.deepEqual(f.stripeCalls.map(call => call.method), ['create', 'retrieve']);
    assert.deepEqual(f.reservations.get(requestId), before); assert.equal(f.audit.length, 2);
    assert.equal((await f.invoke({ ...refundInput, reason: 'Changed' })).code, 409);
    assert.equal((await f.invoke({ ...refundInput, amountCents: 501 })).code, 409);
    assert.equal(f.stripeCalls.length, 2);
  });
  test('ambiguous provider failure retains reservation; young retry uses identical key/details', async () => {
    const f = fixture(); f.state.createError = true;
    const failed = await f.invoke(); assert.equal(failed.code, 503); assert.match(failed.data.error, /Reservation retained/);
    assert.doesNotMatch(failed.data.error, /PRIVATE/); assert.equal(f.state.hold, true); assert.equal(f.reservations.size, 1);
    f.state.createError = false; assert.equal((await f.invoke()).code, 200);
    assert.deepEqual(f.stripeCalls[0], f.stripeCalls[1]); assert.equal(f.audit.length, 2);
  });
  for (const mismatch of [{ id: 'pi_wrong' }, { id: 're_' }, { id: 're_bad/path' }, { amount: 499 },
    { amount: '500' }, { currency: 'eur' }, { payment_intent: 'pi_wrong' }, { livemode: true }, { livemode: undefined }]) {
    test('Stripe mismatch refuses binding: ' + JSON.stringify(mismatch), async () => {
      const f = fixture(); Object.assign(f.state.result, mismatch);
      assert.equal((await f.invoke()).code, 409); assert.equal(binding(f).length, 0);
      assert.equal(f.reservations.size, 1); assert.equal(f.state.hold, true); assert.equal(f.state.refunded, 0);
    });
  }
  test('expanded payment intent is validated by its actual ID', async () => {
    const f = fixture(); f.state.result.payment_intent = { id: 'pi_fixture' };
    assert.equal((await f.invoke()).code, 200);
  });
  test('binding failure preserves reservation and exact-key retry', async () => {
    const f = fixture(); f.state.bindError = true; assert.equal((await f.invoke()).code, 409);
    assert.equal(f.reservations.get(requestId).refundId, null); assert.equal(f.state.hold, true);
    f.state.bindError = false; assert.equal((await f.invoke()).code, 200);
    assert.deepEqual(f.stripeCalls[0], f.stripeCalls[1]);
  });
  test('retrieved response must match existing bound ID', async () => {
    const f = fixture(); await f.invoke(); f.state.result.id = 're_other';
    assert.equal((await f.invoke()).code, 409); assert.equal(binding(f).length, 1);
  });
  for (const hours of [23, 24, 72]) {
    test('old attempt at ' + hours + 'h reconciles one metadata match and never creates', async () => {
      const f = fixture(); f.state.createdAt = new Date(Date.now() - hours * 3600000).toISOString();
      f.state.matches = [{ ...validRefund, metadata: { requestId: 'unrelated' } }, validRefund];
      assert.equal((await f.invoke()).code, 200);
      assert.deepEqual(f.stripeCalls, [{ method: 'list', params: { payment_intent: 'pi_fixture', limit: 100 } },
        { method: 'autoPagingToArray', options: { limit: 10000 } }]);
      assert.equal(binding(f).length, 1); assert.equal(f.state.refunded, 0);
      assert.equal((await f.invoke()).code, 200); assert.equal(f.stripeCalls.at(-1).method, 'retrieve');
    });
  }
  for (const matches of [[], [validRefund, { ...validRefund, id: 're_second' }],
    [{ ...validRefund, amount: 600 }], Array.from({ length: 10000 }, (_, i) => ({ id: 're_' + i, metadata: {} }))]) {
    test('old zero/multiple/mismatch/capped reconciliation stays held: ' + matches.length, async () => {
      const f = fixture(); f.state.createdAt = new Date(Date.now() - 24 * 3600000).toISOString();
      f.state.matches = matches; const response = await f.invoke(); assert.equal(response.code, 409);
      assert.match(response.data.error, /reconciliation/i); assert.equal(binding(f).length, 0);
      assert.equal(f.stripeCalls.some(call => call.method === 'create'), false); assert.equal(f.state.hold, true);
    });
  }
  test('old list transport failure never creates and retains reservation', async () => {
    const f = fixture(); f.state.createdAt = new Date(Date.now() - 24 * 3600000).toISOString(); f.state.listError = true;
    assert.equal((await f.invoke()).code, 503); assert.equal(binding(f).length, 0);
    assert.equal(f.stripeCalls.some(call => call.method === 'create'), false); assert.equal(f.reservations.size, 1);
  });
  test('missing/invalid/future original timestamps fail closed', async () => {
    for (const timestamp of [null, 'bad', new Date(Date.now() + 3600000).toISOString()]) {
      const f = fixture(); f.state.createdAt = timestamp; assert.equal((await f.invoke()).code, 409);
      assert.equal(f.stripeCalls.length, 0); assert.equal(f.reservations.size, 1);
    }
  });
  test('live key in test environment forbidden even with live opt-in; payment mode mismatch rejected', async () => {
    const f = fixture(); f.env.STRIPE_SECRET_KEY = 'rk_live_fixture_only'; f.env.STRIPE_ALLOW_LIVE_PAYMENTS = 'true';
    assert.equal((await f.invoke()).code, 503); assert.equal(mutations(f).length, 0); assert.equal(f.stripeCalls.length, 0);
    const g = fixture(); g.state.payment.livemode = true;
    assert.equal((await g.invoke()).code, 409); assert.equal(mutations(g).length, 0);
  });
  test('shipping resolution passes full actual address with trusted actor and retains separate hold', async () => {
    const f = fixture(); const before = structuredClone(f.state.checkout.product_snapshot);
    assert.equal((await f.invoke({ action: 'resolve-shipping', reason: ' Reviewed charges ', destination, actor: strangerId })).code, 200);
    assert.deepEqual(mutations(f), [{ name: 'commerce_resolve_shipping', args: { order_uuid: orderId,
      actor: adminId, reason: 'Reviewed charges', destination } }]);
    assert.equal(f.state.hold, true); assert.deepEqual(f.state.checkout.product_snapshot, before);
    assert.equal(f.audit[0].action, 'commerce_shipping_resolved');
    assert.equal((await f.invoke({ action: 'release', reason: 'Separate approval' })).code, 200);
    assert.equal(f.state.hold, false);
  });
  test('shipping rejects partial addresses and SQL rejects changed actual address without releasing', async () => {
    for (const invalid of [null, [], { country: 'US', state: 'CA', postalCode: '90210' },
      { ...destination, line1: '' }, { ...destination, name: 'bad\nvalue' }]) {
      const f = fixture(); assert.equal((await f.invoke({ action: 'resolve-shipping', reason: 'Reviewed', destination: invalid })).code, 400);
      assert.equal(mutations(f).length, 0);
    }
    const f = fixture(); const response = await f.invoke({ action: 'resolve-shipping', reason: 'Reviewed',
      destination: { ...destination, line1: 'Replacement address' } });
    assert.equal(response.code, 409); assert.doesNotMatch(response.data.error, /PRIVATE/);
    assert.equal(f.state.checkout.shipping_review, true); assert.equal(f.audit.length, 0);
  });
  test('protected inspection includes curated actual address, shipping review, exact supplier geometry and evidence', async () => {
    const f = fixture(); const response = await f.invoke(null, { method: 'GET', headers: { origin: undefined } });
    assert.equal(response.code, 200); assert.equal(response.data.checkout.shipping_review, true);
    assert.deepEqual(response.data.fulfillment.shipping_address, address);
    const mapping = response.data.checkout.product_snapshot[0].mapping;
    assert.equal(mapping.supplier_product_id, 'supplier-fixture'); assert.equal(mapping.frame_outer_width_inches, 14);
    assert.equal(mapping.mat_opening_width_inches, 10); assert.equal(mapping.verified_at, '2026-12-01');
    assert.equal(mapping.verification_status, 'verified'); assert.equal(mapping.verified_by, adminId);
    assert.equal(mapping.verification_evidence_sha256, 'a'.repeat(64)); assert.equal(mapping.verified_until, '2027-12-01');
    assert.doesNotMatch(JSON.stringify(response.data), /private\/|"secret"/);
    assert.ok(f.queries.find(q => q.table === 'checkout_sessions').fields.includes('product_snapshot'));
  });
  test('protected order list exposes display name and status, never full addresses or private paths', async () => {
    const f = fixture();
    const response = await f.invoke(null,{method:'GET',path:'/api/admin/orders'});
    assert.equal(response.code,200);
    assert.equal(response.data.list[0].customerName,address.name);
    assert.deepEqual(response.data.list[0].fulfillment,{status:'held',manual_hold:true});
    assert.doesNotMatch(JSON.stringify(response.data),/123 Test Street|90210|shipping_address|private\//);
    assert.equal(f.stripeCalls.length,0);
  });
  test('failed webhook retry uses stored event; hold action and route guards stay protected', async () => {
    const f = fixture(); assert.equal((await f.invoke({ action: 'retry' }, { path: '/api/admin/orders/webhooks/' + requestId })).code, 200);
    assert.equal(mutations(f)[0].name, 'commerce_process_webhook');
    f.state.event.status = 'processed'; assert.equal((await f.invoke({ action: 'retry' }, { path: '/api/admin/orders/webhooks/' + requestId })).code, 409);
    assert.equal((await f.invoke({ action: 'hold', reason: 'Review' })).code, 200);
    assert.equal((await f.invoke(null, { path: '/api/admin/orders/bad' })).code, 404);
    assert.equal((await f.invoke(null, { method: 'DELETE' })).code, 405);
    assert.equal((await f.invoke(null, { path: '/unrelated' })).handled, false);
  });

  test('shipping UI confirms read-only persisted address, reason and separate release; no credentials rendered', async () => {
    const f = fixture();
    const inspection = (await f.invoke(null, { method: 'GET' })).data;
    class Element {
      constructor(tag) { this.tag = tag; this.children = []; this.value = ''; this.textContent = ''; this.dataset = {}; this.style = {}; }
      append(node) { this.children.push(node); }
      replaceChildren() { this.children = []; }
      focus() {}
      setAttribute() {}
      addEventListener() {}
      scrollIntoView() {}
      querySelector(tag) { return this.children.find(node => node.tag === tag); }
    }
    const ids = new Map(['commerce-admin', ...['status', 'view', 'nav-count'].map(id => 'commerce-' + id)]
      .map(id => [id, new Element('div')]));
    const sent = [], confirmations = []; let confirm = false;
    const window = { addEventListener() {}, setTimeout() {}, scrollTo() {}, confirm(message) { confirmations.push(message); return confirm; } };
    const context = { window, document: { getElementById: id => ids.get(id), createElement: tag => new Element(tag), addEventListener() {} },
      sessionStorage: { getItem: () => null, setItem() {} }, URL, crypto: { randomUUID: () => requestId }, queueMicrotask,
      fetch: async (path, options) => {
        if (options.body) sent.push(JSON.parse(options.body));
        return { ok: true, status: 200, json: async () => path.endsWith(orderId) ? inspection : { list: [] } };
      } };
    vm.runInNewContext(await readFile(new URL('../commerce-admin.js', import.meta.url), 'utf8'), context);
    const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
    const flatten = node => [node, ...node.children.flatMap(flatten)];
    await window.goodcompanyCommerceAdmin.setAccessToken('fixture-admin');
    await flush();
    // Open the order through "More tools → Open an order by its full reference".
    const lookup = flatten(ids.get('commerce-admin')).find(node => node.tag === 'form');
    flatten(lookup).find(node => node.tag === 'input').value = orderId;
    lookup.onsubmit({ preventDefault() {} });
    await flush();
    let nodes = flatten(ids.get('commerce-view'));
    const button = nodes.find(node => node.textContent === 'Confirm actual address and resolve shipping review');
    assert.ok(button); assert.equal(button.disabled, false);
    const article = nodes.find(node => node.children.includes(button));
    const reason = flatten(article).find(node => node.tag === 'textarea');
    reason.value = 'Operator reconciliation';
    await button.onclick(); assert.equal(sent.length, 0); assert.equal(confirmations.length, 1);
    confirm = true; await button.onclick();
    assert.deepEqual(sent[0], { action: 'resolve-shipping', reason: 'Operator reconciliation', destination });
    assert.match(confirmations[1], /release is a separate action/);
    assert.equal(sent.some(body => body.action === 'release'), false);
    nodes = flatten(ids.get('commerce-view'));
    assert.equal(flatten(article).filter(node => node.tag === 'input').length, 0);
    assert.doesNotMatch(nodes.map(node => node.textContent).join('\n'), /fixture-admin|rk_test_|access_token/);
  });
}