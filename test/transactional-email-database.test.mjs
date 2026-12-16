import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const migration = '202612130001_transactional_email_templates.sql';
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
const count = async (pg, order, kind) => (await one(pg,
  'select count(*)::int n from customer_communication_jobs where order_id=$1 and kind=$2', [order, kind])).n;
const job = (pg, order, kind) => one(pg,
  'select * from customer_communication_jobs where order_id=$1 and kind=$2', [order, kind]);

async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= '202612060019_supplier_lifecycle.sql').sort();
  for (const name of names) await pg.exec((await readFile(new URL(name, directory), 'utf8'))
    .replace('create extension if not exists pgcrypto;', ''));
  await pg.exec(await readFile(new URL('202612120004_digital_copy_price.sql', directory), 'utf8'));
  return pg;
}

async function fixture(pg, items = []) {
  const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
  const order = (await one(pg, `insert into gallery_orders(session_id,items,subtotal_cents,discount_cents,total_cents,shipping_cents)
    values($1,$2,10000,1000,9000,750) returning id`, [session, JSON.stringify(items)])).id;
  return { session, order };
}
async function settle(pg, order, { recipient = 'buyer@example.test', status = 'paid' } = {}) {
  await pg.exec('begin');
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,
    settled_cents,merchandise_cents,shipping_cents,tax_cents,status)
    values($1,$2,'stripe-fixture',false,'usd',10550,9000,750,800,$3)`, [order, `pi_${order}`, status]);
  if (recipient) await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation',$2)", [order, recipient]);
  assert.equal(await count(pg, order, 'confirmation'), 0, 'deferred payment sees contact at commit');
  await pg.exec('commit');
}
async function version(pg, session, { available = false, master = false } = {}) {
  const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Pet',
    JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
      mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const art = randomUUID();
  const path = `${session}/${art}/master.png`;
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    generation_status,master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,'oil-0','fixture','fixture','ready',$5,$6,3600,4800)`,
  [art, photo.pet_id, photo.id, session, path, `${session}/${art}/preview.webp`]);
  const id = (await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
    master_storage_path,preview_storage_path,width_px,height_px)
    select id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px
    from artworks where id=$1 returning id`, [art])).id;
  await pg.query('insert into artwork_version_availability(artwork_version_id,available) values($1,$2)', [id, available]);
  if (master) await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1)", [path]);
  return { id, path };
}
const item = (v, extra = {}) => ({ artworkVersionId: v.id, designId: 'oil-0', productId: 'oil-0',
  quantity: 1, size: '12 × 16', frame: 'oak', petName: 'Pet', digitalAddon: true, digitalAddonPriceCents: 1500, ...extra });
async function setItems(pg, order, items) {
  // Order items are immutable even before payment: create a new snapshot using
  // the fixture session after its artwork versions have been prepared.
  return (await one(pg, `insert into gallery_orders(session_id,items,subtotal_cents,discount_cents,total_cents,shipping_cents)
    select session_id,$2,subtotal_cents,discount_cents,total_cents,shipping_cents from gallery_orders where id=$1 returning id`,
  [order, JSON.stringify(items)])).id;
}
async function bind(pg, order) {
  const supplier = randomUUID();
  await pg.query(`insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status,shipping_address)
    values($1,false,$2,'artelo-fixture','submitted',$3)`, [order, supplier,
    JSON.stringify({ country: 'US', state: 'CA', zipcode: '94107', street1: '1 Test St', street2: null, city: 'San Francisco', name: 'Buyer' })]);
  return supplier;
}
async function poll(pg, order, supplier, snapshot, eventId = randomUUID()) {
  // Receipt is a trusted service RPC after external HMAC verification, not a
  // direct status mutation. The receipt only schedules the authenticated GET.
  await pg.exec('set role service_role');
  try {
    await pg.query("select supplier_receive_event('artelo-fixture',false,$1,$2,$3,$4)",
      [eventId, supplier, snapshot.status, 'a'.repeat(64)]);
    const claims = (await one(pg, "select supplier_claim_status('artelo-fixture',false,25) data")).data;
    const claim = claims.find(c => c.orderId === order);
    assert.ok(claim);
    await pg.query("select supplier_finish_status($1,$2,'artelo-fixture',false,clock_timestamp(),$3,false)",
      [order, claim.token, JSON.stringify(snapshot)]);
  } finally { await pg.exec('reset role'); }
}

test('transactional email v3: real migrations, immutable snapshots, readiness, supplier evidence and durable receipts', async t => {
  const pg = await boot();
  try {
    const legacy = await fixture(pg);
    await settle(pg, legacy.order);
    const legacyJob = await job(pg, legacy.order, 'confirmation');
    await pg.exec(await readFile(new URL(migration, directory), 'utf8'));

    await t.test('additive migration leaves historical jobs v1, empty snapshots and null timestamps', async () => {
      const saved = await job(pg, legacy.order, 'confirmation');
      assert.equal(saved.id, legacyJob.id);
      assert.equal(saved.template_version, 1);
      assert.deepEqual(saved.email_data, {});
      assert.equal(saved.accepted_at, null);
      assert.equal(saved.delivered_at, null);
      assert.equal(saved.failed_at, null);
      assert.equal(await count(pg, legacy.order, 'digital'), 0);
      assert.equal((await one(pg, 'select digital_addon_price_cents from cart_settings')).digital_addon_price_cents, 1500);
    });

    await t.test('paid insertion confirms independently of fulfillment, once, with exact v3 snapshot', async () => {
      const f = await fixture(pg, [{ designId: 'oil-0', quantity: 2, digitalAddon: false }]);
      await settle(pg, f.order);
      const saved = await job(pg, f.order, 'confirmation');
      assert.equal(saved.template_version, 3);
      assert.equal(saved.recipient, 'buyer@example.test');
      assert.equal(saved.source_key.startsWith('payment:'), true);
      const created = (await one(pg, 'select created_at from gallery_orders where id=$1', [f.order])).created_at;
      assert.equal(Date.parse(saved.email_data.createdAt), created.getTime());
      assert.deepEqual(saved.email_data, { items: [{ designId: 'oil-0', quantity: 2, digitalAddon: false, designName: 'Oil 1' }],
        orderNumber: `GC-${f.order.slice(0, 8).toUpperCase()}`, createdAt: saved.email_data.createdAt,
        subtotalCents: 10000, discountCents: 1000, shippingCents: 750, taxCents: 800, totalCents: 10550,
        currency: 'usd', shippingAddress: null, shipments: [] });
      await pg.query('select communications_enqueue($1,$2,$3)', [f.order, 'confirmation', saved.source_key]);
      assert.equal(await count(pg, f.order, 'confirmation'), 1);
      assert.equal((await one(pg, 'select count(*)::int n from print_fulfillments where order_id=$1', [f.order])).n, 0);
      await assert.rejects(pg.query("update customer_communication_jobs set email_data='{}' where id=$1", [saved.id]), /communications_identity_immutable/);
      for (const field of ['template_version', 'provider_request_key', 'recipient', 'source_key']) {
        const value = field === 'template_version' ? 1 : 'changed';
        await assert.rejects(pg.query(`update customer_communication_jobs set ${field}=$2 where id=$1`, [saved.id, value]), /communications_identity_immutable/);
      }
      await pg.exec("update designs set name='Changed catalog title' where id='oil-0'");
      assert.deepEqual((await job(pg, f.order, 'confirmation')).email_data, saved.email_data);
      await pg.exec("update designs set name='Oil 1' where id='oil-0'");
      const missing = await fixture(pg);
      await settle(pg, missing.order, { recipient: null });
      assert.equal((await job(pg, missing.order, 'confirmation')).status, 'review');
      const unpaid = await fixture(pg);
      await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','buyer@example.test')", [unpaid.order]);
      assert.equal(await count(pg, unpaid.order, 'confirmation'), 0);
      await pg.exec('begin');
      await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents)
        values($1,$2,'fixture',false,'usd',100,100,0,0)`, [unpaid.order, `pi_${unpaid.order}`]);
      await pg.exec('rollback');
      assert.equal(await count(pg, unpaid.order, 'confirmation'), 0);
    });

    await t.test('digital waits for ALL paid purchased masters; availability and storage deduplicate', async () => {
      const f = await fixture(pg);
      const a = await version(pg, f.session);
      const b = await version(pg, f.session, { available: true });
      const physical = await version(pg, f.session);
      f.order = await setItems(pg, f.order, [item(a), item(b), item(physical, { digitalAddon: false })]);
      await settle(pg, f.order);
      assert.equal(await count(pg, f.order, 'confirmation'), 1);
      assert.equal(await count(pg, f.order, 'digital'), 0);
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [a.id]);
      assert.equal(await count(pg, f.order, 'digital'), 0);
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1)", [a.path]);
      assert.equal(await count(pg, f.order, 'digital'), 0);
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1)", [b.path]);
      const saved = await job(pg, f.order, 'digital');
      assert.equal(saved.template_version, 3);
      assert.equal(saved.source_key, `digital:${f.order}`);
      assert.deepEqual((await pg.query('select artwork_version_id from communication_job_versions where job_id=$1 order by artwork_version_id', [saved.id]))
        .rows.map(r => r.artwork_version_id), [a.id, b.id].sort());
      assert.equal(saved.email_data.items.length, 3, 'snapshot contains the entire paid order, associations only digital purchases');
      await pg.query('select communications_enqueue_digital($1)', [f.order]);
      await pg.query('update storage.objects set updated_at=now() where name=$1', [b.path]);
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [a.id]);
      assert.equal(await count(pg, f.order, 'digital'), 1);
      assert.deepEqual((await job(pg, f.order, 'digital')).email_data, saved.email_data);
      const immediate = await fixture(pg);
      const ready = await version(pg, immediate.session, { available: true, master: true });
      immediate.order = await setItems(pg, immediate.order, [item(ready)]);
      await settle(pg, immediate.order);
      assert.equal(await count(pg, immediate.order, 'digital'), 1, 'payment path checks already ready masters');
    });

    await t.test('no addon, zero/missing/non-number price, missing version, unavailable/revoked and nonpaid never enqueue digital', async () => {
      for (const extra of [{ digitalAddon: false }, { digitalAddonPriceCents: 0 }, { digitalAddonPriceCents: null },
        { digitalAddonPriceCents: '1500' }, { artworkVersionId: null }]) {
        const f = await fixture(pg);
        const v = await version(pg, f.session, { available: true, master: true });
        f.order = await setItems(pg, f.order, [item(v, extra)]);
        await settle(pg, f.order);
        await pg.query('select communications_enqueue_digital($1)', [f.order]);
        await pg.query('update storage.objects set updated_at=now() where name=$1', [v.path]);
        assert.equal(await count(pg, f.order, 'digital'), 0);
      }
      const revoked = await fixture(pg);
      const v = await version(pg, revoked.session, { master: true });
      revoked.order = await setItems(pg, revoked.order, [item(v)]);
      await settle(pg, revoked.order);
      await pg.exec('begin');
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [v.id]);
      await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [v.id]);
      await pg.exec('commit');
      assert.equal(await count(pg, revoked.order, 'digital'), 0, 'deferred trigger rechecks final availability');
      const nonpaid = await fixture(pg);
      const ready = await version(pg, nonpaid.session, { available: true, master: true });
      nonpaid.order = await setItems(pg, nonpaid.order, [item(ready)]);
      await settle(pg, nonpaid.order, { status: 'disputed' });
      await pg.query('select communications_enqueue($1,$2,$3)', [nonpaid.order, 'digital', 'bypass']);
      assert.equal(await count(pg, nonpaid.order, 'digital'), 0);
      const wrongBucket = await fixture(pg);
      const absent = await version(pg, wrongBucket.session, { available: true });
      wrongBucket.order = await setItems(pg, wrongBucket.order, [item(absent)]);
      await settle(pg, wrongBucket.order);
      await pg.query("insert into storage.objects(bucket_id,name) values('other',$1),('artworks',$2)", [absent.path, absent.path.replace('master.png', 'preview.webp')]);
      assert.equal(await count(pg, wrongBucket.order, 'digital'), 0);
    });

    await t.test('only checked bound supplier snapshot with tracking authorizes single v3 shipping', async () => {
      const f = await fixture(pg);
      await settle(pg, f.order);
      const supplier = await bind(pg, f.order);
      await pg.query("update print_fulfillments set supplier_status='Shipped' where order_id=$1", [f.order]);
      assert.equal(await count(pg, f.order, 'shipping'), 0);
      await poll(pg, f.order, supplier, { status: 'Shipped', shipments: [] });
      assert.equal(await count(pg, f.order, 'shipping'), 0, 'status alone is not tracking evidence');
      const packageData = { key: createHash('sha256').update(supplier).digest('hex'), carrier: 'USPS',
        trackingNumber: 'TRACK-1', trackingUrl: 'https://tools.usps.com/TRACK-1', privateSupplierField: 'not-for-email' };
      const snapshot = { status: 'Shipped', shippingStatus: 'In Transit', shipments: [packageData], privateRawBody: 'secret' };
      await poll(pg, f.order, supplier, snapshot, 'shipping-receipt');
      const saved = await job(pg, f.order, 'shipping');
      assert.equal(saved.template_version, 3);
      assert.equal(saved.source_key, `fulfillment:${f.order}:shipping`);
      assert.deepEqual(saved.email_data.shipments, [{ carrier: packageData.carrier,
        trackingNumber: packageData.trackingNumber, trackingUrl: packageData.trackingUrl }]);
      assert.equal(saved.email_data.shippingAddress.street1, '1 Test St');
      assert.ok(!JSON.stringify(saved.email_data).includes('private'));
      await pg.query("select supplier_receive_event('artelo-fixture',false,'shipping-receipt',$1,'Shipped',$2)", [supplier, 'a'.repeat(64)]);
      await poll(pg, f.order, supplier, snapshot);
      await poll(pg, f.order, supplier, { status: 'Delivered', shipments: [] });
      assert.equal(await count(pg, f.order, 'shipping'), 1);
      assert.equal(await count(pg, f.order, 'delivery'), 1);
      assert.equal((await job(pg, f.order, 'delivery')).template_version, 1);
      assert.deepEqual((await job(pg, f.order, 'shipping')).email_data, saved.email_data);
      const fallback = await fixture(pg);
      await settle(pg, fallback.order);
      const bound = await bind(pg, fallback.order);
      await pg.query(`insert into shipments(order_id,provider,integration_key,external_shipment_id,tracking_number,carrier,status)
        values($1,'artelo','artelo-fixture','fallback','TRACK-OLD','UPS','shipped')`, [fallback.order]);
      await poll(pg, fallback.order, bound, { status: 'Delivered', shipments: [] });
      assert.equal((await job(pg, fallback.order, 'shipping')).email_data.shipments[0].trackingNumber, 'TRACK-OLD');
      const rebound = await fixture(pg);
      await settle(pg, rebound.order);
      await bind(pg, rebound.order);
      await pg.query(`update supplier_order_progress set snapshot=$2,last_checked_at=now(),claimed_supplier_order_id='wrong-binding'
        where order_id=$1`, [rebound.order, JSON.stringify(snapshot)]);
      assert.equal(await count(pg, rebound.order, 'shipping'), 0);
      await pg.query("update print_fulfillments set supplier_status='Canceled' where order_id=$1", [rebound.order]);
      assert.equal((await job(pg, rebound.order, 'cancellation')).template_version, 1);
    });

    await t.test('payload/lease/retry identity preserved; receipt timestamps write once and survive severity replay', async () => {
      const claimed = await one(pg, 'select * from communications_claim(false)');
      const payload = { subject: 'Fixture', html: '<p>Snapshot</p>' };
      assert.equal((await pg.query('select * from communications_begin_send($1,$2,$3)', [claimed.id, randomUUID(), JSON.stringify(payload)])).rows.length, 0);
      const begun = await one(pg, 'select * from communications_begin_send($1,$2,$3)', [claimed.id, claimed.lease_token, JSON.stringify(payload)]);
      await assert.rejects(pg.query("update customer_communication_jobs set request_payload='{}' where id=$1", [claimed.id]), /communications_identity_immutable/);
      await assert.rejects(pg.query('update customer_communication_jobs set attempt_count=0 where id=$1', [claimed.id]), /communications_identity_immutable/);
      const provider = randomUUID();
      await pg.query("select communications_receive_event('early-delivery',$1,$2,'email.delivered',now())", ['b'.repeat(64), provider]);
      assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [claimed.id, randomUUID(), provider])).ok, false);
      assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [claimed.id, claimed.lease_token, provider])).ok, true);
      const accepted = await one(pg, 'select * from customer_communication_jobs where id=$1', [claimed.id]);
      assert.equal(accepted.status, 'delivered');
      assert.ok(accepted.accepted_at && accepted.delivered_at);
      assert.ok(accepted.delivered_at >= accepted.accepted_at);
      assert.equal(accepted.failed_at, null);
      assert.deepEqual(accepted.request_payload, payload);
      assert.equal(accepted.first_attempt_at.getTime(), begun.first_attempt_at.getTime());
      await pg.query("select communications_receive_event('late-failure',$1,$2,'email.failed',now())", ['c'.repeat(64), provider]);
      await pg.query("select communications_receive_event('late-bounce',$1,$2,'email.bounced',now())", ['d'.repeat(64), provider]);
      const bounced = await one(pg, 'select * from customer_communication_jobs where id=$1', [claimed.id]);
      assert.equal(bounced.status, 'bounced');
      assert.ok(bounced.failed_at);
      await pg.query("select communications_receive_event('early-delivery',$1,$2,'email.delivered',now())", ['b'.repeat(64), provider]);
      await pg.query("select communications_receive_event('older-sent',$1,$2,'email.sent',now()-interval '1 hour')", ['e'.repeat(64), provider]);
      const replay = await one(pg, 'select * from customer_communication_jobs where id=$1', [claimed.id]);
      for (const field of ['accepted_at', 'delivered_at', 'failed_at']) {
        assert.equal(replay[field].getTime(), bounced[field].getTime());
        await assert.rejects(pg.query(`update customer_communication_jobs set ${field}=null where id=$1`, [claimed.id]), /communications_identity_immutable/);
      }
      const retry = await one(pg, 'select * from communications_claim(false)');
      await pg.query("update customer_communication_jobs set lease_until=now()-interval '1 minute' where id=$1", [retry.id]);
      const fresh = await one(pg, 'select * from communications_claim(false)');
      assert.equal(fresh.id, retry.id);
      assert.equal(fresh.provider_request_key, retry.provider_request_key);
      assert.notEqual(fresh.lease_token, retry.lease_token);
      await pg.query('update customer_communication_jobs set attempt_count=5,lease_until=now() where id=$1', [fresh.id]);
      await pg.query('select * from communications_claim(false)');
      assert.equal((await one(pg, 'select status from customer_communication_jobs where id=$1', [fresh.id])).status, 'review');
    });

    await t.test('versions 1/2 operations remain valid; new entry points and snapshots service-only with RLS', async () => {
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      await pg.exec("insert into operations_alerts(alert_key,code,livemode) values('business:fixture','fixture',false)");
      await pg.query("select communications_queue_alerts('owner@example.test',false)");
      assert.deepEqual((await pg.query("select distinct template_version from customer_communication_jobs where kind='operations' order by template_version"))
        .rows.map(r => r.template_version), [1, 2]);
      assert.equal((await one(pg, "select relrowsecurity from pg_class where oid='customer_communication_jobs'::regclass")).relrowsecurity, true);
      for (const role of ['anon', 'authenticated']) {
        await pg.exec(`set role ${role}`);
        try {
          for (const table of ['customer_communication_jobs', 'communication_job_versions', 'communication_webhook_events']) {
            await assert.rejects(pg.query(`select * from ${table}`), /permission denied/);
          }
          for (const sql of ['select communications_enqueue_digital($1)', 'select communications_digital_ready($1)',
            "select communications_enqueue($1,'shipping','bypass')", 'select * from communications_claim(false)']) {
            await assert.rejects(pg.query(sql, sql.includes('$1') ? [legacy.order] : []), /permission denied/);
          }
        } finally { await pg.exec('reset role'); }
      }
      const functions = (await pg.query(`select p.oid::regprocedure::text name from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where n.nspname='public' and p.proname like 'communications_%' and has_function_privilege('authenticated',p.oid,'EXECUTE')`)).rows;
      assert.deepEqual(functions, []);
      await pg.exec('set role service_role');
      assert.ok((await pg.query('select email_data from customer_communication_jobs')).rows.length);
      await pg.exec('reset role');
    });
  } finally { await pg.close(); }
});