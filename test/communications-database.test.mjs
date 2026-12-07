import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';

const directory = new URL('../supabase/migrations/', import.meta.url);
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= '202612060014_customer_communications.sql').sort();
  for (const name of names) {
    await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
  return pg;
}
async function paid(pg, recipient = 'verified@example.test') {
  const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
  const order = (await one(pg, "insert into gallery_orders(session_id,items) values($1,'[]') returning id", [session])).id;
  await pg.exec('begin');
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
    values($1,$2,'fixture',false,'usd',1000,800,100,100)`, [order, `pi_fixture_${order}`]);
  // Matches actual commerce RPC ordering: payment first, contact second.
  if (recipient) await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation',$2)", [order, recipient]);
  assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where order_id=$1', [order])).n, 0);
  await pg.exec('commit');
  return order;
}
const clientFor = pg => ({ rpc: async (name, params = {}) => {
  const entries = Object.entries(params);
  try {
    const result = await pg.query(`select * from ${name}(${entries.map(([key], i) => `${key}=>$${i + 1}`).join(',')})`,
      entries.map(([, value]) => value && typeof value === 'object' ? JSON.stringify(value) : value));
    return { data: result.rows };
  } catch (error) { return { error }; }
} });

async function authoritativeCheckout(pg) {
  await pg.exec(await readFile(new URL('../supabase/seed.sql', import.meta.url), 'utf8'));
  await pg.exec(`update commerce_settings set production_approved_at=now(),production_approved_by='fixture',
    shipping_approved_at=now(),shipping_approved_by='fixture',minimum_margin_cents=500,minimum_margin_bps=1000,
    processor_fee_bps=290,processor_fee_fixed_cents=30,fraud_reserve_cents=100,generation_cost_per_version_cents=100,
    print_preparation_per_unit_cents=200,refund_reserve_cents=100,
    shipping_brackets='[{"minUnits":1,"maxUnits":99,"costCents":900}]';
    update product_variants set supplier_product_id='FIXTURE-' || id;
    insert into artelo_variant_mappings(product_variant_id,supplier_product_id,product_info,
      print_canvas_width_inches,print_canvas_height_inches,frame_outer_width_inches,frame_outer_height_inches,frame_lip_inches,
      verified_at,verification_status,verified_by,verification_evidence_sha256,last_verified_at,verified_until,production_cost_cents,production_cost_currency)
    select id,supplier_product_id,jsonb_build_object('catalogProductId',supplier_product_id,'size',product_size_id,
      'orientation','portrait','frameColor',frame_finish,'paperType','FIXTURE','includeMats',false),
      print_width_inches,print_height_inches,print_width_inches+2,print_height_inches+2,0.25,
      now(),'verified','fixture',repeat('a',64),now(),now()+interval '1 day',1500,'usd' from product_variants;`);
  const s = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
  const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [s, randomUUID(), 'Fixture pet',
    JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const art = randomUUID();
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    generation_status,master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,'oil-0','fixture','fixture','ready',$5,$6,3600,4800)`, [art, photo.pet_id, photo.id, s, `${s}/${art}/master.png`, `${s}/${art}/preview.webp`]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", [`${s}/${art}/master.png`, `${s}/${art}/preview.webp`]);
  const v = (await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
    master_storage_path,preview_storage_path,width_px,height_px)
    select id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px
    from artworks where id=$1 returning id`, [art])).id;
  await pg.query('insert into artwork_version_availability(artwork_version_id) values($1)', [v]);
  const json = async (sql, args) => (await one(pg, sql, args)).data;
  const cart = await json('select get_cart($1) data', [s]);
  const changed = await json('select mutate_cart($1,$2) data', [s, JSON.stringify({ mutationId: randomUUID(), revision: cart.revision,
    type: 'replace', items: [{ artworkVersionId: v, size: '12 × 16', frame: 'oak', quantity: 1 }] })]);
  const o = await json('select snapshot_checkout($1,$2) data', [s, JSON.stringify({ mutationId: randomUUID(), revision: changed.revision,
    shippingAddress: { country: 'US', state: 'CA', postalCode: '94107' } })]);
  const sessionId = `cs_test_${o.id}`;
  const params = { mode: 'payment', metadata: { orderId: o.id }, line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: o.total_cents } }],
    shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: o.shipping_cents } } }] };
  await pg.query('select commerce_store_checkout_params($1,$2)', [o.id, JSON.stringify(params)]);
  await pg.query('select commerce_bind_checkout($1,$2,$3)', [o.id, sessionId, JSON.stringify(params)]);
  const envelope = { orderId: o.id, sessionId, paymentStatus: 'paid', currency: 'usd', merchandiseCents: o.total_cents,
    shippingCents: o.shipping_cents, taxCents: 800, totalCents: o.total_cents+o.shipping_cents+800, discountCents: 0,
    paymentIntentId: `pi_test_${o.id}`, email: 'verified@example.test', riskHold: false,
    shippingAddress: { country: 'US', state: 'CA', postalCode: '94107', line1: 'Fixture street', city: 'Fixture city', name: 'Fixture' } };
  const eventId = await json("select commerce_receive_webhook($1,'checkout.session.completed',false,$2,$3,'goodcompany') data",
    [randomUUID(), 'd'.repeat(64), JSON.stringify(envelope)]);
  const processed = await json('select commerce_process_webhook($1) data', [eventId]);
  assert.equal(processed.ok, true);
  assert.equal((await json('select commerce_process_webhook($1) data', [eventId])).duplicate, true);
  return { order: o.id, version: v };
}
test('communications: real migration chain, transactional jobs, fenced delivery, replay, retry exhaustion and RLS', async t => {
  const pg = await boot();
  try {
    const order = await paid(pg);
    await t.test('actual cart checkout to authoritative commerce settlement and purchased-version association', async () => {
      const chain = await authoritativeCheckout(pg);
      const rows = (await pg.query(`select j.kind,j.recipient,v.artwork_version_id from customer_communication_jobs j
        join communication_job_versions v on v.job_id=j.id where j.order_id=$1`, [chain.order])).rows;
      assert.deepEqual(rows, [{ kind: 'confirmation', recipient: 'verified@example.test', artwork_version_id: chain.version }]);
      await assert.rejects(pg.query('delete from artwork_versions where id=$1', [chain.version]));
    });
    await t.test('settlement trigger waits for recipient, rollback leaves no job and outbox alone is not authority', async () => {
      const j = await one(pg, 'select * from customer_communication_jobs where order_id=$1', [order]);
      assert.equal(j.kind, 'confirmation'); assert.equal(j.recipient, 'verified@example.test');
      const missing = await paid(pg, null);
      assert.equal((await one(pg, 'select status from customer_communication_jobs where order_id=$1', [missing])).status, 'review');
      const s = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
      const o = (await one(pg, "insert into gallery_orders(session_id,items) values($1,'[]') returning id", [s])).id;
      await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','fixture@example.test')", [o]);
      assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where order_id=$1', [o])).n, 0);
      await pg.exec('begin');
      await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
        values($1,'pi_rollback','fixture',false,'usd',100,100,0,0)`, [o]);
      await pg.exec('rollback');
      assert.equal((await one(pg, 'select count(*)::int n from customer_communication_jobs where order_id=$1', [o])).n, 0);
    });
    await t.test('successful refunds only; unknown Artelo status ignored; known transitions dedup', async () => {
      const refund = (await one(pg, "insert into refunds(order_id,external_id,amount_cents,status) values($1,'re_fixture',100,'pending') returning id", [order])).id;
      assert.equal((await one(pg, "select count(*)::int n from customer_communication_jobs where kind='refund'")).n, 0);
      await pg.query("update refunds set status='succeeded' where id=$1", [refund]);
      await pg.query("update refunds set status='succeeded' where id=$1", [refund]);
      assert.equal((await one(pg, "select count(*)::int n from customer_communication_jobs where kind='refund'")).n, 1);
      await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_status) values($1,false,'fixture-supplier','Received')", [order]);
      for (const status of ['Ignored', 'Unknown', 'PendingFulfillmentAction']) await pg.query('update print_fulfillments set supplier_status=$1 where order_id=$2', [status, order]);
      assert.equal((await one(pg, "select count(*)::int n from customer_communication_jobs where kind in ('shipping','delivery','cancellation')")).n, 0);
      for (const status of ['Shipped', 'Shipped', 'Delivered', 'Shipped', 'Canceled']) await pg.query('update print_fulfillments set supplier_status=$1 where order_id=$2', [status, order]);
      assert.equal((await one(pg, "select count(*)::int n from customer_communication_jobs where kind in ('shipping','delivery','cancellation')")).n, 3);
    });
    await t.test('lease fence, early delivery receipt, bounced terminal monotonicity and hash conflict', async () => {
      const job = await one(pg, 'select * from communications_claim(false)');
      assert.equal((await pg.query('select * from communications_begin_send($1,$2,$3)', [job.id, randomUUID(), '{}'])).rows.length, 0);
      const begun = await one(pg, 'select * from communications_begin_send($1,$2,$3)', [job.id, job.lease_token, '{"subject":"fixture"}']);
      assert.ok(begun.first_attempt_at);
      await assert.rejects(pg.query('update customer_communication_jobs set provider_request_key=$1 where id=$2', ['new-key', job.id]), /communications_identity_immutable/);
      const emailId = randomUUID();
      await pg.query("select communications_receive_event('msg_early',$1,$2,'email.delivered',now())", ['a'.repeat(64), emailId]);
      assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [job.id, randomUUID(), emailId])).ok, false);
      assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [job.id, job.lease_token, emailId])).ok, true);
      assert.equal((await one(pg, 'select status from customer_communication_jobs where id=$1', [job.id])).status, 'delivered');
      await pg.query("select communications_receive_event('msg_bounce',$1,$2,'email.bounced',now())", ['b'.repeat(64), emailId]);
      await pg.query("select communications_receive_event('msg_early',$1,$2,'email.delivered',now())", ['a'.repeat(64), emailId]);
      assert.equal((await one(pg, 'select status from customer_communication_jobs where id=$1', [job.id])).status, 'bounced');
      await assert.rejects(pg.query("select communications_receive_event('msg_early',$1,$2,'email.delivered',now())", ['c'.repeat(64), emailId]), /communications_event_conflict/);
      assert.equal((await one(pg, 'select count(*)::int n from communication_webhook_events')).n, 2);
    });
    await t.test('expired running lease reclaims same key; stale worker cannot finalize; retries bounded', async () => {
      const job = await one(pg, 'select * from communications_claim(false)');
      await pg.query("update customer_communication_jobs set lease_until=now()-interval '1 minute' where id=$1", [job.id]);
      const fresh = await one(pg, 'select * from communications_claim(false)');
      assert.equal(fresh.id, job.id); assert.notEqual(fresh.lease_token, job.lease_token);
      assert.equal(fresh.provider_request_key, job.provider_request_key);
      assert.equal((await one(pg, "select communications_finish($1,$2,'retry',null,'resend_transport_ambiguous') ok", [job.id, job.lease_token])).ok, false);
      await pg.query('update customer_communication_jobs set attempt_count=5,lease_until=now() where id=$1', [job.id]);
      await pg.query('select * from communications_claim(false)');
      assert.equal((await one(pg, 'select status from customer_communication_jobs where id=$1', [job.id])).status, 'review');
      const old = await one(pg, "insert into customer_communication_jobs(order_id,kind,source_key,recipient,livemode,status,first_attempt_at) values($1,'confirmation','old-window','verified@example.test',false,'retry',now()-interval '23 hours') returning id", [order]);
      await pg.query('select * from communications_claim(false)');
      assert.equal((await one(pg, 'select status from customer_communication_jobs where id=$1', [old.id])).status, 'review');
    });
    await t.test('bounded worker uses mocked REST and durable idempotent owner alerts', async () => {
      await pg.exec("update customer_communication_jobs set lease_until=now(),next_attempt_at=now() where status='running'");
      const env = { APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture', RESEND_FROM_EMAIL: 'mail@sandbox.test',
        RESEND_DOMAIN_VERIFIED: 'true', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_SANDBOX_RECIPIENTS: 'verified@example.test,owner@example.test',
        RESEND_NONPRODUCTION_DOMAINS: 'sandbox.test', RESEND_PRODUCTION_DOMAIN: 'production.test', COMMUNICATIONS_OWNER_EMAIL: 'owner@example.test', APP_ORIGIN: 'https://app.test' };
      let sent = 0;
      const result = await runCommunicationsWorkerOnce({ client: clientFor(pg), env, maxJobs: 10,
        fetch: async (url, request) => { assert.equal(url, 'https://api.resend.com/emails'); assert.ok(request.headers['idempotency-key']); sent++;
          return { ok: true, json: async () => ({ id: randomUUID() }) }; } });
      assert.ok(result.processed>0); assert.ok(sent>0);
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      assert.equal((await one(pg, "select count(*)::int n from (select source_job_id from customer_communication_jobs where kind='operations' group by source_job_id having count(*)>1) d")).n, 0);
      for (const j of (await pg.query("select request_payload from customer_communication_jobs where kind='operations' and request_payload is not null")).rows) {
        assert.ok(!JSON.stringify(j.request_payload).includes(order)); assert.ok(!JSON.stringify(j.request_payload).includes('verified@example.test'));
      }
    });
    await t.test('tables and functions are service-only', async () => {
      for (const role of ['anon', 'authenticated']) {
        await pg.exec(`set role ${role}`);
        for (const table of ['customer_communication_jobs', 'communication_job_versions', 'communication_webhook_events']) await assert.rejects(pg.query(`select * from ${table}`), /permission denied/);
        await assert.rejects(pg.query('select * from communications_claim(false)'), /permission denied/);
        await pg.exec('reset role');
      }
      await pg.exec('set role service_role');
      assert.ok((await pg.query('select * from customer_communication_jobs')).rows.length>0);
      await pg.exec('reset role');
    });
  } finally { await pg.close(); }
});