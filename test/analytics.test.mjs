import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { analyticsConfiguration, sanitizeAnalytics, sanitizeAttribution, metaPayload, queueAnalytics, runAnalyticsWorkerOnce } from '../analytics.mjs';
import { handleAnalyticsRequest } from '../analytics-http.mjs';

const env = { APP_ENV: 'test', ANALYTICS_ENABLED: 'true', POSTHOG_ENV: 'test', POSTHOG_PROJECT_KEY: 'phc_fixture', POSTHOG_PRODUCTION_PROJECT_KEY: 'phc_production', POSTHOG_HOST: 'https://us.i.posthog.com',
  META_ENABLED: 'true', META_MARKETING_ENV: 'test', META_TEST_MODE: 'true', META_TEST_ORIGIN: 'http://localhost:4242', META_TEST_PIXEL_ID: '1175821665180808', META_PRODUCTION_PIXEL_ID: '3060207107674664', META_TEST_EVENT_CODE: 'TEST67662', META_CAPI_ENABLED: 'true', META_TEST_ACCESS_TOKEN: 'fixture' };
test('analytics configuration requires environment isolation and cannot leak credentials', () => {
  assert.equal(analyticsConfiguration(env).enabled, true);
  assert.equal(analyticsConfiguration({ ...env, POSTHOG_PROJECT_KEY: 'phc_production' }).enabled, false);
  assert.equal(analyticsConfiguration({ ...env, VERCEL_ENV: 'preview' }).enabled, false);
  assert.equal(analyticsConfiguration({ ...env, META_TEST_PIXEL_ID: env.META_PRODUCTION_PIXEL_ID }).metaEnabled, false);
  assert.equal(JSON.stringify(analyticsConfiguration(env)).includes('ACCESS_TOKEN'), false);
  assert.equal(analyticsConfiguration(env).recordingsEnabled, false);
});
test('payload allowlist rejects private URLs, photographs, addresses, arbitrary metadata and nonfinite money', () => {
  assert.deepEqual(sanitizeAnalytics('product_viewed', { design_id: 'oil-1', email: 'person@example.com', previewUrl: 'https://private/photo', shipping_address: 'private', value: Infinity, frame_finish: '<script>', duration_ms: 42 }).properties,
    { design_id: 'oil-1', duration_ms: 42 });
  assert.equal(sanitizeAnalytics('unknown'), null);
  assert.deepEqual(sanitizeAttribution({ utm_source: 'meta', utm_campaign: 'winter', landing_page: 'https://shop.example/?order=secret&email=x', referrer: 'https://example.com/private?secret=x' }),
    { utm_source: 'meta', utm_campaign: 'winter', landing_page: 'https://shop.example/', referrer: 'https://example.com' });
});
test('Meta matching IDs and stable browser/server event IDs, no personal data', () => {
  const order = randomUUID();
  const row = { event_name: 'purchase', event_id: `purchase:${order}`, order_id: order, created_at: new Date().toISOString(),
    context: { advertising_consent: true, meta_environment: 'test', meta_origin: env.META_TEST_ORIGIN, meta_source_verified: true, fbp: 'fb.1.1796515200000.random', email: 'private@example.com' }, properties: { value: 999, currency: 'eur', quantity: 1, product_ids: ['size-12-oak'] } };
  const payload = metaPayload(row, env, { settled_cents: 8900, currency: 'usd' });
  assert.equal(payload.data[0].event_id, row.event_id);
  assert.equal(payload.data[0].custom_data.value, 89);
  assert.deepEqual(Object.keys(payload.data[0].user_data), ['fbp']);
  assert.equal(metaPayload({ ...row, context: { ...row.context, advertising_consent: false } }, env), null);
});
test('server attribution strips confirmation fragments even when the browser posts the full landing URL', () => {
  const landing_page = 'https://shop.example/?order=private#confirmation=private-bearer-token';
  const safe = sanitizeAttribution({ landing_page });
  assert.deepEqual(safe, { landing_page: 'https://shop.example/' });
  assert.doesNotMatch(JSON.stringify(safe), /confirmation|private|order=/);
});
test('external analytics outages are isolated; partial acknowledgments retain successful provider delivery', async () => {
  assert.equal(await queueAnalytics({ rpc: async () => { throw new Error('down'); } }, randomUUID(), 'gallery_viewed'), false);
  let claimed = false, ack;
  const row = { id: randomUUID(), lease_token: randomUUID(), event_id: randomUUID(), session_id: randomUUID(), event_name: 'product_viewed', created_at: new Date().toISOString(),
    posthog_sent: false, meta_sent: false, context: { visitor_id: randomUUID(), advertising_consent: true, meta_environment: 'test', meta_origin: env.META_TEST_ORIGIN, meta_source_verified: true, fbp: 'fb.1.1796515200000.random' }, properties: { design_id: 'oil-1', photo: 'secret' } };
  const client = { rpc: async (name, args) => {
    if (name === 'analytics_claim') { if (claimed) return { data: [], error: null }; claimed = true; return { data: [row], error: null }; }
    ack = args; return { error: null };
  } };
  const captures = [];
  const result = await runAnalyticsWorkerOnce({ client, env, posthogFactory: () => ({ capture: value => captures.push(value), identify() {}, flush: async () => {}, shutdown: async () => {} }), fetch: async () => { throw new Error('private details'); } });
  assert.equal(result.processed, 1); assert.equal(ack.posthog_done, true); assert.equal(ack.meta_done, false);
  assert.equal(captures[0].properties.photo, undefined);
});
test('browser cannot manufacture payment or authoritative completion events', async () => {
  for (const event of ['purchase','refund','generation_completed','add_to_cart']) {
    await assert.rejects(handleAnalyticsRequest({ method: 'POST', headers: { origin: 'http://localhost:4242' } }, {}, new URL('http://localhost:4242/api/analytics/events'), {
      env, client: {}, guestSession: async () => ({ id: randomUUID() }), rateLimit: async () => {}, readBody: async () => JSON.stringify({ event }), sendJson() {},
    }), /Invalid client event/);
  }
});

test('PostHog resolving flush with an error signal must not acknowledge delivery', async () => {
  let claimed = false, ack, errorHandler;
  const row = { id: randomUUID(), lease_token: randomUUID(), event_id: randomUUID(), session_id: randomUUID(), event_name: 'gallery_viewed', created_at: new Date().toISOString(),
    posthog_sent: false, meta_sent: true, context: { visitor_id: randomUUID(), advertising_consent: false }, properties: {} };
  await runAnalyticsWorkerOnce({ env, client: { rpc: async (name, args) => {
    if (name === 'analytics_claim') { if (claimed) return { data: [] }; claimed = true; return { data: [row] }; }
    ack = args; return {};
  } }, posthogFactory: () => ({ on: (_name, handler) => { errorHandler = handler; }, capture() {},
    flush: async () => { errorHandler(new Error('transport failure')); }, shutdown: async () => {} }) });
  assert.equal(ack.posthog_done, false);
  assert.equal(ack.meta_done, true);
});

test('analytics full migration chain: attribution, authoritative purchase deduplication, consent, RLS and fenced retry', async () => {
  const pg = new PGlite();
  const one = async (sql, args = []) => (await pg.query(sql, args)).rows[0];
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql as $$select null::uuid$$;
      create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    const directory = new URL('../supabase/migrations/', import.meta.url);
    for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql')).sort()) await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    const owner = (await one('insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
    const visitor = randomUUID();
    const context = { visitor_id: visitor, analytics_consent: true, posthog_consent: false, advertising_consent: true, environment: 'test',
      meta_environment: 'production', meta_origin: 'https://thecompanionpiece.com', meta_source_verified: true,
      touch: { utm_source: 'meta', landing_page: 'https://shop.example/' } };
    await pg.query('select analytics_set_context($1,$2)', [owner, JSON.stringify(context)]);
    await pg.query('select analytics_set_context($1,$2)', [owner, JSON.stringify({ ...context, touch: {} })]);
    const ctx = (await one('select analytics_context from guest_sessions where id=$1', [owner])).analytics_context;
    assert.equal(ctx.first_touch.utm_source, 'meta'); assert.equal(ctx.last_non_direct.utm_source, 'meta');
    assert.equal(ctx.posthog_consent, false); assert.equal(ctx.meta_environment, 'production');
    const order = (await one("insert into gallery_orders(session_id,items,status) values($1,'[]','paid') returning id", [owner])).id;
    assert.equal((await one('select context from order_marketing_attribution where order_id=$1', [order])).context.first_touch.utm_source, 'meta');
    assert.equal((await one('select context from order_marketing_attribution where order_id=$1', [order])).context.meta_source_verified, true);
    await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
      values($1,$2,'goodcompany',false,'usd',8900,8900,0,0)`, [order, `pi_${randomUUID()}`]);
    assert.equal((await one("select count(*)::int n from analytics_delivery_jobs where event_name='purchase'")).n, 1);
    await pg.query("select analytics_enqueue($1,'purchase','{}',$2)", [owner, `purchase:${order}`]);
    assert.equal((await one('select count(*)::int n from analytics_delivery_jobs')).n, 1);
    const customer = randomUUID(); await pg.query('insert into auth.users values($1)', [customer]);
    await pg.query('update guest_sessions set customer_id=$2 where id=$1', [owner, customer]);
    await pg.query("select analytics_enqueue($1,'gallery_viewed','{}','guest-claim')", [owner]);
    assert.equal((await one("select context from analytics_delivery_jobs where event_id='guest-claim'")).context.customer_id, customer);
    const claimed = await one("select * from analytics_claim('test')");
    await assert.rejects(pg.query('select analytics_finish($1,$2,true,true)', [claimed.id, randomUUID()]), /lease_lost/);
    await pg.query('select analytics_finish($1,$2,true,true)', [claimed.id, claimed.lease_token]);
    assert.deepEqual((await one('select context,properties,status from analytics_delivery_jobs where id=$1', [claimed.id])), { context: {}, properties: {}, status: 'delivered' });
    await pg.query('select analytics_set_context($1,$2)', [owner, JSON.stringify({ analytics_consent: false, environment: 'test' })]);
    assert.equal((await one("select status from analytics_delivery_jobs where event_id='guest-claim'")).status, 'revoked');
    await pg.query('select analytics_set_context($1,$2)', [owner, JSON.stringify({ ...context, environment: 'production' })]);
    const sandboxOrder = (await one("insert into gallery_orders(session_id,items,status) values($1,'[]','paid') returning id", [owner])).id;
    await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
      values($1,$2,'goodcompany',false,'usd',8900,8900,0,0)`, [sandboxOrder, `pi_${randomUUID()}`]);
    assert.equal((await one('select count(*)::int n from analytics_delivery_jobs where order_id=$1', [sandboxOrder])).n, 0);
    await pg.exec('set role authenticated');
    await assert.rejects(pg.exec('select * from analytics_delivery_jobs'), /permission denied/);
    await assert.rejects(pg.query("select analytics_enqueue($1,'purchase','{}','forged')", [owner]), /permission denied/);
  } finally { await pg.close(); }
});