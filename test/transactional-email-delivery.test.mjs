import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import Stripe from 'stripe';
import sharp from 'sharp';
import { processStripeEvent } from '../commerce.mjs';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';
import { handleCommunicationsWebhook } from '../customer-communications.mjs';
import { emailThumbnailUrl, emailDigitalDownloadUrl, verifyEmailThumbnailToken, handleEmailAssets } from '../email-assets.mjs';
import { confirmationLink, verifyConfirmationToken } from '../order-confirmation.mjs';
import { verifyArteloWebhook, normalizeArteloStatus, supplierTrackingConfiguration } from '../supplier-lifecycle.mjs';
import { integrationAllowed } from '../environment.mjs';

const directory = new URL('../supabase/migrations/', import.meta.url);
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
const json = async (pg, sql, args = []) => (await one(pg, sql, args)).data;
const jobFor = (pg, order, kind) => one(pg,
  'select * from customer_communication_jobs where order_id=$1 and kind=$2', [order, kind]);
const count = async (pg, table, predicate = 'true', args = []) =>
  (await one(pg, `select count(*)::int n from ${table} where ${predicate}`, args)).n;

async function boot() {
  const pg = new PGlite();
  try {
    // The same minimal auth/storage infrastructure as communications-database;
    // pgcrypto is the only unsupported extension, not a replacement SQL function.
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    const names = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
    assert.ok(names.includes('202612130001_transactional_email_templates.sql'));
    assert.ok(names.includes('202612130002_sandbox_email_outbox.sql'));
    assert.ok(names.includes('202612130003_transactional_email_delivery.sql'));
    for (const name of names) await pg.exec((await readFile(new URL(name, directory), 'utf8'))
      .replace(/create extension if not exists pgcrypto;/gi, ''));
    return pg;
  } catch (error) { await pg.close(); throw error; }
}

function clientFor(pg, objects) {
  const calls = [], downloads = [];
  const client = {
    async rpc(name, params = {}) {
      assert.match(name, /^[a-z_]+$/);
      const entries = Object.entries(params);
      for (const [key] of entries) assert.match(key, /^[a-z_]+$/);
      calls.push({ name, params: structuredClone(params) });
      try {
        // PostgREST returns scalar JSON/boolean/UUID for scalar functions, but
        // arrays for SETOF. In particular commerce_receive_webhook is NOT rows.
        const signature = await one(pg, `select p.proretset from pg_proc p
          join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [name]);
        assert.ok(signature, `Missing real RPC ${name}`);
        const invocation = `public.${name}(${entries.map(([key], i) => `${key}=>$${i + 1}`).join(',')})`;
        await pg.exec('set role service_role');
        try {
          const result = await pg.query(signature.proretset ? `select * from ${invocation}` : `select ${invocation} as data`,
            entries.map(([, value]) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value));
          return { data: signature.proretset ? result.rows : result.rows[0].data, error: null };
        } finally { await pg.exec('reset role'); }
      } catch (error) { return { data: null, error }; }
    },
    from(table) {
      assert.match(table, /^[a-z_]+$/);
      let fields = '*';
      const filters = [];
      const query = {
        select(value) { assert.match(value, /^[a-z_,*]+$/); fields = value; return query; },
        eq(key, value) { assert.match(key, /^[a-z_]+$/); filters.push([key, value]); return query; },
        async maybeSingle() {
          try {
            const result = await pg.query(`select ${fields} from public.${table}${filters.length
              ? ` where ${filters.map(([key], i) => `${key}=$${i + 1}`).join(' and ')}` : ''}`, filters.map(([, value]) => value));
            assert.ok(result.rows.length <= 1, 'maybeSingle must not hide ambiguous authority');
            return { data: result.rows[0] || null, error: null };
          } catch (error) { return { data: null, error }; }
        },
      };
      return query;
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'artworks');
      return {
        async download(storagePath) {
          downloads.push(storagePath);
          const stored = await one(pg, "select id from storage.objects where bucket_id='artworks' and name=$1", [storagePath]);
          if (!stored || !objects.has(storagePath)) return { error: { statusCode: 404 } };
          return { data: new Blob([objects.get(storagePath)]) };
        },
        createSignedUrl() { assert.fail('Email capabilities must not expose signed storage URLs'); },
        upload() { assert.fail('No external storage writes'); },
      };
    } },
  };
  return { client, calls, downloads };
}

// Copied/adapted authoritativeCheckout: real seeded catalog, full approved cost
// snapshot, immutable versions, cart mutation, checkout snapshot and binding.
// Two digital purchases (one initially ready) and one physical-only version
// exercise partial confirmation delivery and the outstanding-only fallback.
async function authoritativeCheckout(pg) {
  await pg.exec(await readFile(new URL('../supabase/seed.sql', import.meta.url), 'utf8'));
  await pg.exec(`update commerce_settings set production_approved_at=now(),production_approved_by='fixture',
    shipping_approved_at=now(),shipping_approved_by='fixture',minimum_margin_cents=500,minimum_margin_bps=1000,
    processor_fee_bps=290,processor_fee_fixed_cents=30,fraud_reserve_cents=100,generation_cost_per_version_cents=100,
    print_preparation_per_unit_cents=200,refund_reserve_cents=100,auto_preparation_enabled=false,
    shipping_brackets='[{"minUnits":1,"maxUnits":99,"costCents":900}]';
    update product_variants set supplier_product_id='FIXTURE-' || id;
    insert into artelo_variant_mappings(product_variant_id,supplier_product_id,product_info,
      print_canvas_width_inches,print_canvas_height_inches,frame_outer_width_inches,frame_outer_height_inches,frame_lip_inches,
      verified_at,verification_status,verified_by,verification_evidence_sha256,last_verified_at,verified_until,production_cost_cents,production_cost_currency)
    select id,supplier_product_id,jsonb_build_object('catalogProductId',supplier_product_id,'size',product_size_id,
      'orientation','portrait','frameColor',frame_finish,'paperType','FIXTURE','includeMats',false),
      print_width_inches,print_height_inches,print_width_inches+2,print_height_inches+2,0.25,
      now(),'verified','fixture',repeat('a',64),now(),now()+interval '1 day',1500,'usd' from product_variants;`);
  const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
  const versions = [];
  for (const petName of ['Later digital pet', 'Physical pet', 'Ready digital pet']) {
    const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), petName,
      JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
        mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
    await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
    const art = randomUUID(), master = `${session}/${art}/master.png`, preview = `${session}/${art}/preview.webp`;
    await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
      generation_status,master_storage_path,preview_storage_path,width_px,height_px)
      values($1,$2,$3,$4,'oil-0','fixture','fixture','ready',$5,$6,3600,4800)`, [art, photo.pet_id, photo.id, session, master, preview]);
    const version = await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
      master_storage_path,preview_storage_path,width_px,height_px)
      select id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px
      from artworks where id=$1 returning id`, [art]);
    await pg.query('insert into artwork_version_availability(artwork_version_id,available) values($1,true)', [version.id]);
    await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", [preview, master]);
    versions.push({ id: version.id, master, preview });
  }
  const cart = await json(pg, 'select get_cart($1) data', [session]);
  const changed = await json(pg, 'select mutate_cart($1,$2) data', [session, JSON.stringify({ mutationId: randomUUID(),
    revision: cart.revision, type: 'replace', items: versions.map((v, i) => ({ artworkVersionId: v.id,
      size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: i !== 1 })) })]);
  const order = await json(pg, 'select snapshot_checkout($1,$2) data', [session, JSON.stringify({ mutationId: randomUUID(),
    revision: changed.revision, shippingAddress: { country: 'US', state: 'CA', postalCode: '94107' } })]);
  const sessionId = `cs_test_${order.id.replaceAll('-', '')}`;
  const params = { mode: 'payment', metadata: { orderId: order.id, storefront: 'goodcompanyart' },
    line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: order.total_cents } }],
    shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: order.shipping_cents } } }] };
  await pg.query('select commerce_store_checkout_params($1,$2)', [order.id, JSON.stringify(params)]);
  await pg.query('select commerce_bind_checkout($1,$2,$3)', [order.id, sessionId, JSON.stringify(params)]);
  // Checkout requires both files and SQL retention prevents removing them.
  // Revoke availability after snapshot; a later ready transition drives digital
  // only after SQL also verifies the actual retained master object.
  await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [versions[0].id]);
  return { order, sessionId, versions };
}

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function responseRecorder() {
  return { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
}
async function asset(client, env, url, headers = {}) {
  const response = responseRecorder();
  assert.equal(await handleEmailAssets({ method: 'GET', headers }, response, url, { client, env }), true);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers.location, undefined);
  return response;
}
function assertPayload(payload, job, env, versions) {
  const subject = { confirmation: 'Your order with The Companion Piece is confirmed!', digital: 'Your digital artwork is ready!',
    shipping: 'Your artwork is on its way!', delivery: 'Your artwork has arrived!' }[job.kind];
  assert.deepEqual(Object.keys(payload).sort(), ['from', 'html', 'reply_to', 'subject', 'text', 'to']);
  assert.equal(payload.subject, subject);
  assert.equal(payload.from, `The Companion Piece <${env.RESEND_FROM_EMAIL}>`);
  assert.deepEqual(payload.to, [env.RESEND_TEST_RECIPIENT]);
  assert.equal(payload.reply_to, env.RESEND_REPLY_TO_EMAIL);
  assert.match(payload.html, /<!DOCTYPE html/);
  assert.doesNotMatch(payload.text, /<\/?(?:html|table|div|p)[\s>]/);
  assert.ok(payload.html.includes(subject) && payload.text.toLowerCase().includes(subject.toLowerCase()));
  const included = job.kind === 'digital' ? job.email_data.items.filter(i =>
    i.digitalAddon === true && job.email_data.readyDigitalVersionIds.includes(i.artworkVersionId)) : job.email_data.items;
  for (const body of [payload.html, payload.text]) {
    assert.ok(body.includes(job.email_data.orderNumber));
    assert.ok(body.includes(included[0].designName));
    assert.ok(body.includes('The Companion Piece'));
    assert.doesNotMatch(body, /Goodcompany/);
    assert.match(body, /Natural oak/);
    for (const v of versions) { assert.ok(!body.includes(v.master)); assert.ok(!body.includes(v.preview)); }
    assert.doesNotMatch(body, /supabase|FIXTURE-|production_cost|commerce_cost_snapshot|Bearer |storage\.objects/);
  }
  for (const item of included) {
    const thumbnail = new URL(emailThumbnailUrl(job, item, env));
    assert.ok(payload.html.replaceAll('&amp;', '&').includes(thumbnail.href));
    assert.equal(thumbnail.origin, env.APP_ORIGIN);
    assert.equal(verifyEmailThumbnailToken(job.id, item.artworkVersionId, thumbnail.searchParams.get('expires'),
      thumbnail.searchParams.get('signature'), env), true);
  }
  if (['confirmation', 'digital'].includes(job.kind)) {
    const link = new URL(confirmationLink(job.order_id, job.id, job.created_at, env));
    assert.ok(payload.text.includes(link.href));
    assert.ok(payload.html.replaceAll('&amp;', '&').includes(link.href));
    assert.equal(verifyConfirmationToken(link.hash.slice('#confirmation='.length), job.order_id, env), true);
    for (const item of job.email_data.items) {
      if (job.email_data.readyDigitalVersionIds.includes(item.artworkVersionId)) {
        const download = new URL(emailDigitalDownloadUrl(job, item, env));
        const fragment = new URLSearchParams(download.hash.slice(1));
        assert.equal(download.origin, env.APP_ORIGIN);
        assert.equal(download.searchParams.get('order'), job.order_id);
        assert.deepEqual([...download.searchParams.keys()], ['order']);
        assert.equal(fragment.get('digitalVersion'), item.artworkVersionId);
        assert.equal(verifyConfirmationToken(fragment.get('confirmation'), job.order_id, env), true);
        assert.ok(payload.text.includes(download.href));
        assert.ok(payload.html.replaceAll('&amp;', '&').includes(download.href));
      } else {
        assert.ok(!payload.text.includes(`digitalVersion=${item.artworkVersionId}`));
        assert.ok(!payload.html.includes(`digitalVersion=${item.artworkVersionId}`));
      }
    }
  }
}

test('hermetic Stripe sandbox settlement → SQL → v4 partial confirmation, outstanding digital, shipping and delivery', async t => {
  // Every secret is generated locally; no .env value or real account is used.
  const env = { APP_ENV: 'test', SUPABASE_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', APP_ORIGIN: 'https://app.example.test',
    STRIPE_SECRET_KEY: `rk_test_${randomBytes(16).toString('hex')}`, STRIPE_WEBHOOK_SECRET: `whsec_${randomBytes(24).toString('hex')}`,
    STRIPE_INTEGRATION_KEY: 'hermetic-stripe-sandbox', COMMERCE_REVIEW_THRESHOLD_CENTS: '1000000', STRIPE_ALLOW_LIVE_PAYMENTS: 'false',
    RESEND_API_KEY: 'hermetic-not-an-api-key', RESEND_FROM_EMAIL: 'orders@sandbox.example.test',
    RESEND_REPLY_TO_EMAIL: 'support@sandbox.example.test', COMMERCE_SUPPORT_EMAIL: 'support@sandbox.example.test',
    RESEND_DOMAIN_VERIFIED: 'true', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
    RESEND_TEST_RECIPIENT: 'verified@example.test', RESEND_SANDBOX_RECIPIENTS: 'verified@example.test',
    RESEND_NONPRODUCTION_DOMAINS: 'sandbox.example.test', RESEND_PRODUCTION_DOMAIN: 'goodcompany.example.test',
    RESEND_WEBHOOK_SECRET: `whsec_${randomBytes(32).toString('base64')}`, SESSION_HMAC_SECRET: randomBytes(32).toString('hex'),
    FULFILLMENT_MODE: 'off', PRODUCTION_FULFILLMENT_ENABLED: 'false', ARTELO_MODE: 'mock',
    ARTELO_STATUS_SYNC_ENABLED: 'false', ARTELO_INTEGRATION_ID: 'hermetic-artelo', ARTELO_WEBHOOK_SECRET: randomBytes(32).toString('hex') };
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected real network request'));
  const pg = await boot();
  try {
    const f = await authoritativeCheckout(pg);
    const objects = new Map();
    const png = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#dd2233' } }).png().toBuffer();
    for (const v of f.versions) objects.set(v.preview, png);
    objects.set(f.versions[1].master, png);
    objects.set(f.versions[2].master, png);
    const { client, calls, downloads } = clientFor(pg, objects);
    const stripe = new Stripe(env.STRIPE_SECRET_KEY);
    const retrieved = freeze({ id: f.sessionId, object: 'checkout.session', livemode: false, mode: 'payment', status: 'complete',
      metadata: { storefront: 'goodcompanyart', orderId: f.order.id }, payment_status: 'paid', currency: 'usd',
      amount_subtotal: f.order.total_cents, amount_total: f.order.total_cents + f.order.shipping_cents + 800,
      total_details: { amount_shipping: f.order.shipping_cents, amount_tax: 800, amount_discount: 0 },
      customer_details: { email: env.RESEND_TEST_RECIPIENT }, collected_information: { shipping_details: { name: 'Fixture Buyer',
        address: { country: 'US', state: 'CA', postal_code: '94107', line1: '1 Test St', line2: null, city: 'San Francisco' } } },
      payment_intent: { id: `pi_${f.order.id.replaceAll('-', '')}`, object: 'payment_intent', livemode: false, status: 'succeeded',
        currency: 'usd', amount: f.order.total_cents + f.order.shipping_cents + 800,
        amount_received: f.order.total_cents + f.order.shipping_cents + 800,
        latest_charge: { id: `ch_${randomBytes(12).toString('hex')}`, object: 'charge', livemode: false, paid: true,
          status: 'succeeded', review: null, outcome: { risk_level: 'normal', type: 'authorized' } } } });
    let retrievals = 0;
    t.mock.method(stripe.checkout.sessions, 'retrieve', async (id, params) => {
      assert.equal(id, f.sessionId);
      assert.deepEqual(params, { expand: ['payment_intent.latest_charge'] });
      retrievals++;
      return retrieved;
    });
    function signedStripe(id, type = 'checkout.session.completed') {
      // Event body intentionally lacks payment/contact authority: retrieve wins.
      const raw = Buffer.from(JSON.stringify({ id, object: 'event', type, livemode: false,
        data: { object: { id: f.sessionId, metadata: { orderId: randomUUID() }, customer_email: 'untrusted@example.test' } } }));
      const signature = stripe.webhooks.generateTestHeaderString({ payload: raw.toString(), secret: env.STRIPE_WEBHOOK_SECRET });
      return { raw, signature };
    }
    async function process(signed) {
      const event = stripe.webhooks.constructEvent(signed.raw, signed.signature, env.STRIPE_WEBHOOK_SECRET);
      return processStripeEvent(client, stripe, event, signed.raw, env);
    }
    const firstEvent = signedStripe('evt_hermetic_checkout');
    const requests = [], providerIds = new Map();
    const resend = async (url, request) => {
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.authorization, `Bearer ${env.RESEND_API_KEY}`);
      assert.equal(request.headers['content-type'], 'application/json');
      assert.ok(request.signal instanceof AbortSignal);
      const key = request.headers['idempotency-key'];
      assert.ok(key);
      const record = freeze({ key, body: request.body, payload: JSON.parse(request.body) });
      requests.push(record);
      if (requests.length === 1) return { ok: false, status: 429 };
      if (!providerIds.has(key)) providerIds.set(key, randomUUID());
      return { ok: true, status: 200, json: async () => ({ id: providerIds.get(key) }) };
    };
    const worker = maxJobs => runCommunicationsWorkerOnce({ client, env, fetch: resend, maxJobs });
    function delivery(providerId, id) {
      const stamp = String(Math.floor(Date.now() / 1000));
      const raw = Buffer.from(JSON.stringify({ type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: providerId } }));
      const signature = createHmac('sha256', Buffer.from(env.RESEND_WEBHOOK_SECRET.slice(6), 'base64'))
        .update(`${id}.${stamp}.`).update(raw).digest('base64');
      return { raw, headers: { 'svix-id': id, 'svix-timestamp': stamp, 'svix-signature': `v1,${signature}` } };
    }
    async function receiveDelivery(receipt, headers = receipt.headers, raw = receipt.raw) {
      const response = {};
      assert.equal(await handleCommunicationsWebhook({ method: 'POST', headers }, response,
        new URL('/api/resend/webhook', env.APP_ORIGIN), { client, env, readBody: async () => raw,
          sendJson: (res, status, body) => Object.assign(res, { status, body }) }), true);
      return response;
    }

    await t.test('verified raw Stripe event uses retrieved succeeded charge and actual settlement SQL', async () => {
      assert.throws(() => stripe.webhooks.constructEvent(Buffer.concat([firstEvent.raw, Buffer.from(' ')]),
        firstEvent.signature, env.STRIPE_WEBHOOK_SECRET), /signature/i);
      assert.equal(await count(pg, 'payments'), 0);
      assert.deepEqual(await process(firstEvent), { received: true });
      assert.equal(retrievals, 1);
      const payment = await one(pg, 'select * from payments where order_id=$1', [f.order.id]);
      assert.equal(payment.payment_intent_id, retrieved.payment_intent.id);
      assert.equal(payment.status, 'paid');
      assert.equal(payment.livemode, false);
      assert.equal(payment.integration_key, env.STRIPE_INTEGRATION_KEY);
      assert.equal(payment.settled_cents, retrieved.amount_total);
      assert.equal(payment.merchandise_cents, retrieved.amount_subtotal);
      assert.equal(payment.shipping_cents, retrieved.total_details.amount_shipping);
      assert.equal(payment.tax_cents, 800);
      const checkout = await one(pg, 'select * from checkout_sessions where order_id=$1', [f.order.id]);
      assert.equal(checkout.payment_status, 'paid');
      assert.equal(checkout.risk_hold, false, 'accurate expanded latest_charge avoids a fabricated Radar hold');
      assert.equal(checkout.shipping_review, false);
      assert.ok(checkout.commerce_cost_snapshot.marginCents > 500);
      const receipt = await one(pg, "select * from webhook_events where provider='stripe'");
      assert.equal(receipt.status, 'processed');
      assert.equal(receipt.payload_sha256, createHash('sha256').update(firstEvent.raw).digest('hex'));
      const confirmation = await jobFor(pg, f.order.id, 'confirmation');
      assert.equal(confirmation.template_version, 4);
      assert.equal(confirmation.recipient, env.RESEND_TEST_RECIPIENT);
      assert.equal(confirmation.status, 'queued');
      assert.equal(confirmation.email_data.items.length, 3);
      assert.equal(confirmation.email_data.items.filter(i => i.digitalAddon === true).length, 2);
      assert.equal(confirmation.email_data.items.find(i => i.digitalAddon).digitalAddonPriceCents, 1500);
      assert.deepEqual((await pg.query('select artwork_version_id from communication_job_versions where job_id=$1', [confirmation.id]))
        .rows.map(v => v.artwork_version_id).sort(), f.versions.map(v => v.id).sort());
      assert.equal(await count(pg, 'customer_communication_jobs'), 1, 'digital fallback cannot queue before confirmation acceptance');
      await pg.query('select communications_enqueue_digital($1)', [f.order.id]);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='digital'"), 0);
      assert.equal(await count(pg, 'sandbox_email_orders'), 0, 'full commerce, not email-only settlement shortcut');
      assert.equal(integrationAllowed('fulfillment', env), false);
      assert.equal(supplierTrackingConfiguration(env).enabled, false);
      const fulfillment = await one(pg, 'select * from print_fulfillments where order_id=$1', [f.order.id]);
      assert.equal(fulfillment.supplier_order_id, null);
      assert.equal(fulfillment.submission_started, false);
    });

    await t.test('v4 confirmation includes only ready digital links; 429 freezes body/key and acceptance is not delivery', async () => {
      assert.deepEqual(await worker(1), { disabled: false, processed: 1 });
      const retry = await jobFor(pg, f.order.id, 'confirmation');
      assert.equal(retry.status, 'retry');
      assert.equal(retry.failure_code, 'resend_http_429');
      assert.equal(retry.attempt_count, 1);
      assert.equal(retry.provider_id, null);
      assert.equal(retry.accepted_at, null);
      assert.equal(retry.delivered_at, null);
      assert.ok(retry.next_attempt_at > retry.first_attempt_at);
      assert.deepEqual(retry.request_payload, requests[0].payload);
      assert.deepEqual(retry.email_data.readyDigitalVersionIds, [f.versions[2].id]);
      assert.deepEqual((await pg.query('select version_id,channel,status from communication_digital_deliveries where job_id=$1', [retry.id])).rows,
        [{ version_id: f.versions[2].id, channel: 'confirmation', status: 'pending' }]);
      assertPayload(requests[0].payload, retry, env, f.versions);
      const format = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
      for (const [label, cents] of [['Subtotal', f.order.subtotal_cents], ['Shipping', f.order.shipping_cents],
        ...(f.order.discount_cents > 0 ? [['Discounts', -f.order.discount_cents]] : []), ['Tax', 800], ['Total paid', retrieved.amount_total]]) {
        for (const body of [retry.request_payload.text, retry.request_payload.html]) {
          assert.ok(body.includes(label));
          assert.ok(body.includes(format(cents)));
        }
      }
      for (const body of [retry.request_payload.html, retry.request_payload.text]) {
        if (!f.order.discount_cents) assert.doesNotMatch(body, /Discounts/);
        for (const value of ['Shipping address', 'Fixture Buyer', '1 Test St', 'San Francisco, CA 94107']) assert.ok(body.toLowerCase().includes(value.toLowerCase()), value);
      }
      await assert.rejects(pg.query("update customer_communication_jobs set request_payload='{}' where id=$1", [retry.id]), /communications_identity_immutable/);
      await assert.rejects(pg.query("update customer_communication_jobs set email_data='{}' where id=$1", [retry.id]), /communications_identity_immutable/);
      await assert.rejects(pg.query('update customer_communication_jobs set provider_request_key=$2 where id=$1', [retry.id, randomUUID()]), /communications_identity_immutable/);
      await pg.exec("update designs set name='Changed after first render' where id='oil-0'");
      await pg.query('update customer_communication_jobs set next_attempt_at=now() where id=$1', [retry.id]);
      assert.deepEqual(await worker(1), { disabled: false, processed: 1 });
      assert.equal(requests[1].key, requests[0].key);
      assert.equal(requests[1].body, requests[0].body, 'byte-for-byte frozen request, not a re-render');
      const accepted = await jobFor(pg, f.order.id, 'confirmation');
      assert.equal(accepted.status, 'accepted');
      assert.equal(accepted.provider_id, providerIds.get(requests[0].key));
      assert.equal(accepted.attempt_count, 2);
      assert.ok(accepted.accepted_at);
      assert.equal(accepted.delivered_at, null);
      assert.equal(accepted.first_attempt_at.getTime(), retry.first_attempt_at.getTime());
      assert.deepEqual(accepted.email_data, retry.email_data);
      assert.deepEqual(accepted.request_payload, retry.request_payload);
      assert.equal(await count(pg, 'communication_digital_deliveries', "channel='confirmation' and status='accepted'"), 1);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='digital'"), 0, 'already included ready artwork does not get redundant mail');
      assert.equal((await worker(5)).processed, 0);
      await pg.exec("update designs set name='Oil 1' where id='oil-0'");
    });

    await t.test('authenticated Resend handler persists delivery; forged/missing/stale/tampered receipts cannot write; replay dedups', async () => {
      const accepted = await jobFor(pg, f.order.id, 'confirmation');
      const receipt = delivery(accepted.provider_id, 'msg_confirmation_delivery');
      for (const headers of [{}, { ...receipt.headers, 'svix-signature': `v1,${Buffer.alloc(32).toString('base64')}` },
        { ...receipt.headers, 'svix-timestamp': '1' }]) assert.equal((await receiveDelivery(receipt, headers)).status, 400);
      assert.equal((await receiveDelivery(receipt, receipt.headers, Buffer.concat([receipt.raw, Buffer.from(' ')]))).status, 400);
      assert.equal(await count(pg, 'communication_webhook_events'), 0);
      assert.equal((await jobFor(pg, f.order.id, 'confirmation')).status, 'accepted');
      assert.deepEqual(await receiveDelivery(receipt), { status: 200, body: { received: true } });
      const delivered = await jobFor(pg, f.order.id, 'confirmation');
      assert.equal(delivered.status, 'delivered');
      assert.ok(delivered.delivered_at >= delivered.accepted_at);
      const saved = await one(pg, 'select * from communication_webhook_events');
      assert.equal(saved.provider_id, accepted.provider_id);
      assert.equal(saved.kind, 'email.delivered');
      assert.equal(saved.body_hash, createHash('sha256').update(receipt.raw).digest('hex'));
      assert.equal((await receiveDelivery(receipt)).status, 200);
      assert.equal(await count(pg, 'communication_webhook_events'), 1);
      const replayed = await jobFor(pg, f.order.id, 'confirmation');
      assert.equal(replayed.delivered_at.getTime(), delivered.delivered_at.getTime());
      assert.equal(replayed.accepted_at.getTime(), accepted.accepted_at.getTime());
      assert.deepEqual(await process(firstEvent), { received: true });
      assert.deepEqual(await process(signedStripe('evt_hermetic_duplicate_payment', 'checkout.session.async_payment_succeeded')), { received: true });
      assert.equal(await count(pg, 'payments'), 1);
      assert.equal(await count(pg, 'webhook_events', "provider='stripe'"), 2);
      assert.equal(await count(pg, 'customer_communication_jobs'), 1);
      assert.equal(await count(pg, 'order_email_outbox'), 1);
      assert.equal(await count(pg, 'analytics_events', "event_name='checkout_completed'"), 1);
      assert.equal((await worker(5)).processed, 0);
      assert.equal(requests.length, 2);
    });

    await t.test('actual purchased-master storage readiness queues digital once; capabilities serve thumbnails and protected bytes', async () => {
      assert.equal(await json(pg, 'select communications_digital_ready($1) data', [f.order.id]), false);
      // Retained files alone and another bucket cannot override revoked readiness.
      await pg.query("insert into storage.objects(bucket_id,name) values('wrong-bucket',$1)", [f.versions[0].master]);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='digital'"), 0);
      objects.set(f.versions[0].master, png);
      assert.equal(await count(pg, 'storage.objects', "bucket_id='artworks' and name=$1", [f.versions[0].master]), 1);
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [f.versions[0].id]);
      assert.equal(await json(pg, 'select communications_digital_ready($1) data', [f.order.id]), true);
      const digital = await jobFor(pg, f.order.id, 'digital');
      assert.equal(digital.template_version, 4);
      assert.match(digital.source_key, new RegExp(`^digital:${f.order.id}:[a-f0-9-]{36}$`));
      assert.deepEqual((await pg.query('select artwork_version_id from communication_job_versions where job_id=$1 order by artwork_version_id', [digital.id])).rows,
        f.versions.map(v => v.id).sort().map(id => ({ artwork_version_id: id })),
        'retained authority includes the full snapshot; renderer filters the reserved items');
      assert.deepEqual(await worker(5), { disabled: false, processed: 1 });
      const sent = await jobFor(pg, f.order.id, 'digital');
      assert.equal(sent.status, 'accepted');
      assert.deepEqual(sent.email_data.readyDigitalVersionIds, [f.versions[0].id]);
      assertPayload(requests[2].payload, sent, env, f.versions);
      assert.ok(requests[2].payload.html.includes(emailThumbnailUrl(sent, { artworkVersionId: f.versions[0].id }, env).replaceAll('&', '&amp;')));
      assert.ok(!requests[2].payload.html.includes(`/api/email-artwork/${sent.id}/${f.versions[1].id}`));
      assert.ok(!requests[2].payload.html.includes(`/api/email-artwork/${sent.id}/${f.versions[2].id}`));
      assert.equal(await count(pg, 'communication_digital_deliveries', "channel='digital' and status='accepted'"), 1);
      assert.notEqual(requests[2].key, requests[0].key);
      const thumbnailUrl = new URL(emailThumbnailUrl(sent, { artworkVersionId: f.versions[0].id }, env));
      const thumbnail = await asset(client, env, thumbnailUrl);
      assert.equal(thumbnail.status, 200);
      assert.equal(thumbnail.headers['content-type'], 'image/jpeg');
      const metadata = await sharp(thumbnail.body).metadata();
      assert.equal(metadata.width, 320);
      assert.equal(metadata.height, 400);
      const bad = new URL(thumbnailUrl); bad.searchParams.set('signature', 'x'.repeat(43));
      const before = downloads.length;
      assert.equal((await asset(client, env, bad)).status, 404);
      assert.equal(downloads.length, before, 'forged thumbnail cannot reach storage');
      const link = new URL(confirmationLink(f.order.id, sent.id, sent.created_at, env));
      const token = link.hash.slice('#confirmation='.length);
      const digitalUrl = new URL(`/api/orders/${f.order.id}/digital/${f.versions[0].id}`, env.APP_ORIGIN);
      assert.equal((await asset(client, env, digitalUrl)).status, 404);
      const beforeUnauthorized = downloads.length;
      assert.equal((await asset(client, env, digitalUrl, { 'x-order-confirmation-token': 'forged' })).status, 404);
      const wrongOrder = new URL(`/api/orders/${randomUUID()}/digital/${f.versions[0].id}`, env.APP_ORIGIN);
      assert.equal((await asset(client, env, wrongOrder, { 'x-order-confirmation-token': token })).status, 404);
      assert.equal(downloads.length, beforeUnauthorized, 'invalid or cross-order credentials cannot reach storage');
      const file = await asset(client, env, digitalUrl, { 'x-order-confirmation-token': token });
      assert.equal(file.status, 200);
      assert.equal(file.headers['content-type'], 'image/png');
      assert.equal(file.headers['content-disposition'], 'attachment; filename="Companion Piece.png"');
      assert.deepEqual(file.body, png);
      const physical = new URL(`/api/orders/${f.order.id}/digital/${f.versions[1].id}`, env.APP_ORIGIN);
      assert.equal((await asset(client, env, physical, { 'x-order-confirmation-token': token })).status, 404);
      const receipt = delivery(sent.provider_id, 'msg_digital_delivery');
      assert.equal((await receiveDelivery(receipt)).status, 200);
      assert.equal((await receiveDelivery(receipt)).status, 200);
      await pg.query('select communications_enqueue_digital($1)', [f.order.id]);
      await pg.query('update storage.objects set updated_at=now() where name=$1', [f.versions[0].master]);
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [f.versions[0].id]);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='digital'"), 1);
      assert.equal((await worker(5)).processed, 0);
      assert.equal(requests.length, 3);
      assert.equal((await jobFor(pg, f.order.id, 'digital')).status, 'delivered');
      assert.equal(await count(pg, 'communication_digital_deliveries', "status='delivered'"), 2);
    });

    await t.test('HMAC supplier receipt → bound SQL poll/finish with tracking → shipping v4, without manufacturing', async () => {
      const supplierId = randomUUID();
      // Fixture binding only, not supplier submission. The HTTP Artelo handler is
      // intentionally production-only; exercise its verifier + service RPCs in
      // sandbox rather than falsely enabling a production handler for live=false.
      await pg.query(`update print_fulfillments set supplier_order_id=$2,supplier_integration=$3 where order_id=$1`,
        [f.order.id, supplierId, env.ARTELO_INTEGRATION_ID]);
      const raw = Buffer.from(JSON.stringify({ orderId: supplierId, status: 'Shipped' }));
      const headers = { 'x-artelo-webhook-id': 'hermetic_shipping_event',
        'x-artelo-signature': createHmac('sha256', env.ARTELO_WEBHOOK_SECRET).update(raw).digest('hex') };
      assert.throws(() => verifyArteloWebhook(Buffer.concat([raw, Buffer.from(' ')]), headers, env.ARTELO_WEBHOOK_SECRET), /signature/);
      assert.equal(await count(pg, 'webhook_events', "provider='artelo'"), 0);
      const verified = verifyArteloWebhook(raw, headers, env.ARTELO_WEBHOOK_SECRET);
      const receive = async () => {
        const result = await client.rpc('supplier_receive_event', { integration: env.ARTELO_INTEGRATION_ID, live: false,
          event_id: verified.eventId, supplier_id: verified.supplierOrderId, event_status: verified.status, body_hash: verified.hash });
        assert.equal(result.error, null);
      };
      await receive();
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='shipping'"), 0, 'webhook is a hint, not delivery evidence');
      const claimed = await client.rpc('supplier_claim_status', { integration: env.ARTELO_INTEGRATION_ID, live: false, batch_size: 1 });
      assert.equal(claimed.error, null);
      assert.equal(claimed.data.length, 1, 'scalar JSON RPC must return the claim array itself');
      const claim = claimed.data[0];
      assert.equal(claim.orderId, f.order.id);
      assert.equal(claim.supplierOrderId, supplierId);
      const snapshot = normalizeArteloStatus({ id: supplierId, orderId: f.order.id, status: 'Shipped',
        productionStatus: 'Production Complete', shippingStatus: 'In Transit', privateRawBody: 'must-not-leak',
        shipments: [{ carrierCode: 'USPS', trackingNumber: 'TRACK-HERMETIC-1', trackingUrl: 'https://tools.usps.com/TrackConfirmAction?tLabels=TRACK-HERMETIC-1' }] },
      { ...claim, integration: env.ARTELO_INTEGRATION_ID });
      const finish = await client.rpc('supplier_finish_status', { order_uuid: claim.orderId, token: claim.token,
        integration: env.ARTELO_INTEGRATION_ID, live: false, observed_at: new Date().toISOString(), result: snapshot, failed: false });
      assert.equal(finish.error, null);
      const shipping = await jobFor(pg, f.order.id, 'shipping');
      assert.equal(shipping.template_version, 4);
      assert.equal(shipping.source_key, `fulfillment:${f.order.id}:shipping`);
      assert.deepEqual(shipping.email_data.shipments, snapshot.shipments.map(({ carrier, trackingNumber, trackingUrl }) => ({ carrier, trackingNumber, trackingUrl })));
      assert.deepEqual(await worker(5), { disabled: false, processed: 1 });
      const sent = await jobFor(pg, f.order.id, 'shipping');
      assert.equal(sent.status, 'accepted');
      assertPayload(requests[3].payload, sent, env, f.versions);
      for (const body of [requests[3].payload.html, requests[3].payload.text]) {
        assert.ok(body.includes('USPS'));
        assert.ok(body.includes('TRACK-HERMETIC-1'));
        assert.ok(body.includes(snapshot.shipments[0].trackingUrl));
        assert.ok(body.includes('Track your order'));
        assert.doesNotMatch(body, /must-not-leak|privateRawBody/);
        assert.ok(!body.includes(supplierId));
      }
      const receipt = delivery(sent.provider_id, 'msg_shipping_delivery');
      assert.equal((await receiveDelivery(receipt)).status, 200);
      assert.equal((await receiveDelivery(receipt)).status, 200);
      await receive();
      // Another authenticated read of identical evidence must not queue mail.
      await pg.query('update supplier_order_progress set next_poll_at=now() where order_id=$1', [f.order.id]);
      const again = await client.rpc('supplier_claim_status', { integration: env.ARTELO_INTEGRATION_ID, live: false, batch_size: 1 });
      assert.equal(again.error, null);
      assert.equal(again.data.length, 1);
      const finished = await client.rpc('supplier_finish_status', { order_uuid: f.order.id, token: again.data[0].token,
        integration: env.ARTELO_INTEGRATION_ID, live: false, observed_at: new Date().toISOString(), result: snapshot, failed: false });
      assert.equal(finished.error, null);
      assert.equal(await count(pg, 'shipments'), 1);
      assert.equal(await count(pg, 'webhook_events', "provider='artelo'"), 1);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='shipping'"), 1);
      assert.equal((await jobFor(pg, f.order.id, 'shipping')).status, 'delivered');
      assert.equal(integrationAllowed('fulfillment', env), false);
      assert.equal((await one(pg, 'select submission_started from print_fulfillments where order_id=$1', [f.order.id])).submission_started, false);
    });

    await t.test('checked supplier delivery queues the fourth branded template once', async () => {
      const fulfillment = await one(pg, 'select * from print_fulfillments where order_id=$1', [f.order.id]);
      await pg.query('update supplier_order_progress set next_poll_at=now() where order_id=$1', [f.order.id]);
      const claimed = await client.rpc('supplier_claim_status', { integration: env.ARTELO_INTEGRATION_ID, live: false, batch_size: 1 });
      assert.equal(claimed.error, null);
      assert.equal(claimed.data.length, 1);
      const snapshot = normalizeArteloStatus({ id: fulfillment.supplier_order_id, orderId: f.order.id, status: 'Delivered',
        productionStatus: 'Production Complete', shippingStatus: 'Delivered', shipments: [{ carrierCode: 'USPS',
          trackingNumber: 'TRACK-HERMETIC-1', trackingUrl: 'https://tools.usps.com/TrackConfirmAction?tLabels=TRACK-HERMETIC-1' }] },
      { ...claimed.data[0], integration: env.ARTELO_INTEGRATION_ID });
      const finished = await client.rpc('supplier_finish_status', { order_uuid: f.order.id, token: claimed.data[0].token,
        integration: env.ARTELO_INTEGRATION_ID, live: false, observed_at: new Date().toISOString(), result: snapshot, failed: false });
      assert.equal(finished.error, null);
      const queued = await jobFor(pg, f.order.id, 'delivery');
      assert.equal(queued.template_version, 4);
      assert.equal(queued.status, 'queued');
      assert.deepEqual(await worker(5), { disabled: false, processed: 1 });
      const sent = await jobFor(pg, f.order.id, 'delivery');
      assertPayload(requests[4].payload, sent, env, f.versions);
      for (const body of [requests[4].payload.html, requests[4].payload.text]) {
        assert.ok(body.includes('https://tools.usps.com/TrackConfirmAction?tLabels=TRACK-HERMETIC-1'));
        assert.ok(body.includes('View delivery details'));
        assert.doesNotMatch(body, /Sandbox test only|preview only/);
      }
      assert.equal((await receiveDelivery(delivery(sent.provider_id, 'msg_arrival_delivery'))).status, 200);
      await pg.query('select communications_enqueue($1,$2,$3)', [f.order.id, 'delivery', queued.source_key]);
      assert.equal(await count(pg, 'customer_communication_jobs', "kind='delivery'"), 1);
    });

    await t.test('final replays preserve four delivered jobs and exactly four accepted provider requests', async () => {
      assert.deepEqual(await process(firstEvent), { received: true });
      assert.deepEqual(await process(signedStripe('evt_hermetic_final_payment_replay')), { received: true });
      assert.equal((await worker(10)).processed, 0);
      assert.equal(requests.length, 5, 'one 429 plus four successful requests');
      assert.equal(providerIds.size, 4);
      assert.equal(await count(pg, 'payments'), 1);
      assert.equal(await count(pg, 'customer_communication_jobs'), 4);
      assert.equal(await count(pg, 'customer_communication_jobs', "status='delivered' and livemode=false and template_version=4"), 4);
      assert.equal(await count(pg, 'communication_webhook_events'), 4);
      assert.equal(await count(pg, 'sandbox_email_events'), 0);
      assert.ok(calls.some(c => c.name === 'commerce_receive_webhook'));
      assert.ok(calls.some(c => c.name === 'commerce_process_webhook' && typeof c.params.event_uuid === 'string'));
      assert.ok(calls.some(c => c.name === 'communications_prepare_transactional'));
      assert.equal(calls.filter(c => c.name === 'communications_begin_send').length, 5);
      assert.ok(calls.some(c => c.name === 'communications_receive_event'));
      assert.ok(calls.some(c => c.name === 'supplier_finish_status'));
      for (const c of calls) assert.notEqual(c.params.live ?? c.params.send_live, true);
    });
  } finally { await pg.close(); }
});