import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { analyticsConfiguration, metaPayload, runAnalyticsWorkerOnce, verifiedMetaPurchase } from '../analytics.mjs';
import { metaConfiguration, publicMetaUrl } from '../meta-policy.mjs';
import { browserMetaAllowed, browserPrivacyOptOut, clearMetaIdentifiers, metaIdentifierKeys, startMetaPixel, suspendMetaPixel, trackMetaBrowser, watchMetaNavigation } from '../meta-browser.mjs';
import { handleAnalyticsRequest } from '../analytics-http.mjs';
import { handleAnalyticsScheduler } from '../analytics-scheduler.mjs';

const env = { APP_ENV: 'development', SUPABASE_ENV: 'development', VERCEL_ENV: 'production',
  ANALYTICS_ENABLED: 'false', META_ENABLED: 'true', META_MARKETING_ENV: 'production',
  META_PUBLIC_ORIGIN: 'https://thecompanionpiece.com', META_PRODUCTION_PIXEL_ID: '3060207107674664',
  META_TEST_PIXEL_ID: '1175821665180808', META_CAPI_ENABLED: 'true', META_PRODUCTION_ACCESS_TOKEN: 'synthetic-production',
  META_TEST_ACCESS_TOKEN: 'synthetic-test', META_TEST_EVENT_CODE: 'TEST67662', META_TEST_MODE: 'true',
  META_TEST_ORIGIN: 'http://localhost:4242', APP_URL: 'https://thecompanionpiece.com' };
const context = { analytics_consent: true, posthog_consent: false, advertising_consent: true,
  meta_environment: 'production', meta_origin: env.META_PUBLIC_ORIGIN, meta_source_verified: true,
  fbp: 'fb.1.1796515200000.synthetic', fbc: 'fb.1.1796515200000.opaqueClickIdentifier' };
function fixture() {
  const order = randomUUID(), session = randomUUID();
  const row = { id: randomUUID(), lease_token: randomUUID(), event_id: `purchase:${order}`, order_id: order,
    session_id: session, event_name: 'purchase', created_at: new Date().toISOString(), context: { ...context },
    posthog_sent: false, meta_sent: false, properties: { value: 1, currency: 'eur', email: 'private', product_ids: ['private-name'] } };
  const records = {
    payments: { order_id: order, payment_intent_id: 'pi_fixture', integration_key: 'goodcompany', livemode: true,
      currency: 'usd', settled_cents: 10234, merchandise_cents: 8900, shipping_cents: 500, tax_cents: 834, status: 'paid' },
    gallery_orders: { id: order, session_id: session, status: 'paid', stripe_session_id: 'cs_fixture', total_cents: 8900, shipping_cents: 500, settled_amount_cents: 10234 },
    checkout_sessions: { order_id: order, stripe_session_id: 'cs_fixture', payment_status: 'paid', tax_status: 'verified' },
    order_marketing_attribution: { context: { ...context } },
    webhook_events: [{ status: 'processed', signature_verifier: 'server-verified-stripe', signature_verified_at: new Date().toISOString(), payload_sha256: 'a'.repeat(64),
      livemode: true, integration_key: 'goodcompany', event_type: 'checkout.session.completed',
      payload: { orderId: order, sessionId: 'cs_fixture', paymentIntentId: 'pi_fixture', paymentStatus: 'paid', currency: 'usd', totalCents: 10234, merchandiseCents: 8900, shippingCents: 500, taxCents: 834 } }],
  };
  const finishes = []; let claimed = false;
  const client = { from(table) {
    const q = { select() { return q; }, eq() { return q; }, in() { return q; }, limit() { return q; },
      maybeSingle: async () => ({ data: records[table] }), then(resolve) { return Promise.resolve({ data: records[table] }).then(resolve); } }; return q;
  }, rpc: async (name, args) => {
    if (name === 'analytics_claim') { assert.equal(args.environment_name, 'development'); if (claimed) return { data: [] }; claimed = true; return { data: [row] }; }
    assert.equal(name, 'analytics_finish'); finishes.push(args); return {};
  } };
  return { row, records, client, finishes, resetClaim: () => { claimed = false; } };
}

test('production marketing is independent of test commerce and missing PostHog, but CAPI needs its own private token', () => {
  const c = analyticsConfiguration(env);
  assert.equal(c.environment, 'development'); assert.equal(c.enabled, false); assert.equal(c.metaEnabled, true); assert.equal(c.metaCapiEnabled, true);
  assert.equal(c.pixelId, env.META_PRODUCTION_PIXEL_ID); assert.equal(env.APP_ENV, 'development');
  assert.equal(analyticsConfiguration({ ...env, META_PRODUCTION_ACCESS_TOKEN: '' }).metaEnabled, true);
  assert.equal(analyticsConfiguration({ ...env, META_PRODUCTION_ACCESS_TOKEN: '' }).metaCapiEnabled, false);
  assert.doesNotMatch(JSON.stringify(c), /synthetic|ACCESS_TOKEN|TEST67662/);
});
for (const overrides of [{ VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'development' }, { VERCEL_ENV: undefined },
  { META_PUBLIC_ORIGIN: 'http://localhost:4242' }, { META_PUBLIC_ORIGIN: 'https://127.0.0.1' },
  { META_PUBLIC_ORIGIN: 'https://preview.vercel.app' }, { META_PUBLIC_ORIGIN: 'https://thecompanionpiece.com/' },
  { META_PUBLIC_ORIGIN: 'https://thecompanionpiece.com.evil.test/path' }, { META_TEST_PIXEL_ID: env.META_PRODUCTION_PIXEL_ID },
  { META_INTERNAL_TRAFFIC: 'true' }, { STRIPE_SANDBOX_TEST_MODE: 'true' }, { META_ENABLED: 'false' }]) {
  test(`production marketing rejects unsafe deployment ${JSON.stringify(overrides)}`, () => assert.equal(metaConfiguration({ ...env, ...overrides }).metaEnabled, false));
}
test('explicit test mode uses only the separate dataset/token and actual Test Events code', () => {
  const config = { ...env, META_MARKETING_ENV: 'test', VERCEL_ENV: undefined };
  assert.equal(metaConfiguration(config).pixelId, env.META_TEST_PIXEL_ID);
  for (const changes of [{ META_TEST_MODE: 'false' }, { META_TEST_EVENT_CODE: '' }, { META_TEST_PIXEL_ID: env.META_PRODUCTION_PIXEL_ID }, { VERCEL_ENV: 'preview' }]) assert.equal(metaConfiguration({ ...config, ...changes }).metaEnabled, false);
});
test('public URL policy allows known products and opaque ad IDs, never private/freeform or duplicate queries', () => {
  const origin = env.META_PUBLIC_ORIGIN;
  for (const suffix of ['/', '/?product=character-1', '/?collection=Character', '/?product=sketchbook-1&utm_source=meta&utm_medium=paid_social&utm_campaign=1234567890&fbclid=OpaqueClickIdentifier_123']) assert.equal(publicMetaUrl(origin + suffix, origin), true, suffix);
  for (const suffix of ['/admin','/gallery','/products/private','/?order=secret','/?session_id=secret','/?product=private-name','/?product=character-1&product=oil-2','/?utm_campaign=Fluffy','/?create=artwork','/#confirmation=secret','/?fbclid=private','/?email=secret','/?utm_source=private','/?gc-test=1']) assert.equal(publicMetaUrl(origin + suffix, origin), false, suffix);
  assert.equal(publicMetaUrl('https://thecompanionpiece.com.evil.test/', origin), false);
});
test('CAPI Purchase derives only bound payment money and never emits test code in production', async () => {
  const { client, row } = fixture();
  const proof = await verifiedMetaPurchase(client, row, metaConfiguration(env), env);
  const payload = metaPayload(row, env, proof);
  assert.equal(payload.data[0].custom_data.value, 102.34); assert.equal(payload.data[0].custom_data.currency, 'USD');
  assert.equal(payload.data[0].event_id, row.event_id); assert.equal(payload.test_event_code, undefined);
  assert.equal(payload.data[0].event_source_url, env.META_PUBLIC_ORIGIN + '/');
  assert.doesNotMatch(JSON.stringify(payload), /email|private|order_id|eur/);
  assert.equal(metaPayload(row, env), null);
});
for (const [table, key, value] of [
  ['payments','livemode',false], ['payments','status','refunded'], ['payments','integration_key','other'], ['payments','currency','eur'],
  ['payments','settled_cents',1], ['payments','settled_cents',Infinity], ['payments','tax_cents',-1],
  ['gallery_orders','session_id',randomUUID()], ['gallery_orders','status','pending'], ['gallery_orders','settled_amount_cents',0],
  ['gallery_orders','total_cents',1], ['gallery_orders','shipping_cents',0], ['checkout_sessions','stripe_session_id','cs_other'],
  ['checkout_sessions','payment_status','pending'], ['checkout_sessions','tax_status','pending'],
]) test(`Purchase refuses mismatched durable ${table}.${key}`, async () => {
  const { records, client, row } = fixture(); records[table][key] = value;
  assert.equal(await verifiedMetaPurchase(client, row, metaConfiguration(env), env), null);
});
test('Purchase refuses old/test attribution, forged event IDs and absent signature/binding evidence', async () => {
  for (const change of [f => { f.row.event_id = randomUUID(); }, f => { f.records.order_marketing_attribution.context = {}; },
    f => { f.records.order_marketing_attribution.context.meta_environment = 'test'; },
    f => { f.records.order_marketing_attribution.context.meta_origin = 'http://localhost:4242'; },
    f => { f.records.webhook_events[0].signature_verifier = 'browser'; }, f => { f.records.webhook_events[0].status = 'received'; },
    f => { f.records.webhook_events[0].payload.totalCents = 1; }, f => { f.records.webhook_events[0].payload.sessionId = 'cs_forged'; },
    f => { f.records.webhook_events[0].payload.paymentIntentId = 'pi_forged'; }, f => { f.records.webhook_events = []; }]) {
    const f = fixture(); change(f); assert.equal(await verifiedMetaPurchase(f.client, f.row, metaConfiguration(env), env), null);
  }
});
test('worker sends Meta without constructing PostHog; stable retries use identical ID and isolated token', async () => {
  const f = fixture(); const sent = [];
  await runAnalyticsWorkerOnce({ client: f.client, env, posthogFactory: () => assert.fail('PostHog disabled'), fetch: async (url, options) => {
    sent.push(JSON.parse(options.body)); assert.ok(url.endsWith(`/${env.META_PRODUCTION_PIXEL_ID}/events`));
    assert.equal(options.headers.authorization, 'Bearer synthetic-production'); assert.equal(options.redirect, 'error'); return { ok: true, json: async () => ({ events_received: 1 }) };
  } });
  assert.equal(sent.length, 1); assert.equal(sent[0].data[0].event_id, f.row.event_id);
  assert.deepEqual([f.finishes[0].posthog_done,f.finishes[0].meta_done], [true,true]);
});
test('actual consent RPC permits verified Purchase after private suspension but blocks queued CAPI on withdrawal', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`create table guest_sessions(id uuid primary key,customer_id uuid);
      create table gallery_orders(id uuid primary key);`);
    // Execute the actual migration's delivery/consent functions, not a mocked
    // claim decision. The remaining migration concerns commerce triggers/RLS.
    const sql = await readFile(new URL('../supabase/migrations/202612060015_analytics_delivery.sql', import.meta.url), 'utf8');
    await pg.exec(sql.split('-- Snapshot attribution')[0] + '\ncommit;');
    for (const withdrawal of ['none','all','advertising']) {
      const f = fixture();
      await pg.query('insert into guest_sessions(id) values($1)', [f.row.session_id]);
      await pg.query('insert into gallery_orders(id) values($1)', [f.row.order_id]);
      const input = { ...context, visitor_id: randomUUID(), environment: 'development' };
      await pg.query('select analytics_set_context($1,$2)', [f.row.session_id, JSON.stringify(input)]);
      await pg.query(`insert into analytics_delivery_jobs(id,event_id,session_id,order_id,event_name,properties,context,environment)
        values($1,$2,$3,$4,'purchase','{}',$5,'development')`, [f.row.id,f.row.event_id,f.row.session_id,f.row.order_id,JSON.stringify(input)]);
      const { b, values } = browser(); const keys = metaIdentifierKeys(metaConfiguration(env));
      values.set(keys.fbp, context.fbp); startMetaPixel(metaConfiguration(env), b); suspendMetaPixel(b);
      assert.equal(values.get(keys.fbp), context.fbp);
      assert.deepEqual((await pg.query('select analytics_context from guest_sessions where id=$1', [f.row.session_id])).rows[0].analytics_context.fbp, context.fbp);
      if (withdrawal !== 'none') {
        clearMetaIdentifiers(b);
        await pg.query('select analytics_set_context($1,$2)', [f.row.session_id, JSON.stringify(withdrawal === 'all'
          ? { environment: 'development', analytics_consent: false, advertising_consent: false }
          : { ...input, posthog_consent: true, advertising_consent: false, fbp: undefined, fbc: undefined })]);
      }
      f.client.rpc = async (name, args) => {
        if (name === 'analytics_claim') return { data: (await pg.query('select * from analytics_claim($1)', [args.environment_name])).rows };
        assert.equal(name, 'analytics_finish');
        await pg.query('select analytics_finish($1,$2,$3,$4)', [args.job_uuid,args.fence,args.posthog_done,args.meta_done]); return {};
      };
      const sent = [];
      await runAnalyticsWorkerOnce({ client: f.client, env, fetch: async (_url, options) => {
        sent.push(JSON.parse(options.body)); return { ok:true,json:async () => ({ events_received:1 }) };
      } });
      assert.equal(sent.length, withdrawal === 'none' ? 1 : 0);
      if (sent.length) {
        assert.equal(sent[0].data[0].event_id, f.row.event_id);
        assert.equal(sent[0].data[0].event_source_url, env.META_PUBLIC_ORIGIN + '/');
        assert.doesNotMatch(JSON.stringify(sent), /pet_name|gallery|private|photo/);
      }
      if (withdrawal === 'all') assert.equal((await pg.query('select status from analytics_delivery_jobs where id=$1', [f.row.id])).rows[0].status, 'revoked');
    }
  } finally { await pg.close(); }
});
test('Meta succeeds despite PostHog failure; Meta failures do not acknowledge delivery', async () => {
  for (const metaFail of [true,false]) {
    const f = fixture(); f.row.context.posthog_consent = true;
    await runAnalyticsWorkerOnce({ client: f.client, env: { ...env, ANALYTICS_ENABLED: 'true', POSTHOG_ENV: 'development', POSTHOG_PROJECT_KEY: 'fixture', POSTHOG_PRODUCTION_PROJECT_KEY: 'other', POSTHOG_HOST: 'https://us.i.posthog.com' },
      posthogFactory: () => ({ capture() {}, flush: async () => { throw new Error('private'); }, shutdown: async () => {} }),
      fetch: async () => ({ ok: !metaFail, json: async () => ({ events_received: 1 }) }) });
    assert.equal(f.finishes[0].posthog_done, false); assert.equal(f.finishes[0].meta_done, !metaFail);
  }
});
test('Meta partial/error responses retry with exact event ID; delivered receipts skip provider replay', async () => {
  const f = fixture(); const ids = [];
  for (const events_received of [0,1]) {
    f.resetClaim();
    await runAnalyticsWorkerOnce({ client:f.client, env, fetch:async (_url,options) => {
      ids.push(JSON.parse(options.body).data[0].event_id);
      return { ok:true,json:async () => ({ events_received }) };
    } });
  }
  assert.deepEqual(ids,[f.row.event_id,f.row.event_id]);
  assert.deepEqual(f.finishes.map(f => f.meta_done),[false,true]);
  f.row.meta_sent = true; f.row.posthog_sent = true; f.resetClaim();
  await runAnalyticsWorkerOnce({ client:f.client,env,fetch:async () => assert.fail('Delivered provider receipt must not resend') });
});
test('database evidence outage retains Meta retry without affecting disabled PostHog acknowledgment', async () => {
  const f = fixture(); f.client.from = () => { throw new Error('private database diagnostic'); };
  await runAnalyticsWorkerOnce({ client:f.client,env,fetch:async () => assert.fail('No purchase without durable evidence') });
  assert.equal(f.finishes[0].posthog_done,true); assert.equal(f.finishes[0].meta_done,false);
});
test('test purchases route to test dataset only; held test rows never become production after an environment switch', async () => {
  const config = { ...env, META_MARKETING_ENV: 'test', VERCEL_ENV: undefined };
  const f = fixture(); f.row.context.meta_environment = 'test'; f.row.context.meta_origin = env.META_TEST_ORIGIN;
  f.records.order_marketing_attribution.context = { ...f.row.context }; f.records.payments.livemode = false; f.records.webhook_events[0].livemode = false;
  const proof = await verifiedMetaPurchase(f.client, f.row, metaConfiguration(config), config);
  assert.equal(metaPayload(f.row, config, proof).test_event_code, 'TEST67662');
  let sent = 0;
  await runAnalyticsWorkerOnce({ client: f.client, env: config, fetch: async (url, options) => {
    sent++; assert.ok(url.includes(env.META_TEST_PIXEL_ID)); assert.equal(options.headers.authorization, 'Bearer synthetic-test'); return { ok: true, json: async () => ({ events_received: 1 }) };
  } }); assert.equal(sent, 1);
  assert.equal(await verifiedMetaPurchase(f.client, f.row, metaConfiguration(env), env), null);
  assert.equal(metaPayload(f.row, env, proof), null);
});
test('CAPI rejects legacy sources, revoked consent, private events, stale timestamps and no matching identifiers', () => {
  const f = fixture();
  for (const context of [{ ...f.row.context, advertising_consent: false }, { ...f.row.context, meta_source_verified: false }, { advertising_consent: true }, { ...f.row.context, fbp: undefined, fbc: undefined }]) assert.equal(metaPayload({ ...f.row, event_name: '$pageview', context }, env), null);
  for (const event_name of ['gallery_viewed','generation_completed','photo_upload_completed']) assert.equal(metaPayload({ ...f.row, event_name }, env), null);
  assert.equal(metaPayload({ ...f.row, event_name: '$pageview', created_at: '2020-01-01' }, env), null);
});

async function http(body, headers = {}, config = env, pathname = '/api/analytics/context', method = 'POST') {
  let result, saved;
  await handleAnalyticsRequest({ method, headers: { host: 'thecompanionpiece.com', origin: env.META_PUBLIC_ORIGIN, referer: env.META_PUBLIC_ORIGIN + '/', ...headers } }, {}, new URL(pathname, env.META_PUBLIC_ORIGIN), {
    env: config, client: { rpc: async (name, args) => { saved = args; return {}; } }, guestSession: async () => ({ id: randomUUID() }), rateLimit: async () => {}, readBody: async () => JSON.stringify(body), sendJson: (_r,status,value) => { result = { status, value }; },
  }); return { result, saved };
}
test('HTTP Meta-only advertising consent persists isolated server-derived source, not browser assertions', async () => {
  const { saved } = await http({ visitorId: randomUUID(), analyticsConsent: false, advertisingConsent: true, meta_environment: 'test', meta_origin: 'evil', fbp: context.fbp });
  assert.equal(saved.input.analytics_consent, true); assert.equal(saved.input.posthog_consent, false); assert.equal(saved.input.advertising_consent, true);
  assert.equal(saved.input.environment, 'development'); assert.equal(saved.input.meta_environment, 'production'); assert.equal(saved.input.meta_origin, env.META_PUBLIC_ORIGIN);
  const off = await http({ analyticsConsent: false, advertisingConsent: false }); assert.equal(off.saved.input.analytics_consent, false);
});
test('HTTP rejects private/missing/foreign source, internal, DNT/GPC even with forged consent', async () => {
  for (const headers of [{ referer: undefined }, { referer: 'http://localhost:4242/' }, { referer: env.META_PUBLIC_ORIGIN + '/?order=secret' },
    { 'x-goodcompany-internal': 'true' }, { dnt: '1' }, { 'sec-gpc': '1' }]) {
    const { saved } = await http({ visitorId: randomUUID(), advertisingConsent: true }, headers);
    assert.equal(saved.input.advertising_consent, false); assert.equal(saved.input.meta_source_verified, false);
    const { result } = await http({ event: '$pageview', eventId: randomUUID() }, headers, env, '/api/analytics/events'); assert.equal(result.value.accepted, false);
  }
  await assert.rejects(http({}, { origin: 'https://evil.test' }), /Same-origin/);
});
test('HTTP config disables Meta for localhost and wrong request host and refuses browser purchase', async () => {
  for (const host of ['localhost:4242','preview.vercel.app','thecompanionpiece.com.evil.test']) assert.equal((await http({}, { host }, env, '/api/analytics/config', 'GET')).result.value.metaEnabled, false);
  assert.equal((await http({}, {}, env, '/api/analytics/config', 'GET')).result.value.metaEnabled, true);
  await assert.rejects(http({ event: 'purchase', properties: { value: 9999 } }, {}, env, '/api/analytics/events'), /Invalid client event/);
});
test('HTTP allows PostHog-only events with Meta enabled and a private source; RPC enforces actual consent', async () => {
  const config = { ...env, ANALYTICS_ENABLED: 'true', POSTHOG_ENV: 'development', POSTHOG_PROJECT_KEY: 'fixture', POSTHOG_PRODUCTION_PROJECT_KEY: 'other', POSTHOG_HOST: 'https://us.i.posthog.com' };
  const headers = { referer: env.META_PUBLIC_ORIGIN + '/?order=private' };
  const { result, saved } = await http({ event: 'product_viewed', eventId: randomUUID() }, headers, config, '/api/analytics/events');
  assert.equal(result.value.accepted, true); assert.ok(saved.owner_id);
  for (const override of [{ dnt: '1' }, { 'sec-gpc': '1' }, { 'x-goodcompany-internal': 'true' }]) {
    const denied = await http({ event: 'product_viewed' }, { ...headers, ...override }, config, '/api/analytics/events');
    assert.equal(denied.result.value.accepted, false); assert.equal(denied.saved, undefined);
  }
});
test('browser cannot reserve purchase/refund/legacy dedup receipt IDs under a public event name', async () => {
  for (const eventId of [`purchase:${randomUUID()}`,`refund:${randomUUID()}`,'legacy:123','not-a-uuid',{},123]) await assert.rejects(http({ event:'product_viewed',eventId },{},env,'/api/analytics/events'),/Invalid client event ID/);
  assert.equal((await http({ event:'product_viewed',eventId:randomUUID() },{},env,'/api/analytics/events')).result.value.accepted,true);
});
test('authenticated scheduler runs Meta-only with shared cron secret and existing Supabase isolation', async () => {
  let ran = false, status;
  const secret = 'synthetic-cron-secret-32-characters';
  await handleAnalyticsScheduler({ method: 'GET', headers: { authorization: `Bearer ${secret}` } }, { writeHead(s) { status = s; }, end() {} }, new URL('/api/internal/analytics-worker', env.META_PUBLIC_ORIGIN), {
    env: { ...env, CRON_SECRET: secret, ANALYTICS_WORKER_ENABLED: 'true', SUPABASE_URL: 'https://developmentfixture.supabase.co', SUPABASE_PRODUCTION_PROJECT_REF: 'productionfixture', SUPABASE_SECRET_KEY: 'fixture' }, client: {}, runWorker: async () => { ran = true; return { disabled: false, processed: 1 }; },
  }); assert.equal(ran, true); assert.equal(status, 200);
});

function browser() {
  const values = new Map(), calls = [], events = new Map(); const b = {
    location: new URL(env.META_PUBLIC_ORIGIN + '/'), navigator: {}, localStorage: { getItem: k => values.get(k), removeItem: k => values.delete(k), get length() { return values.size; }, key: i => [...values.keys()][i] },
    document: { cookie: '', createElement: () => ({}), head: { append: script => calls.push(['script',script.src]) } },
    history: { pushState(_s,_t,url) { b.location = new URL(url, b.location); calls.push(['navigate',url]); }, replaceState(_s,_t,url) { b.location = new URL(url, b.location); } },
    addEventListener: (name, callback) => events.set(name, callback), removeEventListener: name => events.delete(name),
  }; return { b, calls, values, events };
}
test('browser policy denies DNT/GPC/internal/private URLs; no automatic metadata and never Purchase', () => {
  const config = metaConfiguration(env);
  for (const mutate of [b => { b.navigator.doNotTrack = '1'; }, b => { b.navigator.globalPrivacyControl = true; }, b => { b.location.search = '?order=private'; }]) {
    const { b, calls } = browser(); mutate(b); assert.equal(startMetaPixel(config,b), false); assert.equal(calls.length, 0);
  }
  const { b, calls, values } = browser(); values.set('goodcompany-internal-testing','true'); assert.equal(browserMetaAllowed(config,b),false); values.clear();
  assert.equal(startMetaPixel(config,b),true);
  assert.deepEqual(b.fbq.queue.slice(0,4), [['consent','revoke'],['set','autoConfig',false,config.pixelId],['init',config.pixelId],['consent','grant']]);
  const eventId = randomUUID(); assert.equal(trackMetaBrowser(config,'$pageview',eventId,b),true);
  assert.deepEqual(b.fbq.queue.at(-1), ['trackSingle', config.pixelId, 'PageView', {}, { eventID: eventId }]); assert.equal(trackMetaBrowser(config,'purchase',eventId,b),false);
  values.set('goodcompany-fbp','private'); clearMetaIdentifiers(b); assert.equal(values.has('goodcompany-fbp'),false); assert.deepEqual(b.fbq.queue.at(-1),['consent','revoke']); assert.equal(calls.length,1);
});
test('private suspension retains scoped identifiers but never regrants on public URL or another consent lifecycle', () => {
  const { b, values } = browser(); const config = metaConfiguration(env);
  const keys = metaIdentifierKeys(config); values.set(keys.fbp, context.fbp); values.set(keys.fbc, context.fbc);
  startMetaPixel(config, b); suspendMetaPixel(b);
  assert.equal(browserPrivacyOptOut(b), false);
  assert.equal(values.get(keys.fbp), context.fbp); assert.equal(values.get(keys.fbc), context.fbc);
  assert.equal(startMetaPixel(config, b), false); assert.equal(trackMetaBrowser(config, '$pageview', randomUUID(), b), false);
  assert.deepEqual(b.fbq.queue.at(-1), ['consent','revoke']);
  b.navigator.globalPrivacyControl = true; assert.equal(browserPrivacyOptOut(b), true); clearMetaIdentifiers(b);
  assert.equal(values.size, 0);
});
test('pixel/environment matching keys never fallback and multiple initialized pixels use exact trackSingle dataset', () => {
  const { b, values } = browser(); const production = metaConfiguration(env);
  const testing = { ...production, metaEnvironment: 'test', pixelId: env.META_TEST_PIXEL_ID };
  assert.notDeepEqual(metaIdentifierKeys(production), metaIdentifierKeys(testing));
  assert.equal(metaIdentifierKeys({ pixelId: production.pixelId }), null);
  for (const c of [production, testing]) {
    const keys = metaIdentifierKeys(c); values.set(keys.fbp, 'synthetic'); values.set(keys.fbc, 'synthetic');
    startMetaPixel(c, b); startMetaPixel(c, b); trackMetaBrowser(c, 'product_viewed', 'id', b);
    assert.deepEqual(b.fbq.queue.at(-1), ['trackSingle', c.pixelId, 'ViewContent', {}, { eventID: 'id' }]);
  }
  assert.equal(b.fbq.queue.filter(c => c[0] === 'init').length, 2);
  values.set('goodcompany-fbp', 'legacy'); values.set('goodcompany-fbc', 'legacy'); values.set('unrelated', 'preserved');
  clearMetaIdentifiers(b); assert.deepEqual([...values], [['unrelated','preserved']]);
});
test('native SPA navigation revokes before changing private URL and restores history hooks on cleanup', () => {
  const { b, calls, events } = browser(); const original = b.history.pushState;
  const stop = watchMetaNavigation(next => { if (!publicMetaUrl(next,env.META_PUBLIC_ORIGIN)) calls.push(['revoke']); },b);
  b.history.pushState({},'', '/?order=private'); assert.deepEqual(calls.map(c => c[0]),['revoke','navigate']);
  b.location.hash = '#confirmation=private'; events.get('hashchange')(); assert.equal(calls.at(-1)[0],'revoke');
  stop(); assert.equal(b.history.pushState,original); assert.equal(events.size,0);
});