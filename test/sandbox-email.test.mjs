import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import Stripe from 'stripe';
import { PGlite } from '@electric-sql/pglite';
import { handleSandboxEvent, handleSandboxRequest } from '../sandbox-commerce.mjs';
import { sandboxEmailEnabled, runSandboxEmailOnce } from '../sandbox-email.mjs';
import { publicCatalog } from '../catalog.mjs';

const env = { APP_ENV: 'test', APP_URL: 'http://127.0.0.1:4242', STRIPE_SECRET_KEY: ['rk', 'test', 'fixture'].join('_'),
  STRIPE_SANDBOX_TEST_MODE: 'true', SANDBOX_EMAIL_MODE: 'local-sandbox-email', COMMUNICATIONS_MODE: 'sandbox',
  SANDBOX_CONFIRMATION_EMAIL: 'approved@example.invalid', RESEND_TEST_RECIPIENT: 'approved@example.invalid',
  RESEND_API_KEY: 'synthetic-only', RESEND_FROM_EMAIL: 'sender@test.example.invalid', RESEND_DOMAIN_VERIFIED: 'true',
  RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_SANDBOX_RECIPIENTS: 'approved@example.invalid',
  RESEND_NONPRODUCTION_DOMAINS: 'test.example.invalid', RESEND_PRODUCTION_DOMAIN: 'production.example.invalid' };
function environment(t) {
  const original = { ...process.env }, fetch = globalThis.fetch;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  globalThis.fetch = async () => { assert.fail('No Artelo, Resend or other uninjected network permitted'); };
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, original); globalThis.fetch = fetch;
  });
}
function fixture() {
  const receipt = { id: 'cs_test_personalizedEmail', orderId: randomUUID(), owner: randomUUID(), status: 'pending', arteloTest: false,
    createdAt: '2026-12-13T00:00:00.000Z', currency: 'usd', expectedCents: 10400, subtotalCents: 10400, discountCents: 0, shippingCents: 0,
    items: [{ id: randomUUID(), artworkId: randomUUID(), artworkVersionId: randomUUID(), designName: 'Pinned name', productId: 'oil-0',
      petName: 'Synthetic Pet', size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: true, digitalAddonPriceCents: 1500,
      unitPriceCents: 10400, masterStoragePath: 'private/master.png', previewStoragePath: 'private/preview.webp', masterHash: 'a'.repeat(64) }] };
  const metadata = { storefront: 'goodcompany-local-sandbox', goodcompany_order_id: receipt.orderId, no_fulfillment: 'true' };
  const remote = { id: receipt.id, livemode: false, payment_status: 'paid', payment_intent: 'pi_personalizedEmail',
    amount_total: receipt.expectedCents, currency: 'usd', client_reference_id: receipt.orderId, metadata: { ...metadata, owner: receipt.owner },
    customer_details: { email: env.SANDBOX_CONFIRMATION_EMAIL }, total_details: { amount_shipping: 0, amount_tax: 0 } };
  const payment = { id: remote.payment_intent, livemode: false, status: 'succeeded', amount: receipt.expectedCents,
    amount_received: receipt.expectedCents, currency: 'usd', metadata };
  const state = { carts: {}, checkouts: { [receipt.id]: receipt }, events: {} };
  const store = async work => {
    const draft = structuredClone(state); const result = await work(draft);
    Object.assign(state, draft); return result;
  };
  const calls = [], jobs = new Map();
  const client = { async rpc(name, params) {
    calls.push({ name, params: structuredClone(params) }); assert.equal(name, 'communications_record_sandbox');
    let job = jobs.get(params.order_uuid);
    if (!job) { job = { id: randomUUID(), sandbox_order_id: params.order_uuid, order_id: null, kind: 'confirmation',
      livemode: false, template_version: 3, status: 'queued', email_data: params.snapshot }; jobs.set(params.order_uuid, job); }
    return { data: [job] };
  }, from(table) {
    assert.equal(table, 'customer_communication_jobs'); const filters = {};
    const query = { select(fields) { assert.equal(fields, 'status,provider_id'); return query; },
      eq(key, value) { filters[key] = value; return query; }, async maybeSingle() {
        const job = jobs.get(filters.sandbox_order_id);
        assert.equal(filters.id, job.id); assert.equal(filters.livemode, false);
        return { data: { status: job.status, provider_id: job.provider_id || null } };
      } }; return query;
  } };
  const stripe = { checkout: { sessions: { retrieve: async id => { assert.equal(id, remote.id); return structuredClone(remote); } } },
    paymentIntents: { retrieve: async id => { assert.equal(id, payment.id); return structuredClone(payment); } } };
  // Real SDK signature verification over the raw fixture, not an unchecked flag.
  function verified(id = 'evt_personalizedEmail', type = 'checkout.session.completed') {
    const sdk = new Stripe(env.STRIPE_SECRET_KEY), secret = 'whsec_synthetic_only';
    const raw = JSON.stringify({ id, type, livemode: false, data: { object: remote } });
    const header = sdk.webhooks.generateTestHeaderString({ payload: raw, secret });
    return { event: sdk.webhooks.constructEvent(raw, header, secret), proof: {
      signatureVerified: true, rawHash: createHash('sha256').update(raw).digest('hex'), client } };
  }
  return { receipt, remote, payment, state, store, client, stripe, verified, calls, jobs };
}

test('verified personalized sandbox payment enqueues without Artelo; same and different event IDs deduplicate; UI reads provider evidence', async t => {
  environment(t); const f = fixture(); const { event, proof } = f.verified();
  await handleSandboxEvent(event, f.stripe, f.store, proof);
  await handleSandboxEvent(event, f.stripe, f.store, proof);
  const second = f.verified('evt_anotherEmail', 'checkout.session.async_payment_succeeded');
  await handleSandboxEvent(second.event, f.stripe, f.store, second.proof);
  assert.equal(f.jobs.size, 1); assert.equal(f.calls.length, 2); assert.equal(f.state.orders, undefined);
  assert.equal(f.state.checkouts[f.receipt.id].status, 'paid');
  const params = f.calls[0].params;
  assert.equal(params.send_live, false); assert.equal(params.signature_verified, true); assert.equal(params.integration, 'local-sandbox-email');
  assert.equal(params.snapshot.items[0].designName, 'Pinned name'); assert.equal(params.snapshot.items[0].digitalAddonPriceCents, 1500);
  assert.doesNotMatch(JSON.stringify(params), /masterStoragePath|previewStoragePath|masterHash|synthetic-only/);
  const job = f.jobs.get(f.receipt.orderId); job.status = 'delivered'; job.provider_id = randomUUID();
  let result;
  await handleSandboxRequest({ method: 'GET', headers: {} }, {}, new URL(`/api/checkout-session?session_id=${f.receipt.id}`, env.APP_URL), {
    db: null, client: f.client, store: f.store, stripe: f.stripe, guestSession: async () => ({ id: f.receipt.owner }), rateLimit: async () => {},
    sendJson: (_, code, value) => { assert.equal(code, 200); result = value; } });
  assert.equal(result.order.confirmationEmailStatus, 'sent');
  assert.doesNotMatch(JSON.stringify(result), /jobId|provider_id|email_data|signatureVerified/);
  await assert.rejects(handleSandboxEvent(event, f.stripe, f.store, { ...proof, rawHash: 'c'.repeat(64) }), /receipt changed/);
});

test('email-only local storefront requires personalized artwork, pins checkout, and enqueues after real signature verification', async t => {
  environment(t); process.env.STRIPE_WEBHOOK_SECRET = 'whsec_synthetic_only';
  const f = fixture(), item = f.receipt.items[0], photoId = randomUUID();
  const version = { id: item.artworkVersionId, artwork_id: item.artworkId, master_storage_path: 'private/master.png',
    preview_storage_path: 'private/preview.webp', content_hash: 'a'.repeat(64), width_px: 30, height_px: 40 };
  const artwork = { id: item.artworkId, pet_photo_id: photoId, design_id: 'oil-0', generation_status: 'ready',
    preview_storage_path: version.preview_storage_path, print_source: { versionId: version.id, master: version.master_storage_path } };
  const spec = (await publicCatalog(null)).sizes[item.size];
  const rows = { cart_settings: { gallery_three_price_cents: 21900, standard_shipping_cents: 695, free_shipping_threshold_cents: 9900 },
    product_variants: [{ id: randomUUID(), size: item.size, frame: item.frame, price_cents: 8900, currency: 'usd', available: true,
      frame_tier: 'standard', print_width_inches: spec.width, print_height_inches: spec.height, aspect_ratio: spec.aspectRatio,
      orientation: spec.orientation, target_ppi: spec.targetPpi, bleed_inches: spec.bleed, safe_margin_inches: spec.safeMargin }],
    artelo_variant_mappings: [], commerce_bundle_prices: [], commerce_settings: {} };
  const db = { from(table) {
    const data = rows[table] || null;
    const query = { data, select() { return query; }, eq() { return query; },
      single: async () => ({ data: table === 'artwork_versions' ? version : data }), maybeSingle: async () => ({ data }) };
    return query;
  } };
  f.state.checkouts = {}; let response, params;
  f.stripe.checkout.sessions.create = async value => {
    params = structuredClone(value);
    const total = value.line_items.reduce((sum, line) => sum + line.quantity * line.price_data.unit_amount, 0)
      + value.shipping_options[0].shipping_rate_data.fixed_amount.amount;
    Object.assign(f.remote, { metadata: value.metadata, client_reference_id: value.client_reference_id, amount_total: total,
      url: 'https://checkout.stripe.com/c/pay/test', payment_status: 'unpaid' });
    Object.assign(f.payment, { metadata: value.payment_intent_data.metadata, amount: total, amount_received: total });
    return structuredClone(f.remote);
  };
  const dependencies = { store: f.store, db, client: f.client, stripe: f.stripe, guestSession: async () => ({ id: f.receipt.owner }),
    rateLimit: async () => {}, signed: async () => 'https://synthetic.invalid/preview', DESIGN_IDS: new Set(['oil-0']),
    ownedPhoto: async () => ({ id: photoId, pet_id: randomUUID(), thumbnail_storage_path: 'private/photo.webp', validation_status: 'valid' }),
    ownedArtwork: async (_, id) => { assert.equal(id, artwork.id); return artwork; },
    sendJson: (_, code, value) => { assert.equal(code, 200); response = value; } };
  const request = async (pathname, method, body) => {
    await handleSandboxRequest({ method, headers: { origin: env.APP_URL } }, {}, new URL(pathname, env.APP_URL),
      { ...dependencies, readBody: async () => Buffer.from(JSON.stringify(body)) }); return response;
  };
  const mutation = { mutationId: randomUUID(), revision: 0, type: 'add', item: {
    photoId, productId: 'oil-0', artworkId: item.artworkId, artworkVersionId: item.artworkVersionId,
    size: item.size, frame: item.frame, digitalAddon: true, quantity: 1 } };
  artwork.generation_status = 'processing';
  await assert.rejects(request('/api/gallery/cart', 'PUT', mutation), /personalized artwork/);
  artwork.generation_status = 'ready';
  const cart = await request('/api/gallery/cart', 'PUT', mutation);
  assert.equal(cart.items[0].artworkVersionId, version.id);
  await request('/api/create-checkout-session', 'POST', { revision: cart.revision, mutationId: randomUUID() });
  assert.equal(params.customer_email, env.SANDBOX_CONFIRMATION_EMAIL); assert.equal(params.metadata.artelo_test_order, undefined);
  assert.equal(f.state.checkouts[f.remote.id].arteloTest, false);
  assert.equal(f.state.checkouts[f.remote.id].items[0].digitalAddonPriceCents, 1500);
  f.remote.payment_status = 'paid'; const { event, proof } = f.verified('evt_fullStorefrontEmail');
  await handleSandboxEvent(event, f.stripe, f.store, proof);
  assert.equal(f.jobs.size, 1); assert.equal(f.state.orders, undefined);
});

test('signature, retrieved PI amount/currency/mode and session/owner/order bindings fail before any RPC', async t => {
  environment(t);
  const changes = [f => { f.proof.signatureVerified = false; }, f => { f.proof.rawHash = ''; },
    f => { f.remote.id = 'cs_test_wrong'; }, f => { f.remote.livemode = true; }, f => { f.remote.amount_total++; },
    f => { f.remote.currency = 'eur'; }, f => { f.remote.client_reference_id = randomUUID(); },
    f => { f.remote.metadata.owner = randomUUID(); }, f => { f.remote.metadata.goodcompany_order_id = randomUUID(); },
    f => { f.remote.metadata.no_fulfillment = 'false'; }, f => { f.payment.amount++; }, f => { f.payment.amount_received++; },
    f => { f.payment.currency = 'eur'; }, f => { f.payment.livemode = true; }, f => { f.payment.status = 'processing'; },
    f => { f.payment.metadata.goodcompany_order_id = randomUUID(); }, f => { f.payment.metadata.no_fulfillment = 'false'; },
    f => { delete f.payment.amount; }, f => { delete f.receipt.items[0].artworkVersionId; }];
  for (const change of changes) {
    const f = fixture(); Object.assign(f, f.verified()); change(f);
    // Fixtures intentionally retain the signed event while retrieved evidence changes.
    await assert.rejects(handleSandboxEvent(f.event, f.stripe, f.store, f.proof));
    assert.equal(f.calls.length, 0); assert.equal(f.state.checkouts[f.receipt.id].status, 'pending');
  }
});

test('exact test recipient and communications approvals suppress instead of sending; missing client retries', async t => {
  environment(t);
  for (const change of [f => { f.remote.customer_details.email = 'Approved@example.invalid'; },
    () => { process.env.RESEND_TEST_RECIPIENT = 'other@example.invalid'; },
    () => { process.env.RESEND_DOMAIN_VERIFIED = 'false'; }]) {
    Object.assign(process.env, env); const f = fixture(); change(f); const { event, proof } = f.verified();
    await handleSandboxEvent(event, f.stripe, f.store, proof);
    assert.equal(f.calls.length, 0); assert.equal(f.state.checkouts[f.receipt.id].email.status, 'suppressed');
  }
  Object.assign(process.env, env); const f = fixture(); const { event, proof } = f.verified();
  await assert.rejects(handleSandboxEvent(event, f.stripe, f.store, { ...proof, client: undefined }), /client_required/);
  assert.equal(f.state.checkouts[f.receipt.id].status, 'pending'); assert.deepEqual(f.state.events, {});
  const rpc = f.client.rpc; f.client.rpc = async () => ({ error: { message: 'private-customer-storage-error' } });
  await assert.rejects(handleSandboxEvent(event, f.stripe, f.store, proof), /^Error: communications_storage_failed$/);
  f.client.rpc = rpc; await handleSandboxEvent(event, f.stripe, f.store, proof);
  assert.equal(f.jobs.size, 1);
});

test('local opt-in fails closed for hosted/live/unsafe environments; recovery only uses signed paid receipts', async t => {
  environment(t); assert.equal(sandboxEmailEnabled(env), true);
  for (const change of [{ SANDBOX_EMAIL_MODE: '' }, { APP_ENV: 'production' }, { APP_ENV: 'preview' }, { VERCEL_ENV: 'development' },
    { APP_URL: 'https://127.0.0.1' }, { APP_URL: 'http://example.invalid' }, { STRIPE_SECRET_KEY: 'rk_live_fixture' },
    { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture' }, { STRIPE_ALLOW_LIVE_PAYMENTS: 'true' },
    { FULFILLMENT_MODE: 'live' }, { ARTELO_MODE: 'live' }, { PRODUCTION_FULFILLMENT_ENABLED: 'true' },
    { ARTELO_PHYSICAL_QA_APPROVED: 'true' }, { COMMUNICATIONS_MODE: 'production' }]) assert.equal(sandboxEmailEnabled({ ...env, ...change }), false);
  const f = fixture(); f.state.checkouts[f.receipt.id].status = 'paid';
  assert.deepEqual(await runSandboxEmailOnce({ client: f.client, stripe: f.stripe, store: f.store, env }), { idle: true });
  const { event, proof } = f.verified();
  f.state.events[event.id] = { type: event.type, sessionId: f.receipt.id, signatureVerified: true, rawHash: proof.rawHash };
  assert.equal((await runSandboxEmailOnce({ client: f.client, stripe: f.stripe, store: f.store, env })).durable, true);
  assert.deepEqual(await runSandboxEmailOnce({ client: f.client, stripe: f.stripe, store: f.store, env }), { idle: true });
  assert.equal(f.jobs.size, 1); assert.equal(f.state.orders, undefined);
});

async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  const directory = new URL('../supabase/migrations/', import.meta.url);
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && (n <= '202612060019_supplier_lifecycle.sql'
    || ['202612120004_digital_copy_price.sql', '202612130001_transactional_email_templates.sql', '202612130002_sandbox_email_outbox.sql'].includes(n))).sort();
  for (const name of names) await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  return pg;
}

test('real migrations: service-only atomic email RPC, immutable snapshot, job origins and no finance/print/analytics side effects', async t => {
  environment(t); const pg = await boot(); t.after(() => pg.close()); const f = fixture();
  f.receipt.owner = (await pg.query('insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).rows[0].id;
  f.remote.metadata.owner = f.receipt.owner;
  const photo = (await pg.query('select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [f.receipt.owner, randomUUID(), 'Synthetic Pet',
    JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })])).rows[0];
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,generation_status,
    master_storage_path,preview_storage_path,width_px,height_px) values($1,$2,$3,$4,'oil-0','fixture','fixture','ready','fixture/master.png','fixture/preview.webp',3600,4800)`,
  [f.receipt.items[0].artworkId, photo.pet_id, photo.id, f.receipt.owner]);
  await pg.query(`insert into artwork_versions(id,artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px)
    select $1,id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px from artworks where id=$2`,
  [f.receipt.items[0].artworkVersionId, f.receipt.items[0].artworkId]);
  // store() clones: propagate changed fixture identity to persisted state.
  f.state.checkouts[f.receipt.id] = structuredClone(f.receipt);
  const rpcCalls = [];
  let lastRpcError;
  const client = { async rpc(name, params) {
    rpcCalls.push(params); const entries = Object.entries(params);
    await pg.exec('set role service_role');
    try { return { data: (await pg.query(`select * from ${name}(${entries.map(([key], i) => `${key}=>$${i + 1}`).join(',')})`,
      entries.map(([, v]) => v && typeof v === 'object' ? JSON.stringify(v) : v))).rows }; }
    catch (error) { lastRpcError = error; return { error }; } finally { await pg.exec('reset role'); }
  } };
  for (const id of ['evt_dbEmail', 'evt_dbEmail', 'evt_dbEmailAgain']) {
    const { event, proof } = f.verified(id);
    await handleSandboxEvent(event, f.stripe, f.store, { ...proof, client }).catch(error => assert.fail(lastRpcError?.message || error.message));
  }
  assert.equal((await pg.query('select count(*)::int n from sandbox_email_orders')).rows[0].n, 1);
  assert.equal((await pg.query('select count(*)::int n from sandbox_email_events')).rows[0].n, 2);
  const job = (await pg.query('select * from customer_communication_jobs')).rows[0];
  assert.equal(job.order_id, null); assert.equal(job.sandbox_order_id, f.receipt.orderId); assert.equal(job.status, 'queued');
  assert.equal(job.template_version, 3); assert.equal(job.email_data.items[0].designName, 'Pinned name');
  assert.equal((await pg.query('select count(*)::int n from communication_job_versions')).rows[0].n, 1);
  for (const table of ['gallery_orders', 'payments', 'print_fulfillments', 'analytics_delivery_jobs']) {
    assert.equal((await pg.query(`select count(*)::int n from ${table}`)).rows[0].n, 0, table);
  }
  await assert.rejects(pg.query("update sandbox_email_orders set email_data='{}'"), /snapshot_immutable/);
  await assert.rejects(pg.query('delete from sandbox_email_orders'), /snapshot_immutable/);
  await assert.rejects(pg.query("update customer_communication_jobs set email_data='{}'"), /immutable|binding_invalid/);
  await assert.rejects(pg.query('update customer_communication_jobs set sandbox_order_id=null'), /immutable|communication_operations_origin/);
  const params = rpcCalls[0];
  assert.ok((await client.rpc('communications_record_sandbox', { ...params, body_hash: 'd'.repeat(64) })).error);
  assert.ok((await client.rpc('communications_record_sandbox', { ...params, event_id: 'evt_changedSnapshot', snapshot: { ...params.snapshot, totalCents: 1 } })).error);
  for (const override of [{ send_live: true }, { integration: 'live' }, { signature_verified: false }]) {
    assert.ok((await client.rpc('communications_record_sandbox', { ...params, ...override })).error);
  }
  for (const role of ['anon', 'authenticated']) {
    await pg.exec(`set role ${role}`);
    await assert.rejects(pg.query('select * from sandbox_email_orders'), /permission denied/);
    await assert.rejects(pg.query('select communications_record_sandbox(null,null,null,null,null,null,null,null,null,false,true)'), /permission denied/);
    await pg.exec('reset role');
  }
  await pg.exec('set role service_role');
  const claimed = (await pg.query('select * from communications_claim(false)')).rows[0];
  assert.equal(claimed.id, job.id); assert.equal(claimed.sandbox_order_id, f.receipt.orderId);
  await pg.exec('reset role');
});

test('legacy Artelo sender is removed entirely while explicit test manufacturing guards remain', async () => {
  const source = await readFile(new URL('../sandbox-fulfillment.mjs', import.meta.url), 'utf8');
  assert.match(source, /legacy_email_replaced_by_durable_outbox/);
  assert.doesNotMatch(source, /api\.resend\.com|sandboxConfirmation\(|communicationsPolicy|confirmationLink/);
  assert.match(source, /isTestOrder === true && outgoing\.dangerouslySkipDPICheck === false/);
  assert.match(source, /verified\.status === 'Ignored'/);
});