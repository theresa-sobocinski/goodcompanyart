import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import sharp from 'sharp';
import { executeArtworkJob } from '../gallery-worker.mjs';
import { buildCommunication, sendCommunication } from '../customer-communications.mjs';
import { runOperationsWorkerCli, runCommunicationsWorkerOnce } from '../operations-worker.mjs';

const directory = new URL('../supabase/migrations/', import.meta.url);
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
const provenance = environment => ({ _goodcompany_environment: { version: 1, environment }, cost_basis: 'token-rate-estimate' });
const env = { APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_FROM_EMAIL: 'mail@sandbox.test',
  RESEND_API_KEY: 'local-fixture', RESEND_DOMAIN_VERIFIED: 'true', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
  RESEND_SANDBOX_RECIPIENTS: 'owner@example.test', RESEND_NONPRODUCTION_DOMAINS: 'sandbox.test',
  RESEND_PRODUCTION_DOMAIN: 'production.test', COMMUNICATIONS_OWNER_EMAIL: 'owner@example.test' };

async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= '202612060017_operations_alerts.sql').sort()) {
    await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  await pg.exec(await readFile(new URL('../supabase/seed.sql', import.meta.url), 'utf8'));
  return pg;
}
async function owner(pg) {
  return (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
}
async function paid(pg, live = false, age = '1 hour') {
  const session = await owner(pg);
  const order = (await one(pg, `insert into gallery_orders(session_id,items) values($1,'[{"quantity":2}]') returning id`, [session])).id;
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,
    settled_cents,merchandise_cents,shipping_cents,tax_cents,created_at)
    values($1,$2,'fixture',$3,'usd',1000,800,100,100,now()-$4::interval)`, [order, `pi_${order}`, live, age]);
  return order;
}
async function artwork(pg, status = 'failed') {
  const session = await owner(pg);
  const reserved = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Fixture',
    JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
  const pet = reserved.pet_id, photo = reserved.id;
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo]);
  const id = (await one(pg, `insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,generation_status,
    master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,'oil-0','fixture','fixture',$4,'fixture/master.png','fixture/preview.webp',3600,4800) returning id`, [pet, photo, session, status])).id;
  await pg.query("insert into cost_reservations(id,kind,reserved_cost) values($1,'generation',1)", [id]);
  return { id, session, pet, photo };
}
async function settle(pg, id, usage, cost = 0.12) {
  await pg.query('select settle_gallery_cost($1,$2,$3)', [id, cost, JSON.stringify(usage)]);
}
const clientFor = pg => ({ rpc: async (name, params = {}) => {
  const entries = Object.entries(params);
  try {
    const result = await pg.query(`select * from ${name}(${entries.map(([key], i) => `${key}=>$${i + 1}`).join(',')})`,
      entries.map(([, value]) => value && typeof value === 'object' ? JSON.stringify(value) : value));
    return { data: result.rows };
  } catch (error) { return { error }; }
} });

test('operations alerts: full SQL chain, trusted provenance, costs, durable incidents and service-only email intents', async t => {
  const pg = await boot();
  try {
    const nonbuyer = await artwork(pg);
    const legacy = await artwork(pg);
    const production = await artwork(pg);
    await t.test('settlement classifies nonbuyers; legacy stays unknown; conflicts and malformed provenance fail closed', async () => {
      await pg.exec('set role service_role');
      await settle(pg, nonbuyer.id, provenance('preview'));
      await settle(pg, nonbuyer.id, provenance('preview')); // Replay does not double spend.
      await settle(pg, legacy.id, { cost_basis: 'token-rate-estimate' });
      await settle(pg, production.id, provenance('production'));
      await pg.exec('reset role');
      assert.equal((await one(pg, 'select count(*)::int n from payments where order_id in (select id from gallery_orders where session_id=$1)', [nonbuyer.session])).n, 0);
      assert.equal((await one(pg, 'select livemode from operations_ai_scope where reservation_id=$1', [nonbuyer.id])).livemode, false);
      assert.equal((await one(pg, 'select count(*)::int n from operations_ai_scope where reservation_id=$1', [legacy.id])).n, 0);
      await assert.rejects(pg.query('update cost_reservations set provider_usage=$1 where id=$2', [JSON.stringify(provenance('production')), nonbuyer.id]), /operations_ai_scope_conflict/);
      assert.equal((await one(pg, 'select livemode from operations_ai_scope where reservation_id=$1', [nonbuyer.id])).livemode, false);
      const conflict = await artwork(pg);
      await pg.query("insert into operations_ai_scope values($1,true,'Audited preexisting scope')", [conflict.id]);
      await assert.rejects(settle(pg, conflict.id, provenance('test')), /operations_ai_scope_conflict/);
      assert.equal((await one(pg, 'select actual_cost from cost_reservations where id=$1', [conflict.id])).actual_cost, null);
      const invalid = await artwork(pg);
      await assert.rejects(settle(pg, invalid.id, { _goodcompany_environment: { version: 2, environment: 'test' } }), /operations_ai_provenance_invalid/);
      const rows = (await pg.query('select basis,amount_cents from operations_ai_costs where id=$1', [nonbuyer.id])).rows;
      assert.equal(rows[0].basis, 'estimate'); assert.equal(Number(rows[0].amount_cents), 12);
      const invoice = await artwork(pg);
      await settle(pg, invoice.id, { ...provenance('production'), cost_basis: 'provider-invoice' });
      assert.equal((await one(pg, 'select basis from operations_ai_costs where id=$1', [invoice.id])).basis, 'actual');
      const metrics = (await one(pg, "select operations_period(now()-interval '1 day',now()+interval '1 day',false) data")).data;
      assert.equal(Number(metrics.aiCostCents), 12); assert.equal(metrics.estimateCount, 1);
      assert.equal((await one(pg, 'select count(*)::int n from operations_cost_ledger')).n, 0);
      assert.ok(metrics.unclassifiedAiReservations > 0);
    });
    const missing = await paid(pg);
    const recent = await paid(pg, false, '5 minutes');
    const liveOrder = await paid(pg, true);
    const held = await paid(pg);
    const delayed = await paid(pg);
    const shipping = await paid(pg);
    await pg.query("insert into print_fulfillments(order_id,livemode,status,manual_hold,submission_started) values($1,false,'supplier_review',true,true)", [held]);
    await pg.query("insert into print_fulfillments(order_id,livemode,status,created_at) values($1,false,'preparing',now()-interval '2 days')", [delayed]);
    await pg.query("insert into print_fulfillments(order_id,livemode,status,supplier_status,supplier_order_id) values($1,false,'submitted','Shipped','shipment-fixture')", [shipping]);
    const shipment = (await one(pg, "insert into shipments(order_id,integration_key,external_shipment_id,status,shipped_at) values($1,'fixture','shipment-fixture','shipped',now()-interval '15 days') returning id", [shipping])).id;
    const refund = (await one(pg, "insert into refunds(order_id,request_uuid,amount_cents,status,created_at) values($1,$2,100,'pending',now()-interval '2 days') returning id", [held, randomUUID()])).id;
    const ready = await artwork(pg, 'ready');
    await pg.exec("insert into storage.objects(bucket_id,name) values('artworks','fixture/master.png'),('artworks','fixture/preview.webp')");
    const version = (await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
      master_storage_path,preview_storage_path,width_px,height_px)
      values($1,$2,$3,$4,'oil-0','fixture','fixture/master.png','fixture/preview.webp',3600,4800) returning id`, [ready.id, ready.pet, ready.photo, ready.session])).id;
    const variant = (await one(pg, 'select id from product_variants limit 1')).id;
    const job = (await one(pg, `insert into print_preparation_jobs(order_id,order_item_id,artwork_version_id,product_variant_id,cache_group,idempotency_key,status)
      values($1,$2,$3,$4,'fixture','fixture-print','review') returning id`, [held, randomUUID(), version, variant])).id;
    await pg.query("insert into operations_alerts(alert_key,order_id,code) values('stripe_fee:fixture',$1,'stripe-fees-unresolved')", [held]);
    await t.test('critical sources, age thresholds, environment isolation and nonbuyer dashboard feed', async () => {
      await pg.exec('set role service_role');
      await pg.query('select operations_refresh_alerts(false)');
      await pg.exec('reset role');
      const alerts = (await pg.query("select * from operations_alerts where active and alert_key like 'business:%'")).rows;
      const codes = new Set(alerts.map(a => a.code));
      for (const code of ['paid-not-fulfilling','print-held-or-review','print-job-review','supplier-submission-failed','fulfillment-delayed','shipment-delayed','refund-unresolved','artwork-generation-failed']) assert.ok(codes.has(code), code);
      assert.ok(alerts.some(a => a.order_id === missing));
      assert.ok(!alerts.some(a => a.order_id === recent || a.order_id === liveOrder));
      assert.ok(alerts.some(a => a.alert_key.endsWith(nonbuyer.id) && a.order_id === null));
      assert.ok(!alerts.some(a => a.alert_key.endsWith(legacy.id) || a.alert_key.endsWith(production.id)));
      const dashboard = (await one(pg, "select operations_dashboard(now()-interval '1 day',now()+interval '1 day',false) data")).data;
      assert.ok(dashboard.alerts.some(a => a.code === 'artwork-generation-failed' && a.order_id === null));
      assert.ok(dashboard.alerts.some(a => a.alert_key === `business:artwork-generation-failed:${nonbuyer.id}` && a.first_seen_at));
      assert.ok(dashboard.alerts.some(a => a.code === 'stripe-fees-unresolved'));
      for (const field of ['current','previous','daily','sync','blockers']) assert.ok(dashboard[field]);
      assert.ok(Object.hasOwn(dashboard.current, 'units')); assert.ok(Object.hasOwn(dashboard.current, 'supplierProductionCents'));
      await pg.query('select operations_refresh_alerts(true)');
      assert.ok((await one(pg, 'select active from operations_alerts where order_id=$1', [liveOrder])).active);
    });
    let emailCount;
    await t.test('one business email intent per incident, original mail alerts preserved, no sends without approvals', async () => {
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      emailCount = (await one(pg, "select count(*)::int n from customer_communication_jobs where template_version=2")).n;
      assert.ok(emailCount >= 8);
      await pg.query("select communications_queue_alerts('other@example.test',false)");
      await pg.query('select operations_refresh_alerts(false)');
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      assert.equal((await one(pg, "select count(*)::int n from customer_communication_jobs where template_version=2")).n, emailCount);
      assert.ok((await one(pg, "select count(*)::int n from customer_communication_jobs where source_job_id is not null and template_version=1")).n > 0);
      const emails = (await pg.query('select * from customer_communication_jobs where template_version=2')).rows;
      for (const email of emails) {
        assert.equal(email.order_id, null); assert.equal(email.source_job_id, null);
        const payload = buildCommunication(email, env);
        assert.doesNotMatch(payload.html + payload.text, /Fixture|street|artwork-generation-failed|\/api\/orders\//);
        assert.ok(!payload.text.includes(held)); assert.ok(!payload.text.includes(nonbuyer.session));
      }
      let sends = 0;
      assert.deepEqual(await runCommunicationsWorkerOnce({ client: clientFor(pg), env: { ...env, RESEND_DOMAIN_VERIFIED: 'false' },
        fetch: async () => { sends++; assert.fail('No sends'); } }), { disabled: true, processed: 0 });
      const mail = emails[0];
      assert.equal((await sendCommunication(mail, { env: { ...env, RESEND_DOMAIN_VERIFIED: 'false' }, fetch: async () => { sends++; } })).outcome, 'review');
      assert.equal(sends, 0);
      assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where attempt_count>0')).n, 0);
      await assert.rejects(pg.query("insert into customer_communication_jobs(kind,source_key,recipient,livemode) values('operations','not-business','owner@example.test',false)"), /check constraint/);
      await assert.rejects(pg.query("insert into customer_communication_jobs(kind,source_key,recipient,livemode,template_version,order_id) values('confirmation','bad-v2','owner@example.test',false,2,$1)", [held]), /check constraint/);
    });
    await t.test('resolved sources deactivate only owned incidents; reoccurrence creates a new stable email intent', async () => {
      await pg.query("insert into print_fulfillments(order_id,livemode,status) values($1,false,'preparing')", [missing]);
      await pg.query("update print_fulfillments set manual_hold=false,status='submitted',supplier_order_id='resolved-'||order_id::text,supplier_status='Delivered' where order_id in ($1,$2)", [held, delayed]);
      await pg.query("update print_preparation_jobs set status='ready' where id=$1", [job]);
      await pg.query("update shipments set status='delivered',delivered_at=now() where id=$1", [shipment]);
      await pg.query("update refunds set status='canceled' where id=$1", [refund]);
      await pg.query("update artworks set generation_status='queued' where id=$1", [nonbuyer.id]);
      await pg.query('select operations_refresh_alerts(false)');
      assert.equal((await one(pg, "select count(*)::int n from operations_alerts where active and livemode=false and alert_key like 'business:%'")).n, 0);
      assert.equal((await one(pg, "select active from operations_alerts where alert_key='stripe_fee:fixture'")).active, true);
      assert.equal((await one(pg, 'select active from operations_alerts where order_id=$1', [liveOrder])).active, true);
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where template_version=2')).n, emailCount);
      await pg.query("update print_fulfillments set manual_hold=true where order_id=$1", [held]);
      await pg.query('select operations_refresh_alerts(false)');
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where template_version=2')).n, emailCount + 1);
    });
    await t.test('new RPCs/trigger and scope writes are not client authority', async () => {
      for (const role of ['anon','authenticated']) {
        await pg.exec(`set role ${role}`);
        for (const sql of ['select operations_refresh_alerts(false)','select * from operations_alert_candidates(false)',
          'select operations_classify_ai_runtime()', 'select * from operations_ai_scope', 'select * from operations_alerts',
          "update cost_reservations set provider_usage='{}'"]) await assert.rejects(pg.query(sql), /permission denied/);
        await pg.exec('reset role');
      }
    });
  } finally { await pg.close(); }
});

test('runtime settlement stamps appEnvironment for zero-cost failure and overrides provider namespace', async () => {
  const original = { APP_ENV: process.env.APP_ENV, VERCEL_ENV: process.env.VERCEL_ENV };
  const calls = [];
  try {
    process.env.APP_ENV = 'production'; process.env.VERCEL_ENV = 'preview';
    const query = { update() { return query; }, eq() { return query; }, then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); } };
    await executeArtworkJob({ id: randomUUID(), session_id: randomUUID(), template_id: null }, {
      client: { from: () => query, rpc: async (name, args) => { calls.push({ name, args }); return { data: null }; } },
      record: async () => {}, generate: async () => assert.fail('No provider calls'),
    });
    assert.equal(calls[0].name, 'settle_gallery_cost'); assert.equal(calls[0].args.billed_cost, 0);
    assert.deepEqual(calls[0].args.usage._goodcompany_environment, { version: 1, environment: 'preview' });
    const png = await sharp({ create: { width: 12, height: 16, channels: 3, background: '#aabbcc' } }).png().toBuffer();
    const updates = [];
    let generated = 0;
    const photoQuery = { update(values) { updates.push(values); return photoQuery; }, eq() { return photoQuery; },
      select() { return photoQuery; }, single() { return photoQuery; },
      then(resolve) { return Promise.resolve({ data: { processed_storage_path: 'fixture' } }).then(resolve); } };
    await executeArtworkJob({ id: randomUUID(), session_id: randomUUID(), pet_photo_id: randomUUID(), template_id: 'fixture',
      design_id: 'oil-0', generation_model: 'fixture', generation_parameters: {
        design_id: 'oil-0',
        base_prompt: 'Fixture', design_prompt: 'Fixture', composition: 'portrait', palette: 'warm', positioning: 'center',
        background: 'plain', negative_constraints: 'text', target_ratio: '3:4', reference_paths: ['fixture.png'],
        model: 'fixture', quality: 'high', size: '1024x1536',
      } }, { client: { from: () => photoQuery,
        storage: { from: () => ({ download: async () => ({ data: new Blob([png]) }) }) },
        rpc: async (name, args) => { calls.push({ name, args }); return { data: null }; } }, record: async () => {},
        generate: async (bytes, design, model, template, references) => {
          generated++;
          assert.deepEqual(bytes, png);
          assert.equal(design, template.design_id);
          assert.equal(model, template.model);
          assert.deepEqual(references, [{ bytes: png, mime: 'image/png', format: 'png' }]);
          return { bytes: Buffer.from('invalid-image-after-settlement'), cost: 0.12, costBasis: 'token-rate-estimate',
            usage: provenance('production') };
        },
    });
    assert.equal(generated, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].name, 'settle_gallery_cost');
    assert.equal(calls[1].args.billed_cost, 0.12);
    assert.deepEqual(calls[1].args.usage._goodcompany_environment, { version: 1, environment: 'preview' });
    assert.equal(updates.at(-1).generation_status, 'failed');
    assert.equal(updates.at(-1).error_code, 'asset_processing_failed');
    assert.equal(updates.at(-1).retry_safe, false);
  } finally {
    for (const [key, value] of Object.entries(original)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('old operations template stays v1 compatible; v2 is generic and dynamic persisted comparison fails closed without sends', async () => {
  const old = { template_version: 1, kind: 'operations', recipient: 'owner@example.test', livemode: false };
  assert.match(buildCommunication(old, env).text, /transactional communication/);
  const job = { ...old, template_version: 2, source_key: 'business-alert:fixture:1', order_id: null, source_job_id: null,
    first_attempt_at: new Date().toISOString(), provider_request_key: 'fixture-only' };
  job.request_payload = { ...buildCommunication(job, env), text: 'stale template' };
  assert.deepEqual(await sendCommunication(job, { env, fetch: async () => assert.fail('No sends') }),
    { outcome: 'review', failure: 'request_configuration_changed' });
  assert.throws(() => buildCommunication({ ...old, template_version: 2 }, env), /unsupported/);
});

test('scheduled CLI refuses sweep/email when incident refresh fails; no network or sends', async () => {
  const calls = [], errors = [];
  const result = await runOperationsWorkerCli({ env: { APP_ENV: 'test', SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_SECRET_KEY: 'fixture-only' },
    loadClients: async () => ({ client: { rpc: async (name, params) => { calls.push({ name, params }); return { error: new Error('private database response') }; } } }),
    error: value => errors.push(value), log: () => assert.fail('No successful run') });
  assert.equal(result, 1); assert.deepEqual(calls, [{ name: 'operations_refresh_alerts', params: { live: false } }]);
  assert.deepEqual(errors, ['Operations worker failed.']);
});