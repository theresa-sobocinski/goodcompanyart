import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import Stripe from 'stripe';
import { confirmationToken } from '../order-confirmation.mjs';

const hash = token => createHash('sha256').update(token).digest('hex');
const ownerId = '11111111-1111-4111-8111-111111111111';
const strangerId = '22222222-2222-4222-8222-222222222222';
const customerId = '33333333-3333-4333-8333-333333333333';
const artworkId = '44444444-4444-4444-8444-444444444444';
const versionId = '55555555-5555-4555-8555-555555555555';
const itemId = '66666666-6666-4666-8666-666666666666';
const ownerToken = 'a'.repeat(64);
const strangerToken = 'b'.repeat(64);
const checkoutUrl = 'https://checkout.stripe.test/fixture';
const shippingAddress = { country: 'US', state: 'CA', postalCode: '90210' };

// Loaded BEFORE server imports. Keep the real Stripe SDK and redirect only its
// HTTPS transport to a loopback fake. No loader file or production hook needed.
// Fail closed on other network destinations, including Supabase fetch calls.
const preload = `
  import http from 'node:http';
  import https from 'node:https';
  import { syncBuiltinESMExports } from 'node:module';
  const request = http.request.bind(http);
  const local = host => host === '127.0.0.1';
  http.request = (options, ...args) => {
    const host = typeof options === 'string' || options instanceof URL
      ? new URL(options).hostname : options.hostname || options.host;
    if (!local(host)) throw new Error('Nonlocal HTTP request blocked');
    return request(options, ...args);
  };
  https.request = (options, ...args) => {
    if (options.host !== 'api.stripe.com') throw new Error('Nonfixture HTTPS request blocked');
    return request({ ...options, host: '127.0.0.1', hostname: '127.0.0.1',
      port: Number(process.env.FIXTURE_STRIPE_PORT), protocol: 'http:', agent: false }, ...args);
  };
  http.get = https.get = () => { throw new Error('Unexpected HTTP GET transport'); };
  const fetch = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === 'https://fixture.supabase.co' && process.env.FIXTURE_SUPABASE_PORT) {
      return fetch('http://127.0.0.1:' + process.env.FIXTURE_SUPABASE_PORT + url.pathname + url.search, options);
    }
    if (url.protocol !== 'http:' || !local(url.hostname)) throw new Error('Nonlocal fetch blocked');
    return fetch(input, options);
  };
  syncBuiltinESMExports();
`;

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  const done = new Promise(resolve => server.close(resolve));
  server.closeAllConnections();
  await done;
}

async function startApp(t, supabasePort, stripePort, stripeEnabled = true, overrides = {}) {
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  const origin = `http://127.0.0.1:${port}`;
  // Deliberately do not inherit developer credentials, NODE_OPTIONS, or dotenv
  // settings. /dev/null prevents dotenv/config from even reading the local file.
  const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, 'server.mjs'], {
    cwd: new URL('../', import.meta.url),
    env: {
      PATH: process.env.PATH, DOTENV_CONFIG_PATH: '/dev/null',
      HOST: '127.0.0.1', PORT: String(port), APP_URL: origin,
      SUPABASE_URL: `http://127.0.0.1:${supabasePort}`, SUPABASE_SERVICE_ROLE_KEY: 'fixture-only',
      SESSION_HMAC_SECRET: 'fixture-only-session-hmac-at-least-32-characters',
      STRIPE_SECRET_KEY: stripeEnabled ? 'sk_test_fixture_only' : '',
      STRIPE_WEBHOOK_SECRET: 'whsec_fixture_only', STRIPE_SHIPPING_RATE_ID: 'shr_standard',
      STRIPE_FREE_SHIPPING_RATE_ID: 'shr_free', STRIPE_TAX_ENABLED: 'false',
      STRIPE_ALLOW_LIVE_PAYMENTS: 'false', FIXTURE_STRIPE_PORT: String(stripePort),
      OPENAI_API_KEY: '', GALLERY_WORKER_ENABLED: 'false',
      ...overrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    const force = setTimeout(() => child.kill('SIGKILL'), 2000);
    child.kill('SIGTERM');
    try { await exited; } finally { clearTimeout(force); }
  });
  let output = '';
  child.stderr.on('data', bytes => { output += bytes; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Server startup timed out: ${output}`)), 10000);
    const onExit = code => finish(new Error(`Server exited (${code}): ${output}`));
    const onError = error => finish(error);
    const onData = bytes => {
      output += bytes;
      if (output.includes('server listening')) finish();
    };
    function finish(error) {
      clearTimeout(timer);
      child.off('exit', onExit); child.off('error', onError); child.stdout.off('data', onData);
      if (error) reject(error); else resolve();
    }
    child.once('exit', onExit); child.once('error', onError); child.stdout.on('data', onData);
  });
  return { origin, request: (path, options = {}) => fetch(`${origin}${path}`, { ...options, signal: AbortSignal.timeout(5000) }) };
}

function fixtureCart(session, withItem = false) {
  return {
    id: randomUUID(), guestSessionId: session.id, customerId: session.customer_id,
    revision: 0, currency: 'usd', status: 'active', notices: [],
    items: withItem ? [{ id: itemId, artworkId, artworkVersionId: versionId,
      petName: 'Miso', size: '12 × 16', frame: 'oak', quantity: 1, unitPriceCents: 8900,
      linePayableCents: 8900, masterStoragePath: 'private/v1/master.png', previewStoragePath: 'private/v1/preview.webp' }] : [],
    subtotalCents: withItem ? 8900 : 0, discountCents: 0, totalCents: withItem ? 8900 : 0,
  };
}

async function fixtures(t) {
  const sessions = [
    { id: ownerId, token_hash: hash(ownerToken), customer_id: null, expires_at: '2099-01-01T00:00:00Z' },
    { id: strangerId, token_hash: hash(strangerToken), customer_id: null, expires_at: '2099-01-01T00:00:00Z' },
  ];
  const carts = new Map(sessions.map(s => [s.id, fixtureCart(s, s.id === ownerId)]));
  const orders = [], checkoutSessions = [];
  const controls = { loseCreateResponse: false, shippingActive: true };
  const providerSessions = new Map();
  const rpcCalls = [], authCalls = [], stripeCalls = [], checkoutReads = [], failures = [];
  const json = (response, data, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(data));
  };
  const handler = fn => async (request, response) => {
    try {
      let raw = ''; for await (const bytes of request) raw += bytes;
      await fn(request, response, new URL(request.url, 'http://127.0.0.1'), raw);
    } catch (error) {
      failures.push(error.message);
      json(response, { message: 'fixture_error' }, 500);
    }
  };
  const supabase = createServer(handler(async (request, response, url, raw) => {
    if (url.pathname === '/auth/v1/user') {
      authCalls.push(request.headers.authorization);
      if (request.headers.authorization !== 'Bearer fixture-valid') {
        return json(response, { code: 'bad_jwt', message: 'Invalid fixture token' }, 401);
      }
      return json(response, { id: customerId, email: 'fixture@example.test', email_confirmed_at: '2026-01-01T00:00:00Z' });
    }
    const body = raw ? JSON.parse(raw) : null;
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').at(-1);
      rpcCalls.push({ name, body });
      if (name === 'gallery_rate_limit') return json(response, true);
      if (['commerce_store_checkout_params', 'commerce_bind_checkout'].includes(name)) {
        const order = orders.find(order => order.id === body.order_uuid);
        assert.ok(order);
        assert.equal(body.params.metadata.orderId, order.id);
        assert.equal(body.params.metadata.checkout_attempt_id, order.checkoutAttemptId);
        const attempt = checkoutSessions.find(attempt => attempt.order_id === order.id);
        assert.ok(attempt);
        if (name === 'commerce_store_checkout_params') {
          if (order.requestParams) assert.deepEqual(body.params, order.requestParams);
          order.requestParams = structuredClone(body.params);
          attempt.request_params = structuredClone(body.params);
          return json(response, { requestParams: order.requestParams, checkoutAttemptId: order.checkoutAttemptId });
        }
        assert.deepEqual(body.params, order.requestParams);
        order.stripe_session_id = body.stripe_id;
        attempt.stripe_session_id = body.stripe_id;
        return json(response, { orderId: order.id, stripeSessionId: body.stripe_id });
      }
      const session = sessions.find(s => s.id === body.owner_id);
      if (!session) return json(response, { message: 'session_expired' }, 400);
      const cart = carts.get(session.id);
      if (name === 'get_cart') return json(response, cart);
      if (name === 'claim_cart') {
        assert.equal(body.verified_customer, customerId);
        session.customer_id = customerId; cart.customerId = customerId;
        return json(response, cart);
      }
      if (name === 'mutate_cart') {
        const operation = body.body;
        if (operation.item?.artworkId !== artworkId || session.id !== ownerId) {
          return json(response, { message: 'artwork_not_found' }, 400);
        }
        if (operation.revision !== cart.revision) return json(response, { message: 'revision_conflict' }, 400);
        cart.items[0].quantity += operation.item.quantity;
        cart.items[0].linePayableCents = cart.items[0].quantity * 8900;
        cart.subtotalCents = cart.totalCents = cart.items[0].linePayableCents;
        cart.revision += 1;
        return json(response, cart);
      }
      if (name === 'snapshot_checkout') {
        assert.deepEqual(body.body.shippingAddress, shippingAddress);
        if (body.body.revision !== cart.revision) return json(response, { message: 'revision_conflict' }, 400);
        if (!cart.items.length) return json(response, { message: 'cart_empty' }, 400);
        let order = orders.find(o => o.session_id === session.id && o.cart_revision === cart.revision);
        if (!order) {
          order = { id: randomUUID(), session_id: session.id, cart_id: cart.id, customer_id: cart.customerId,
            cart_revision: cart.revision, currency: 'usd', status: 'pending', items: structuredClone(cart.items),
            subtotal_cents: cart.subtotalCents, discount_cents: cart.discountCents, total_cents: cart.totalCents,
            shipping_cents: 0, amount_cents: cart.totalCents, stripe_session_id: null,
            checkoutAttemptId: body.body.mutationId, created_at: new Date().toISOString() };
          orders.push(order);
          checkoutSessions.push({ id: order.checkoutAttemptId, order_id: order.id, request_params: null,
            created_at: order.created_at, stripe_session_id: null, payment_status: 'pending', fulfillment_status: 'not_started' });
        }
        return json(response, order);
      }
      throw new Error(`Unexpected RPC ${name}`);
    }
    if (url.pathname.startsWith('/storage/v1/object/sign/artworks/')) {
      return json(response, { signedURL: '/object/sign/artworks/private/v1/preview.webp?token=fixture' });
    }
    const table = url.pathname.split('/').at(-1);
    if (table === 'analytics_events' && request.method === 'POST') {
      assert.equal(body.session_id, ownerId);
      assert.equal(body.event_name, 'personalized_artwork_added_to_cart');
      assert.equal(body.artwork_id, artworkId);
      return json(response, null);
    }
    const rows = table === 'guest_sessions' ? sessions : table === 'gallery_orders' ? orders
      : table === 'checkout_sessions' ? checkoutSessions : ['payments', 'print_fulfillments', 'designs', 'supplier_order_progress', 'order_email_outbox', 'customer_communication_jobs'].includes(table) ? [] : null;
    assert.ok(rows, `Unexpected table ${table}`);
    if (table === 'checkout_sessions') checkoutReads.push({ fields: url.searchParams.get('select'), orderId: url.searchParams.get('order_id') });
    const matches = rows.filter(row => [...url.searchParams].every(([key, value]) => {
      if (key === 'select') return true;
      if (value.startsWith('eq.')) return String(row[key]) === value.slice(3);
      if (value.startsWith('gt.')) return new Date(row[key]) > new Date(value.slice(3));
      throw new Error(`Unexpected filter ${key}=${value}`);
    }));
    if (request.method === 'PATCH') {
      assert.equal(matches.length, 1, 'Updates must target one owned row');
      Object.assign(matches[0], body);
      return json(response, null);
    }
    if (request.method === 'POST' && table === 'guest_sessions') {
      const session = { ...body, id: randomUUID(), customer_id: null, expires_at: '2099-01-01T00:00:00Z' };
      sessions.push(session); carts.set(session.id, fixtureCart(session));
      return json(response, session);
    }
    assert.equal(request.method, 'GET');
    const fields = url.searchParams.get('select');
    const projected = fields && fields !== '*' ? matches.map(row => Object.fromEntries(fields.split(',')
      .filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))) : matches;
    return json(response, request.headers.accept?.includes('object+json') ? projected[0] ?? null : projected);
  }));
  const stripe = createServer(handler(async (request, response, url, raw) => {
    assert.equal(request.headers.authorization, 'Bearer sk_test_fixture_only');
    stripeCalls.push({ method: request.method, path: url.pathname, params: new URLSearchParams(raw), headers: request.headers });
    if (request.method === 'GET' && url.pathname.startsWith('/v1/shipping_rates/')) {
      return json(response, { id: url.pathname.split('/').at(-1), livemode: false, active: controls.shippingActive,
        type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: 0 } });
    }
    if (request.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      const key = request.headers['idempotency-key'];
      assert.equal(typeof key, 'string');
      if (providerSessions.has(key)) assert.equal(raw, providerSessions.get(key).raw);
      else providerSessions.set(key, { raw, session: { id: 'cs_test_fixture', object: 'checkout.session', status: 'open', url: checkoutUrl,
        metadata: { storefront: 'goodcompanyart', orderId: orders[0]?.id }, payment_status: 'unpaid', amount_total: orders[0]?.amount_cents, currency: 'usd' } });
      // Stripe accepted the create, but every SDK transport retry loses the
      // response too. Keep its idempotency record while the app stays unbound.
      if (controls.loseCreateResponse) return response.destroy();
      return json(response, providerSessions.get(key).session);
    }
    if (request.method === 'GET' && url.pathname === '/v1/checkout/sessions/cs_test_fixture') {
      assert.equal(providerSessions.size, 1);
      return json(response, [...providerSessions.values()][0].session);
    }
    throw new Error(`Unexpected Stripe request ${request.method} ${url.pathname}`);
  }));
  t.after(async () => { await close(supabase); await close(stripe); assert.deepEqual(failures, []); });
  const supabasePort = await listen(supabase), stripePort = await listen(stripe);
  return { sessions, carts, orders, checkoutSessions, controls, providerSessions, rpcCalls, authCalls, stripeCalls, checkoutReads, supabasePort, stripePort };
}

test('cart HTTP: real server, isolated Supabase authentication and Stripe SDK transport', { timeout: 30000 }, async t => {
  const f = await fixtures(t);
  const app = await startApp(t, f.supabasePort, f.stripePort);
  const headers = { cookie: `gc_session=${ownerToken}`, origin: app.origin, 'content-type': 'application/json' };
  const write = (path, body, overrides = {}, method = 'POST') => app.request(path, {
    method, headers: { ...headers, ...overrides }, body: JSON.stringify(body),
  });
  const mutation = overrides => ({ type: 'add', mutationId: randomUUID(), revision: 0,
    item: { artworkId, size: '12 × 16', frame: 'oak', quantity: 1 }, ...overrides });

  await t.test('JSON null checkout returns 400 before authentication, RPCs, Stripe or any mutation', async () => {
    const before = structuredClone({ sessions: f.sessions, carts: f.carts, orders: f.orders, attempts: f.checkoutSessions });
    const response = await write('/api/create-checkout-session', null);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Checkout body must be an object.' });
    assert.deepEqual(f.rpcCalls, []); assert.deepEqual(f.authCalls, []); assert.deepEqual(f.stripeCalls, []);
    assert.deepEqual({ sessions: f.sessions, carts: f.carts, orders: f.orders, attempts: f.checkoutSessions }, before);
  });

  await t.test('restore uses cookie ownership, ignores unrelated cart parameters, exposes only canonical public totals', async () => {
    const response = await app.request(`/api/gallery/cart?cartId=${f.carts.get(strangerId).id}&sessionId=${strangerId}&totalCents=1`, { headers });
    assert.equal(response.status, 200);
    const cart = await response.json();
    assert.equal(cart.id, f.carts.get(ownerId).id);
    assert.equal(cart.totalCents, 8900);
    assert.equal(cart.items[0].artworkVersionId, versionId);
    assert.equal(cart.items[0].unitPriceCents, 8900);
    assert.ok(cart.items[0].previewUrl.startsWith(`http://127.0.0.1:${f.supabasePort}/storage/v1/`));
    assert.equal('masterStoragePath' in cart.items[0], false);
    assert.equal('previewStoragePath' in cart.items[0], false);
    assert.equal(f.rpcCalls.at(-1).body.owner_id, ownerId);
    const foreign = await app.request(`/api/gallery/cart?cartId=${cart.id}`, { headers: { cookie: `gc_session=${strangerToken}` } });
    assert.equal(foreign.status, 200);
    assert.equal((await foreign.json()).id, f.carts.get(strangerId).id);
    assert.equal(f.rpcCalls.at(-1).body.owner_id, strangerId);
  });

  await t.test('invalid mutation/item UUIDs return 400 before mutate RPC; forged origin returns 403 before all RPCs', async () => {
    const before = f.rpcCalls.filter(c => c.name === 'mutate_cart').length;
    for (const body of [mutation({ mutationId: 'not-a-uuid' }), mutation({ mutationId: undefined }),
      mutation({ type: 'remove', itemId: 'not-a-uuid' }), mutation({ type: 'update', itemId: 'not-a-uuid' })]) {
      const response = await write('/api/gallery/cart', body, {}, 'PUT');
      assert.equal(response.status, 400);
      assert.equal((await response.json()).code, 'invalid_cart');
    }
    assert.equal(f.rpcCalls.filter(c => c.name === 'mutate_cart').length, before);
    const calls = f.rpcCalls.length;
    const csrf = await write('/api/gallery/cart', mutation(), { origin: 'https://forged.example.test' }, 'PUT');
    assert.equal(csrf.status, 403);
    assert.equal(f.rpcCalls.length, calls);
  });

  await t.test('mutation RPC receives trusted owner; foreign artwork denied; forged prices never determine response', async () => {
    const stolen = await write('/api/gallery/cart', mutation({ owner_id: ownerId, cartId: f.carts.get(ownerId).id }),
      { cookie: `gc_session=${strangerToken}` }, 'PUT');
    assert.equal(stolen.status, 404);
    assert.equal((await stolen.json()).code, 'artwork_not_found');
    assert.equal(f.rpcCalls.at(-1).body.owner_id, strangerId);
    assert.deepEqual(f.carts.get(strangerId).items, []);
    const body = mutation({ cartId: f.carts.get(strangerId).id, owner_id: strangerId, totalCents: 1 });
    body.item.unitPriceCents = 1;
    const response = await write('/api/gallery/cart', body, {}, 'PUT');
    assert.equal(response.status, 200);
    const cart = await response.json();
    assert.equal(cart.id, f.carts.get(ownerId).id);
    assert.equal(cart.totalCents, 17800);
    assert.equal(cart.items[0].quantity, 2);
    assert.equal(f.rpcCalls.at(-1).body.owner_id, ownerId);
    const restored = await app.request('/api/gallery/cart', { headers });
    assert.deepEqual(await restored.json(), cart);
  });

  await t.test('claim accepts JSON {}, verifies bearer via auth endpoint, and ignores JSON customer identity', async () => {
    for (const authorization of [undefined, 'Bearer fixture-invalid']) {
      const claimHeaders = authorization ? { authorization } : {};
      const response = await write('/api/gallery/claim', { customerId }, claimHeaders);
      assert.equal(response.status, 401);
    }
    assert.equal(f.rpcCalls.filter(c => c.name === 'claim_cart').length, 0);
    const response = await write('/api/gallery/claim', {}, { authorization: 'Bearer fixture-valid' });
    assert.equal(response.status, 200);
    const linked = await response.json();
    assert.equal(linked.linked, true);
    assert.equal(linked.cart.customerId, customerId);
    assert.equal(linked.cart.items[0].artworkVersionId, versionId);
    const forged = await write('/api/gallery/claim', { customerId: strangerId, verified_customer: strangerId, owner_id: strangerId },
      { authorization: 'Bearer fixture-valid' });
    assert.equal(forged.status, 200);
    assert.equal((await forged.json()).cart.customerId, customerId);
    assert.deepEqual(f.authCalls, ['Bearer fixture-invalid', 'Bearer fixture-valid', 'Bearer fixture-valid']);
    assert.deepEqual(f.rpcCalls.filter(c => c.name === 'claim_cart').map(c => c.body), [
      { owner_id: ownerId, verified_customer: customerId }, { owner_id: ownerId, verified_customer: customerId },
    ]);
  });

  await t.test('actual checkout HTTP uses retained snapshot prices and exact version, binds Stripe result, and reuses it', async () => {
    const body = { mutationId: randomUUID(), revision: 1, shippingAddress, cartId: f.carts.get(strangerId).id,
      totalCents: 1, items: [{ unitPriceCents: 1 }], owner_id: strangerId };
    const foreign = await write('/api/create-checkout-session', body, { cookie: `gc_session=${strangerToken}` });
    assert.equal(foreign.status, 409);
    assert.equal(f.stripeCalls.length, 0);
    const response = await write('/api/create-checkout-session', body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { url: checkoutUrl, shipping: 'free' });
    const order = f.orders[0];
    assert.equal(order.session_id, ownerId);
    assert.equal(order.cart_id, f.carts.get(ownerId).id);
    assert.equal(order.customer_id, customerId);
    assert.equal(order.stripe_session_id, 'cs_test_fixture');
    const create = f.stripeCalls.find(c => c.method === 'POST');
    assert.equal(create.headers['idempotency-key'], `gallery-order-${order.id}`);
    assert.equal(create.params.get('line_items[0][price_data][unit_amount]'), '8900');
    assert.equal(create.params.get('line_items[0][quantity]'), '2');
    assert.equal(create.params.get('line_items[0][price_data][product_data][metadata][artwork_version_id]'), versionId);
    assert.equal(create.params.get('metadata[cart_id]'), order.cart_id);
    assert.equal(create.params.get('client_reference_id'), order.id);
    assert.match(create.params.get('integration_identifier'), /^goodcompany_web_[a-z]{8}$/);
    assert.equal(create.params.get('metadata[orderId]'), order.id);
    assert.equal(create.params.get('metadata[checkout_attempt_id]'), body.mutationId);
    assert.equal(create.params.get('shipping_options[0][shipping_rate]'), null);
    assert.equal(create.params.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '0');
    assert.equal(create.params.get('shipping_options[0][shipping_rate_data][fixed_amount][currency]'), 'usd');
    assert.equal(create.params.get('shipping_options[0][shipping_rate_data][type]'), 'fixed_amount');
    assert.equal(f.stripeCalls[0].path, '/v1/shipping_rates/shr_free');
    assert.deepEqual(f.rpcCalls.filter(call => call.name.startsWith('commerce_')).map(call => call.name),
      ['commerce_store_checkout_params', 'commerce_bind_checkout']);
    assert.equal([...create.params.keys()].some(key => /payment_method_types|discounts|coupon/.test(key)), false);
    const retry = await write('/api/create-checkout-session', body);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).url, checkoutUrl);
    assert.equal(f.orders.length, 1);
    assert.equal(f.stripeCalls.filter(c => c.method === 'POST').length, 1);
    assert.equal(f.stripeCalls.at(-1).path, '/v1/checkout/sessions/cs_test_fixture');
    assert.equal(f.orders[0].status, 'pending'); // Checkout creation is NOT verified payment/fulfillment.
    const confirmation = await app.request('/api/checkout-session?session_id=cs_test_fixture', { headers });
    assert.equal(confirmation.status, 200);
    const receipt = await confirmation.json();
    assert.equal(receipt.order.id, order.id);
    assert.equal(receipt.order.paymentStatus, 'pending');
    assert.equal(receipt.order.taxCents, null);
    assert.doesNotMatch(JSON.stringify(receipt), /masterStoragePath|previewStoragePath|requestParams|supplier|cost_snapshot/);
    const stolen = await app.request('/api/checkout-session?session_id=cs_test_fixture', { headers: { cookie: `gc_session=${strangerToken}` } });
    assert.equal(stolen.status, 404);
  });

  await t.test('logout revokes old cookie, issues new private guest cookie, and preserves linked customer cart', async () => {
    const retained = structuredClone(f.carts.get(ownerId));
    const response = await write('/api/gallery/logout', {});
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /^gc_session=[a-f0-9]{64}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=15552000$/);
    const cookie = setCookie.split(';')[0];
    assert.notEqual(cookie, `gc_session=${ownerToken}`);
    const cart = (await response.json()).cart;
    assert.notEqual(cart.id, retained.id);
    assert.equal(cart.customerId, null);
    assert.deepEqual(cart.items, []);
    assert.equal(cart.totalCents, 0);
    const expired = await app.request('/api/gallery/cart', { headers });
    assert.equal(expired.status, 401);
    assert.equal((await expired.json()).code, 'session_expired');
    const fresh = await app.request(`/api/gallery/cart?cartId=${retained.id}`, { headers: { cookie } });
    assert.equal(fresh.status, 200);
    assert.deepEqual(await fresh.json(), cart);
    assert.deepEqual(f.carts.get(ownerId), retained);
    assert.notEqual(f.sessions.find(s => s.id === ownerId).token_hash, hash(ownerToken));
  });

  await t.test('empty Stripe override disables checkout with 503 and no provider calls', async childTest => {
    const disabled = await startApp(childTest, f.supabasePort, f.stripePort, false);
    const before = f.stripeCalls.length, snapshots = f.rpcCalls.filter(c => c.name === 'snapshot_checkout').length;
    const response = await disabled.request('/api/create-checkout-session', { method: 'POST',
      headers: { origin: disabled.origin, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /Stripe is not configured/);
    assert.equal(f.stripeCalls.length, before);
    assert.equal(f.rpcCalls.filter(c => c.name === 'snapshot_checkout').length, snapshots);
  });
});

test('checkout HTTP: unbound lost-response recovery pins stored params across changed local configuration', { timeout: 30000 }, async t => {
  const f = await fixtures(t);
  const originalApp = await startApp(t, f.supabasePort, f.stripePort);
  const body = { mutationId: randomUUID(), revision: 0, shippingAddress };
  const checkout = app => app.request('/api/create-checkout-session', { method: 'POST',
    headers: { cookie: `gc_session=${ownerToken}`, origin: app.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  f.controls.loseCreateResponse = true;
  const lost = await checkout(originalApp);
  assert.equal(lost.status, 500);
  assert.deepEqual(await lost.json(), { error: 'Unable to process your request.' });
  assert.equal(f.orders.length, 1); assert.equal(f.checkoutSessions.length, 1);
  const order = f.orders[0], attempt = f.checkoutSessions[0];
  assert.equal(order.stripe_session_id, null); assert.equal(attempt.stripe_session_id, null);
  assert.equal(attempt.id, body.mutationId);
  assert.ok(Number.isFinite(Date.parse(attempt.created_at)));
  const storedParams = structuredClone(attempt.request_params);
  assert.deepEqual(storedParams, order.requestParams);
  assert.equal(storedParams.metadata.checkout_attempt_id, body.mutationId);
  assert.equal(storedParams.success_url, `${originalApp.origin}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`);
  assert.equal(storedParams.cancel_url, `${originalApp.origin}/?checkout=cancel`);
  assert.equal(storedParams.shipping_options[0].shipping_rate_data.fixed_amount.amount, 0);
  const initialCreates = f.stripeCalls.filter(call => call.method === 'POST');
  assert.ok(initialCreates.length >= 1);
  const originalCreate = initialCreates[0];
  assert.equal(originalCreate.headers['idempotency-key'], `gallery-order-${order.id}`);
  assert.equal(f.providerSessions.size, 1);
  assert.deepEqual(f.rpcCalls.filter(call => call.name.startsWith('commerce_')).map(call => call.name), ['commerce_store_checkout_params']);

  // Restart only the isolated fixture process: no inherited or local .env is
  // loaded. New APP_URL and shipping-rate IDs would change rebuilt parameters.
  f.controls.loseCreateResponse = false; f.controls.shippingActive = false;
  const changedApp = await startApp(t, f.supabasePort, f.stripePort, true, {
    STRIPE_SHIPPING_RATE_ID: 'shr_replacedstandard', STRIPE_FREE_SHIPPING_RATE_ID: 'shr_replacedfree',
  });
  assert.notEqual(changedApp.origin, originalApp.origin);
  const initialDate = attempt.created_at;
  for (const hours of [23, 24]) {
    await t.test(`stored provider attempt aged ${hours} hours refuses create and requires reconciliation`, async () => {
      attempt.created_at = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
      const before = structuredClone({ orders: f.orders, attempts: f.checkoutSessions, carts: f.carts });
      const providers = f.stripeCalls.length, rpcs = f.rpcCalls.length;
      const response = await checkout(changedApp);
      assert.equal(response.status, 409);
      assert.deepEqual(await response.json(), { error: 'This checkout needs reconciliation. Your bag is saved; contact support before retrying.' });
      assert.equal(f.stripeCalls.length, providers);
      assert.deepEqual(f.rpcCalls.slice(rpcs).map(call => call.name), ['gallery_rate_limit', 'snapshot_checkout']);
      assert.deepEqual({ orders: f.orders, attempts: f.checkoutSessions, carts: f.carts }, before);
      assert.deepEqual(f.checkoutReads.at(-1), { fields: 'request_params,created_at', orderId: `eq.${order.id}` });
    });
  }
  attempt.created_at = initialDate;
  const beforeRetry = f.stripeCalls.length, beforeRpcs = f.rpcCalls.length;
  const retry = await checkout(changedApp);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { url: checkoutUrl });
  assert.deepEqual(f.stripeCalls.slice(beforeRetry).map(call => ({ method: call.method, path: call.path })),
    [{ method: 'POST', path: '/v1/checkout/sessions' }]);
  assert.equal(f.stripeCalls.filter(call => call.path.startsWith('/v1/shipping_rates/')).length, 1);
  assert.deepEqual(f.checkoutReads.at(-1), { fields: 'request_params,created_at', orderId: `eq.${order.id}` });
  assert.deepEqual(f.rpcCalls.slice(beforeRpcs).map(call => call.name), ['gallery_rate_limit', 'snapshot_checkout', 'commerce_bind_checkout']);
  assert.deepEqual(f.rpcCalls.at(-1).body, { order_uuid: order.id, stripe_id: 'cs_test_fixture', params: storedParams });
  for (const create of f.stripeCalls.filter(call => call.method === 'POST')) {
    assert.equal(create.params.toString(), originalCreate.params.toString());
    assert.equal(create.headers['idempotency-key'], originalCreate.headers['idempotency-key']);
  }
  assert.deepEqual(attempt.request_params, storedParams);
  assert.equal(f.providerSessions.size, 1); assert.equal(f.orders.length, 1); assert.equal(f.checkoutSessions.length, 1);
  assert.equal(order.stripe_session_id, 'cs_test_fixture'); assert.equal(attempt.stripe_session_id, 'cs_test_fixture');
  assert.equal(order.status, 'pending'); assert.equal(attempt.payment_status, 'pending');
});

// Full database HTTP fixture: all ten real migrations and commerce RPCs, with
// the real Stripe SDK redirected to loopback. Never mock a DB payment verdict.
async function databaseFixtures(t) {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const migrations = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
  assert.ok(migrations.length >= 15, 'Include the Phase 5 migration chain.');
  for (const name of migrations) await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  // This settlement/replay fixture deliberately pins its historical $7.50
  // policy; current retail defaults are covered by shipping-rate.test.mjs.
  await pg.exec('update cart_settings set standard_shipping_cents=750');
  await pg.exec(`update commerce_settings set production_approved_at=now(),production_approved_by='local-test-verifier',
    shipping_approved_at=now(),shipping_approved_by='local-test-verifier',
    minimum_margin_cents=500,minimum_margin_bps=1000,processor_fee_bps=290,processor_fee_fixed_cents=30,
    fraud_reserve_cents=100,generation_cost_per_version_cents=100,print_preparation_per_unit_cents=200,refund_reserve_cents=100,
    shipping_brackets='[{"minUnits":1,"maxUnits":99,"costCents":900}]';
    update product_variants set supplier_product_id='LOCAL-TEST-NOT-ARTELO-' || id;
    insert into artelo_variant_mappings(product_variant_id,supplier_product_id,product_info,
      print_canvas_width_inches,print_canvas_height_inches,frame_outer_width_inches,frame_outer_height_inches,frame_lip_inches,
      verified_at,verification_status,verified_by,verification_evidence_sha256,last_verified_at,verified_until,production_cost_cents,production_cost_currency)
    select id,supplier_product_id,jsonb_build_object('catalogProductId',supplier_product_id,'size',product_size_id,
      'orientation','portrait','frameColor',frame_finish,'paperType','TEST-ONLY','includeMats',false),
      print_width_inches,print_height_inches,print_width_inches+2,print_height_inches+2,0.25,
      now(),'verified','local-test-verifier',repeat('a',64),now(),now()+interval '1 day',1500,'usd' from product_variants;`);
  await pg.query('insert into guest_sessions(id,token_hash) values($1,$2),($3,$4)', [ownerId, hash(ownerToken), strangerId, hash(strangerToken)]);
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const photo = (await pg.query('select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [ownerId, randomUUID(), 'Miso', JSON.stringify(info)])).rows[0];
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const paths = [`${ownerId}/${versionId}/master.png`, `${ownerId}/${versionId}/preview.webp`];
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,generation_status,
    master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,'oil-0','fixture-version','fixture-model','ready',$5,$6,3600,4800)`, [artworkId, photo.pet_id, photo.id, ownerId, ...paths]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", paths);
  await pg.query(`insert into artwork_versions(id,artwork_id,session_id,pet_id,photo_id,product_id,prompt_version,
    master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,$5,'oil-0','fixture-version',$6,$7,3600,4800)`, [versionId, artworkId, ownerId, photo.pet_id, photo.id, ...paths]);
  await pg.query('insert into artwork_version_availability(artwork_version_id) values($1)', [versionId]);
  const rpcCalls = [], stripeCalls = [], signedPaths = [], failures = [];
  const controls = { receiveFailure: false, processFailure: false, shippingAmount: 750, shippingLive: false, session: null,
    refund: { id: 're_fixture', payment_intent: 'pi_fixture', amount: 1250, currency: 'usd', status: 'succeeded', created: 1800000000, livemode: false },
    dispute: { id: 'dp_fixture', payment_intent: 'pi_fixture', amount: 1000, currency: 'usd', status: 'needs_response', livemode: false } };
  const json = (res, data, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  const handler = fn => async (req, res) => {
    try { let raw = ''; for await (const chunk of req) raw += chunk; await fn(req, res, new URL(req.url, 'http://127.0.0.1'), raw); }
    catch (error) { failures.push(error.message); json(res, { message: 'fixture_error' }, 500); }
  };
  const supabase = createServer(handler(async (req, res, url, raw) => {
    const body = raw ? JSON.parse(raw) : null;
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      const name = url.pathname.split('/').at(-1); rpcCalls.push({ name, body });
      if ((name === 'commerce_receive_webhook' && controls.receiveFailure) || (name === 'commerce_process_webhook' && controls.processFailure))
        return json(res, { message: 'private-fixture-database-error' }, 503);
      const args = {
        gallery_rate_limit: ['key_hash', 'max_requests', 'window_seconds'], get_cart: ['owner_id'], mutate_cart: ['owner_id', 'body'],
        snapshot_checkout: ['owner_id', 'body'], commerce_store_checkout_params: ['order_uuid', 'params'],
        commerce_bind_checkout: ['order_uuid', 'stripe_id', 'params'], commerce_receive_webhook: ['external_id', 'event_kind', 'live', 'hash', 'envelope', 'integration'],
        commerce_process_webhook: ['event_uuid'],
      };
      assert.ok(Object.hasOwn(args, name), `Unexpected RPC ${name}`);
      // Named arguments avoid coupling to JSON property ordering and execute
      // the actual SQL functions, including their durable failure result.
      assert.deepEqual(Object.keys(body).sort(), args[name].slice().sort());
      const keys = args[name];
      try {
        const result = await pg.query(`select ${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(',')}) data`,
          keys.map(key => body[key] && typeof body[key] === 'object' ? JSON.stringify(body[key]) : body[key]));
        return json(res, result.rows[0].data);
      } catch (error) { return json(res, { message: error.message }, 400); }
    }
    if (url.pathname.startsWith('/storage/v1/object/sign/artworks/')) {
      const path = decodeURIComponent(url.pathname.split('/artworks/')[1]);
      assert.ok(paths.includes(path)); signedPaths.push(path);
      return json(res, { signedURL: `/object/sign/artworks/${path}?token=fixture` });
    }
    const table = url.pathname.split('/').at(-1);
    if (table === 'supplier_order_progress') return json(res, null);
    assert.ok(['guest_sessions', 'gallery_orders', 'checkout_sessions', 'payments', 'print_fulfillments', 'designs', 'analytics_events', 'order_email_outbox', 'customer_communication_jobs'].includes(table), `Unexpected table ${table}`);
    if (table === 'analytics_events') {
      assert.equal(req.method, 'POST');
      const keys = Object.keys(body); assert.ok(keys.every(key => ['session_id','event_name','artwork_id','amount_cents','metadata'].includes(key)));
      await pg.query(`insert into analytics_events(${keys.join(',')}) values(${keys.map((_, i) => `$${i + 1}`).join(',')})`,
        keys.map(key => body[key] && typeof body[key] === 'object' ? JSON.stringify(body[key]) : body[key]));
      return json(res, null);
    }
    if (req.method === 'PATCH') {
      assert.equal(table, 'guest_sessions');
      assert.deepEqual(Object.keys(body), ['expires_at']);
      assert.ok(url.searchParams.get('id')?.startsWith('eq.'));
      await pg.query('update guest_sessions set expires_at=$1 where id=$2', [body.expires_at, url.searchParams.get('id').slice(3)]);
      return json(res, null);
    }
    assert.equal(req.method, 'GET');
    const values = [], filters = [];
    for (const [key, value] of url.searchParams) {
      if (key === 'select') continue;
      assert.match(key, /^(id|order_id|stripe_session_id|token_hash|expires_at|kind)$/);
      assert.match(value, /^(eq|gt)\./);
      values.push(value.slice(3)); filters.push(`${key}${value.startsWith('eq.') ? '=' : '>'}$${values.length}`);
    }
    const fields = url.searchParams.get('select') || '*'; assert.match(fields, /^(\*|[a-z_,]+)$/);
    const rows = (await pg.query(`select ${fields} from ${table}${filters.length ? ` where ${filters.join(' and ')}` : ''}`, values)).rows;
    return json(res, req.headers.accept?.includes('object+json') ? rows[0] ?? null : rows);
  }));
  const stripe = createServer(handler(async (req, res, url, raw) => {
    assert.ok(['Bearer sk_test_fixture_only', 'Bearer rk_live_fixture_only', 'Bearer sk_live_fixture_only'].includes(req.headers.authorization));
    const params = new URLSearchParams(raw); stripeCalls.push({ method: req.method, path: url.pathname, query: url.searchParams, params, headers: req.headers });
    if (req.method === 'GET' && url.pathname.startsWith('/v1/shipping_rates/')) return json(res, {
      id: url.pathname.split('/').at(-1), livemode: controls.shippingLive, active: true, type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: controls.shippingAmount } });
    if (req.method === 'POST' && url.pathname === '/v1/checkout/sessions') {
      controls.session = { id: 'cs_test_database', object: 'checkout.session', status: 'open', url: checkoutUrl, livemode: false,
        metadata: { storefront: params.get('metadata[storefront]'), orderId: params.get('metadata[orderId]'), checkout_attempt_id: params.get('metadata[checkout_attempt_id]') },
        payment_status: 'unpaid', amount_subtotal: 8900, amount_total: 9650, currency: 'usd' };
      return json(res, controls.session);
    }
    if (req.method === 'GET' && ['/v1/checkout/sessions/cs_test_database', '/v1/checkout/sessions/cs_live_database'].includes(url.pathname)) return json(res, controls.session);
    if (req.method === 'GET' && url.pathname === '/v1/payment_intents/pi_fixture') return controls.intentFailure
      ? json(res, { error: { message: 'fixture-only-unavailable' } }, 404) : json(res, controls.intent);
    if (req.method === 'GET' && url.pathname === '/v1/refunds/re_fixture') return json(res, controls.refund);
    if (req.method === 'GET' && url.pathname === '/v1/disputes/dp_fixture') return json(res, controls.dispute);
    throw new Error(`Unexpected Stripe request ${req.method} ${url.pathname}`);
  }));
  t.after(async () => { await close(supabase); await close(stripe); await pg.close(); assert.deepEqual(failures, []); });
  return { pg, rpcCalls, stripeCalls, signedPaths, controls, supabasePort: await listen(supabase), stripePort: await listen(stripe) };
}

test('commerce HTTP: actual eleven-migration checkout, authoritative settlement and durable failure/replay', { timeout: 60000 }, async t => {
  const f = await databaseFixtures(t), app = await startApp(t, f.supabasePort, f.stripePort);
  const headers = { cookie: `gc_session=${ownerToken}`, origin: app.origin, 'content-type': 'application/json' };
  const write = (path, body, overrides = {}, method = 'POST') => app.request(path, { method, headers: { ...headers, ...overrides }, body: JSON.stringify(body) });
  const one = async (sql, args = []) => (await f.pg.query(sql, args)).rows[0];
  const signer = new Stripe('sk_test_fixture_only');
  const webhook = (id, type = 'checkout.session.completed', embedded = {}) => ({ id, object: 'event', type, livemode: false,
    data: { object: { id: 'cs_test_database', payment_status: 'paid', amount_total: 1, currency: 'eur', metadata: { orderId: strangerId }, ...embedded } } });
  const deliver = (event, signature) => {
    const payload = JSON.stringify(event);
    return app.request('/api/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json',
      'stripe-signature': signature ?? signer.webhooks.generateTestHeaderString({ payload, secret: 'whsec_fixture_only' }) }, body: payload });
  };
  let order, body;
  await t.test('destination/security and unknown-cost gates fail before Stripe create', async () => {
    const empty = await app.request('/api/gallery/cart', { headers }); assert.equal(empty.status, 200);
    const c = await empty.json();
    const response = await write('/api/gallery/cart', { type: 'add', mutationId: randomUUID(), revision: c.revision,
      item: { artworkId, artworkVersionId: versionId, size: '12 × 16', frame: 'oak', quantity: 1, unitPriceCents: 1 } }, {}, 'PUT');
    assert.equal(response.status, 200); const cart = await response.json(); assert.equal(cart.totalCents, 8900);
    body = { mutationId: randomUUID(), revision: cart.revision, shippingAddress };
    const before = f.rpcCalls.length;
    assert.equal((await write('/api/create-checkout-session', { ...body, shippingAddress: { ...shippingAddress, state: 'HI' } })).status, 400);
    assert.equal((await write('/api/create-checkout-session', body, { origin: 'https://forged.example.test' })).status, 403);
    assert.equal(f.rpcCalls.length, before); assert.equal(f.stripeCalls.length, 0);
    await f.pg.exec('update commerce_settings set production_approved_at=null');
    assert.equal((await write('/api/create-checkout-session', body)).status, 503);
    assert.equal((await one('select count(*)::int n from gallery_orders')).n, 0); assert.equal(f.stripeCalls.length, 0);
    await f.pg.exec('update commerce_settings set production_approved_at=now()');
    body.revision = (await (await app.request('/api/gallery/cart', { headers })).json()).revision;
    f.controls.shippingAmount = 751;
    assert.equal((await write('/api/create-checkout-session', body)).status, 503);
    assert.equal(f.stripeCalls.filter(call => call.method === 'POST').length, 0);
    f.controls.shippingAmount = 750;
    f.controls.shippingLive = true;
    assert.equal((await write('/api/create-checkout-session', body)).status, 503);
    assert.equal(f.stripeCalls.filter(call => call.method === 'POST').length, 0);
    f.controls.shippingLive = false;
  });
  await t.test('checkout pins approved cents/attempt metadata, stores before create and binds via SQL', async () => {
    const response = await write('/api/create-checkout-session', body); assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { url: checkoutUrl, shipping: 'standard' });
    order = await one('select * from gallery_orders'); const attempt = await one('select * from checkout_sessions');
    assert.equal(order.status, 'pending'); assert.equal(order.stripe_session_id, 'cs_test_database');
    assert.equal(attempt.id, body.mutationId); assert.equal(attempt.payment_status, 'pending');
    assert.deepEqual(attempt.expected_shipping_destination, shippingAddress);
    assert.equal(attempt.request_params.metadata.orderId, order.id);
    assert.equal(attempt.request_params.metadata.checkout_attempt_id, body.mutationId);
    assert.equal(attempt.request_params.shipping_options[0].shipping_rate_data.fixed_amount.amount, 750);
    const create = f.stripeCalls.find(call => call.method === 'POST');
    assert.equal(create.headers['idempotency-key'], `gallery-order-${order.id}`);
    assert.equal(create.params.get('line_items[0][price_data][unit_amount]'), '8900');
    assert.equal(create.params.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '750');
    assert.equal(create.params.get('shipping_options[0][shipping_rate]'), null);
    assert.equal(create.params.get('metadata[checkout_attempt_id]'), body.mutationId);
    assert.deepEqual(f.rpcCalls.filter(call => call.name.startsWith('commerce_')).map(call => call.name), ['commerce_store_checkout_params','commerce_bind_checkout']);
    assert.equal((await write('/api/create-checkout-session', body)).status, 200);
    assert.equal(f.stripeCalls.filter(call => call.method === 'POST').length, 1);
    const pending = await app.request('/api/checkout-session?session_id=cs_test_database', { headers }); assert.equal(pending.status, 200);
    const data = await pending.json(); assert.equal(data.order.paymentStatus, 'pending'); assert.equal(data.order.taxCents, null);
    assert.doesNotMatch(JSON.stringify(data), /StoragePath|procurement|productionCost|supplierProductId|request_params/);
  });
  await t.test('missing/invalid/tampered raw signature stops before Stripe retrieval and durable inbox', async () => {
    const event = webhook('evt_invalid'); const before = f.stripeCalls.length, rpcs = f.rpcCalls.length;
    assert.equal((await app.request('/api/stripe/webhook', { method: 'POST', body: JSON.stringify(event) })).status, 400);
    assert.equal((await deliver(event, 't=1,v1=invalid')).status, 400);
    const signature = signer.webhooks.generateTestHeaderString({ payload: JSON.stringify(event), secret: 'whsec_fixture_only' });
    assert.equal((await deliver({ ...event, id: 'evt_tampered' }, signature)).status, 400);
    assert.equal(f.stripeCalls.length, before); assert.equal(f.rpcCalls.length, rpcs);
    assert.equal((await one('select count(*)::int n from webhook_events')).n, 0);
  });
  const paidSession = () => Object.assign(f.controls.session, { status: 'complete', payment_status: 'paid', amount_total: 10290, livemode: false, currency: 'usd',
    client_reference_id: order.id,
    total_details: { amount_shipping: 750, amount_tax: 640, amount_discount: 0 },
    payment_intent: { id: 'pi_fixture', status: 'succeeded', livemode: false, currency: 'usd', amount: 10290, amount_received: 10290,
      latest_charge: { id: 'ch_fixture', outcome: { risk_level: 'normal' }, review: null } },
    customer_details: { email: 'fixture@example.test' }, collected_information: { shipping_details: { name: 'Fixture Guest',
      address: { country: 'US', state: 'CA', postal_code: '90210', line1: '123 Example Street', city: 'Example' } } } });
  await t.test('verified paid Stripe return confirms before webhook or supplier work; email token needs no cookie', async () => {
    paidSession();
    f.controls.intent = { id: 'pi_fixture', status: 'succeeded', livemode: false, amount: 10290, amount_received: 10290, currency: 'usd' };
    const response = await app.request('/api/checkout-session?session_id=cs_test_database', { headers });
    assert.equal(response.status, 200);
    const { order: confirmation } = await response.json();
    assert.equal(confirmation.paymentStatus, 'paid'); assert.equal(confirmation.totalCents, 10290);
    assert.equal(confirmation.email, 'fixture@example.test'); assert.equal(confirmation.taxCents, 640);
    assert.equal(confirmation.shippingAddress.line1, '123 Example Street');
    assert.equal(confirmation.confirmationEmailStatus, null);
    assert.equal(confirmation.fulfillmentStatus, 'not_started');
    assert.equal((await one('select count(*)::int n from payments')).n, 0);
    assert.equal((await one('select count(*)::int n from print_fulfillments')).n, 0);
    assert.equal((await one('select status from gallery_orders')).status, 'pending');
    const token = confirmationToken(order.id, randomUUID(), new Date().toISOString(),
      { SESSION_HMAC_SECRET: 'fixture-only-session-hmac-at-least-32-characters' });
    const linked = await app.request(`/api/orders/${order.id}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(linked.status, 200); assert.ok(!JSON.stringify(await linked.json()).includes(token));
    const invalid = await app.request(`/api/orders/${order.id}`, { headers: { 'x-order-confirmation-token': token + 'x' } });
    assert.equal(invalid.status, 404);
  });
  await t.test('immediate paid return rejects mismatched, failed, missing and live PaymentIntent evidence without writes', async () => {
    const good = structuredClone(f.controls.intent);
    for (const change of [{ status: 'processing' }, { status: 'requires_payment_method' }, { id: 'pi_foreign' },
      { amount: 1 }, { amount_received: 1 }, { currency: 'eur' }, { livemode: true }, { amount: undefined }]) {
      paidSession(); f.controls.intent = { ...good, ...change };
      const response = await app.request('/api/checkout-session?session_id=cs_test_database', { headers });
      assert.equal(response.status, 200); const result = await response.json();
      assert.equal(result.paymentStatus, 'pending'); assert.equal(result.order.paymentStatus, 'pending');
      assert.equal(result.order.email, null); assert.equal(result.order.shippingAddress, null);
      assert.equal(result.order.taxCents, null); assert.equal(result.amountTotal, 9650);
    }
    for (const change of [{ payment_intent: null }, { livemode: true }, { currency: 'eur' },
      { client_reference_id: strangerId }, { metadata: { storefront: 'goodcompanyart', orderId: strangerId } }]) {
      paidSession(); f.controls.intent = good; Object.assign(f.controls.session, change);
      const result = await (await app.request('/api/checkout-session?session_id=cs_test_database', { headers })).json();
      assert.equal(result.paymentStatus, 'pending'); assert.equal(result.order.shippingAddress, null);
    }
    f.controls.session.metadata = { storefront: 'goodcompanyart', orderId: order.id };
    paidSession(); f.controls.intent = good;
    f.controls.intentFailure = true;
    const unavailable = await (await app.request('/api/checkout-session?session_id=cs_test_database', { headers })).json();
    assert.equal(unavailable.paymentStatus, 'pending'); assert.equal(unavailable.order.shippingAddress, null);
    f.controls.intentFailure = false;
    f.controls.session.id = 'cs_test_foreign';
    assert.equal((await app.request('/api/checkout-session?session_id=cs_test_database', { headers })).status, 404);
    f.controls.session.id = 'cs_test_database';
    assert.equal((await one('select count(*)::int n from payments')).n, 0);
    assert.equal((await one('select count(*)::int n from print_fulfillments')).n, 0);
    assert.equal((await one('select status from gallery_orders')).status, 'pending');
  });
  await t.test('live return requires active live key, explicit allow and production gates; both modes must match', async childTest => {
    const good = { id: 'pi_fixture', status: 'succeeded', livemode: true, amount: 10290, amount_received: 10290, currency: 'usd' };
    const live = await startApp(childTest, f.supabasePort, f.stripePort, true, {
      APP_ENV: 'production', STRIPE_SECRET_KEY: 'rk_live_fixture_only', STRIPE_ALLOW_LIVE_PAYMENTS: 'true',
      SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ENV: 'production', FIXTURE_SUPABASE_PORT: String(f.supabasePort),
    });
    for (const [sessionMode, intentMode, expected] of [[true, true, 'paid'], [true, false, 'pending'],
      [false, true, 'pending'], [false, false, 'pending']]) {
      paidSession(); f.controls.session.livemode = sessionMode;
      f.controls.intent = { ...good, livemode: intentMode };
      const response = await live.request('/api/checkout-session?session_id=cs_test_database', { headers });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.paymentStatus, expected); assert.equal(result.order.paymentStatus, expected);
    }
    for (const overrides of [{ STRIPE_ALLOW_LIVE_PAYMENTS: 'false' }, { APP_ENV: 'test', STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }]) {
      const disabled = await startApp(childTest, f.supabasePort, f.stripePort, true, {
        STRIPE_SECRET_KEY: 'sk_live_fixture_only', ...overrides,
      });
      paidSession(); f.controls.session.livemode = true; f.controls.intent = good;
      const result = await (await disabled.request('/api/checkout-session?session_id=cs_test_database', { headers })).json();
      assert.equal(result.paymentStatus, 'pending'); assert.equal(result.order.email, null);
    }
    paidSession(); f.controls.intent = { ...good, livemode: false };
    assert.equal((await one('select count(*)::int n from payments')).n, 0);
    assert.equal((await one('select count(*)::int n from print_fulfillments')).n, 0);
    assert.equal((await one('select status from gallery_orders')).status, 'pending');
  });
  await t.test('signed paid webhooks reject missing or failed PaymentIntent evidence before SQL settlement', async () => {
    for (const change of [{ status: 'processing' }, { status: 'requires_payment_method' }, { livemode: true },
      { amount: 1 }, { amount_received: 1 }, { currency: 'eur' }, { amount_received: undefined }]) {
      paidSession(); Object.assign(f.controls.session.payment_intent, change);
      const before = f.rpcCalls.length;
      const response = await deliver(webhook(`evt_invalid_intent_${randomUUID()}`));
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'payment_verification_failed');
      assert.equal(f.rpcCalls.length, before);
      assert.equal((await one('select count(*)::int n from payments')).n, 0);
      assert.equal((await one('select count(*)::int n from print_fulfillments')).n, 0);
    }
    paidSession();
  });
  await t.test('authoritative amount mismatch fails actual SQL processing durably without fake success', async () => {
    paidSession(); f.controls.session.amount_subtotal = 1;
    const response = await deliver(webhook('evt_amount_mismatch')); assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'webhook_processing_failed');
    const inbox = await one("select * from webhook_events where external_event_id='evt_amount_mismatch'");
    assert.equal(inbox.status, 'failed'); assert.equal(inbox.attempts, 1); assert.equal(inbox.payload.merchandiseCents, 1);
    assert.match(inbox.last_error, /^commerce_processing_failed:/);
    assert.equal((await one('select count(*)::int n from payments')).n, 0);
    assert.equal((await one('select status from gallery_orders')).status, 'pending');
    f.controls.session.amount_subtotal = 8900;
  });
  await t.test('valid signature uses retrieved amount/charge and durable RPC to settle once; replay is forwarded', async () => {
    paidSession(); const event = webhook('evt_paid');
    assert.equal((await deliver(event)).status, 200);
    assert.equal((await deliver(event)).status, 200);
    const payment = await one('select * from payments');
    assert.equal(payment.settled_cents, 10290); assert.equal(payment.merchandise_cents, 8900); assert.equal(payment.shipping_cents, 750);
    assert.equal(payment.tax_cents, 640); assert.equal(payment.payment_intent_id, 'pi_fixture');
    assert.equal((await one('select status from gallery_orders')).status, 'paid');
    assert.equal((await one('select count(*)::int n from payments')).n, 1);
    assert.equal((await one('select count(*)::int n from order_email_outbox')).n, 1);
    assert.equal((await one("select count(*)::int n from analytics_events where event_name='checkout_completed'")).n, 1);
    const inbox = await one("select * from webhook_events where external_event_id='evt_paid'"); assert.equal(inbox.status, 'processed'); assert.equal(inbox.attempts, 1);
    assert.equal(inbox.payload.riskHold, false); assert.equal(inbox.payload.totalCents, 10290); assert.equal(inbox.signature_verifier, 'server-verified-stripe');
    assert.equal(f.rpcCalls.filter(call => call.name === 'commerce_receive_webhook' && call.body.external_id === 'evt_paid').length, 2);
    assert.ok(f.stripeCalls.filter(call => call.query.get('expand[0]') === 'payment_intent.latest_charge').length >= 3);
    assert.equal((await one('select manual_hold from print_fulfillments')).manual_hold, true); // auto-preparation stays disabled.
    assert.deepEqual((await one('select shipping_address from print_fulfillments')).shipping_address,
      { name: 'Fixture Guest', street1: '123 Example Street', street2: null, city: 'Example', state: 'CA', zipcode: '90210', country: 'US' });
    const before = f.signedPaths.length;
    const foreign = await app.request(`/api/orders/${order.id}`, { headers: { cookie: `gc_session=${strangerToken}` } }); assert.equal(foreign.status, 404);
    assert.equal(f.signedPaths.length, before);
    const response = await app.request('/api/checkout-session?session_id=cs_test_database', { headers }); assert.equal(response.status, 200);
    const receipt = await response.json(); assert.equal(receipt.order.paymentStatus, 'paid'); assert.equal(receipt.order.totalCents, 10290);
    assert.equal(receipt.order.fulfillmentStatus, 'awaiting_review');
    assert.deepEqual(receipt.order.shippingAddress, { name: 'Fixture Guest', line1: '123 Example Street', line2: null,
      city: 'Example', state: 'CA', postalCode: '90210', country: 'US' });
    assert.doesNotMatch(JSON.stringify(receipt), /StoragePath|procurement|productionCost|supplierProductId|request_params|minimum_margin/);
  });
  await t.test('order HTTP reads actual communication schema: queued intent is not sent, provider acceptance is, bounce is not', async () => {
    const get = async () => {
      const response = await app.request(`/api/orders/${order.id}`, { headers });
      assert.equal(response.status, 200); return (await response.json()).order;
    };
    assert.equal((await get()).confirmationEmailStatus, null);
    await f.pg.query("update customer_communication_jobs set status='accepted' where order_id=$1 and kind='confirmation'", [order.id]);
    assert.equal((await get()).confirmationEmailStatus, null);
    const provider = randomUUID();
    await f.pg.query("update customer_communication_jobs set provider_id=$2 where order_id=$1 and kind='confirmation'", [order.id, provider]);
    for (const status of ['accepted','delivered','failed','bounced','complained','suppressed']) {
      await f.pg.query("update customer_communication_jobs set status=$2 where order_id=$1 and kind='confirmation'", [order.id, status]);
      const confirmation = await get();
      assert.equal(confirmation.confirmationEmailStatus, ['accepted','delivered'].includes(status) ? 'sent' : 'failed');
      assert.equal(confirmation.email, 'fixture@example.test');
      assert.ok(!JSON.stringify(confirmation).includes(provider));
    }
  });
  await t.test('receive/process RPC transport failures return safe 503 and processing retries use the real durable inbox', async () => {
    f.controls.receiveFailure = true;
    const response = await deliver(webhook('evt_receive_retry')); assert.equal(response.status, 503);
    assert.doesNotMatch(JSON.stringify(await response.json()), /private-fixture/);
    assert.equal((await one("select count(*)::int n from webhook_events where external_event_id='evt_receive_retry'")).n, 0);
    f.controls.receiveFailure = false; f.controls.processFailure = true;
    assert.equal((await deliver(webhook('evt_process_retry'))).status, 503);
    assert.equal((await one("select status from webhook_events where external_event_id='evt_process_retry'")).status, 'received');
    f.controls.processFailure = false;
    assert.equal((await deliver(webhook('evt_process_retry'))).status, 200);
    assert.equal((await one("select status from webhook_events where external_event_id='evt_process_retry'")).status, 'processed');
  });
  await t.test('authoritative refund/dispute objects update real durable payments without embedded forgeries', async () => {
    assert.equal((await deliver(webhook('evt_refund', 'refund.updated', { id: 're_fixture', amount: 999999, status: 'failed' }))).status, 200);
    const refund = await one('select * from refunds'); assert.equal(refund.amount_cents, 1250); assert.equal(refund.status, 'succeeded');
    assert.equal((await one('select status from payments')).status, 'partially_refunded');
    assert.equal((await deliver(webhook('evt_dispute', 'charge.dispute.created', { id: 'dp_fixture', amount: 1, status: 'won' }))).status, 200);
    assert.equal((await one('select status from payments')).status, 'disputed');
    f.controls.dispute.status = 'won';
    assert.equal((await deliver(webhook('evt_dispute_closed', 'charge.dispute.closed', { id: 'dp_fixture', status: 'lost' }))).status, 200);
    assert.equal((await one('select status from payments')).status, 'partially_refunded');
  });
});

test('fulfillment SQL: two exact versions of one artwork and print size coexist; version FK restricts deletion', { timeout: 30000 }, async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    const directory = new URL('../supabase/migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter(name => name.endsWith('.sql')).sort()) {
      await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    }
    const session = (await pg.query('insert into guest_sessions(token_hash) values($1) returning *', [randomUUID()])).rows[0];
    const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
    const photo = (await pg.query('select (reserve_photo($1,$2,$3,$4,0.02,1000)).*', [session.id, randomUUID(), 'Miso', JSON.stringify(info)])).rows[0];
    await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
    const art = (await pg.query('select (queue_artwork($1,$2,$3,$4,$5,1,1000,1000,1000)).*', [session.id, photo.id, 'oil-0', 'v1', 'fixture-model'])).rows[0];
    const versions = [];
    for (const suffix of ['v1', 'v2']) {
      await pg.query(`update artworks set generation_status='ready',master_storage_path=$2,
        preview_storage_path=$3,width_px=2700,height_px=3600 where id=$1`,
      [art.id, `${suffix}/master.png`, `${suffix}/preview.webp`]);
      versions.push((await pg.query(`insert into artwork_versions(artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,preview_storage_path,width_px,height_px,prompt_version)
        values($1,$2,$3,$4,'oil-0',$5,$6,2700,3600,'v1') returning id`,
      [art.id, session.id, photo.pet_id, photo.id, `${suffix}/master.png`, `${suffix}/preview.webp`])).rows[0].id);
    }
    const order = (await pg.query("insert into gallery_orders(session_id,items,amount_cents) values($1,'[]',17800) returning id", [session.id])).rows[0].id;
    const insert = (version, path) => pg.query(`insert into fulfillment_assets(order_id,artwork_id,print_size,artwork_version_id,storage_path,width_px,height_px)
      values($1,$2,'9 × 12',$3,$4,2700,3600) returning id`, [order, art.id, version, path]);
    const first = (await insert(versions[0], 'fulfillment/v1.png')).rows[0].id;
    const second = (await insert(versions[1], 'fulfillment/v2.png')).rows[0].id;
    assert.notEqual(first, second);
    const rows = (await pg.query('select artwork_version_id,storage_path from fulfillment_assets where order_id=$1 order by storage_path', [order])).rows;
    assert.deepEqual(rows, [
      { artwork_version_id: versions[0], storage_path: 'fulfillment/v1.png' },
      { artwork_version_id: versions[1], storage_path: 'fulfillment/v2.png' },
    ]);
    await assert.rejects(insert(versions[0], 'fulfillment/duplicate.png'), /duplicate key/);
    await assert.rejects(insert(randomUUID(), 'fulfillment/missing.png'), /foreign key/);
    // These versions have no cart, order-version, or availability references:
    // deletion is blocked specifically by the fulfillment version FK.
    await assert.rejects(pg.query('delete from artwork_versions where id=$1', [versions[0]]), /foreign key|artwork_version_immutable/);
    const fk = (await pg.query(`select confdeltype from pg_constraint
      where conrelid='public.fulfillment_assets'::regclass and confrelid='public.artwork_versions'::regclass`)).rows;
    assert.deepEqual(fk, [{ confdeltype: 'r' }]);
  } finally { await pg.close(); }
});