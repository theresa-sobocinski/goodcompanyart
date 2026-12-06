import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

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

async function startApp(t, supabasePort, stripePort, stripeEnabled = true) {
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
  const orders = [];
  const rpcCalls = [], authCalls = [], stripeCalls = [], failures = [];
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
        if (body.body.revision !== cart.revision) return json(response, { message: 'revision_conflict' }, 400);
        if (!cart.items.length) return json(response, { message: 'cart_empty' }, 400);
        let order = orders.find(o => o.session_id === session.id && o.cart_revision === cart.revision);
        if (!order) {
          order = { id: randomUUID(), session_id: session.id, cart_id: cart.id, customer_id: cart.customerId,
            cart_revision: cart.revision, currency: 'usd', status: 'pending', items: structuredClone(cart.items),
            subtotal_cents: cart.subtotalCents, discount_cents: cart.discountCents, total_cents: cart.totalCents,
            shipping_cents: 0, amount_cents: cart.totalCents, stripe_session_id: null };
          orders.push(order);
        }
        return json(response, order);
      }
      throw new Error(`Unexpected RPC ${name}`);
    }
    if (url.pathname.startsWith('/storage/v1/object/sign/artworks/')) {
      return json(response, { signedURL: '/object/sign/artworks/private/v1/preview.webp?token=fixture' });
    }
    const table = url.pathname.split('/').at(-1);
    const rows = table === 'guest_sessions' ? sessions : table === 'gallery_orders' ? orders : null;
    assert.ok(rows, `Unexpected table ${table}`);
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
    return json(response, request.headers.accept?.includes('object+json') ? matches[0] ?? null : matches);
  }));
  const stripe = createServer(handler(async (request, response, url, raw) => {
    assert.equal(request.headers.authorization, 'Bearer sk_test_fixture_only');
    stripeCalls.push({ method: request.method, path: url.pathname, params: new URLSearchParams(raw), headers: request.headers });
    if (request.method === 'GET' && url.pathname === '/v1/shipping_rates/shr_free') {
      return json(response, { id: 'shr_free', active: true, type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: 0 } });
    }
    if ((request.method === 'POST' && url.pathname === '/v1/checkout/sessions') ||
        (request.method === 'GET' && url.pathname === '/v1/checkout/sessions/cs_test_fixture')) {
      return json(response, { id: 'cs_test_fixture', object: 'checkout.session', status: 'open', url: checkoutUrl });
    }
    throw new Error(`Unexpected Stripe request ${request.method} ${url.pathname}`);
  }));
  t.after(async () => { await close(supabase); await close(stripe); assert.deepEqual(failures, []); });
  const supabasePort = await listen(supabase), stripePort = await listen(stripe);
  return { sessions, carts, orders, rpcCalls, authCalls, stripeCalls, supabasePort, stripePort };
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
    const body = { mutationId: randomUUID(), revision: 1, cartId: f.carts.get(strangerId).id,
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
    assert.equal(create.params.get('shipping_options[0][shipping_rate]'), 'shr_free');
    assert.equal([...create.params.keys()].some(key => /payment_method_types|discounts|coupon/.test(key)), false);
    const retry = await write('/api/create-checkout-session', body);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).url, checkoutUrl);
    assert.equal(f.orders.length, 1);
    assert.equal(f.stripeCalls.filter(c => c.method === 'POST').length, 1);
    assert.equal(f.stripeCalls.at(-1).path, '/v1/checkout/sessions/cs_test_fixture');
    assert.equal(f.orders[0].status, 'pending'); // Checkout creation is NOT verified payment/fulfillment.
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
    await assert.rejects(pg.query('delete from artwork_versions where id=$1', [versions[0]]), /foreign key/);
    const fk = (await pg.query(`select confdeltype from pg_constraint
      where conrelid='public.fulfillment_assets'::regclass and confrelid='public.artwork_versions'::regclass`)).rows;
    assert.deepEqual(fk, [{ confdeltype: 'r' }]);
  } finally { await pg.close(); }
});