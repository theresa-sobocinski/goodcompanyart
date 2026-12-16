import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { buildTransactionalCommunication } from '../customer-communications.mjs';

const directory = new URL('../supabase/migrations/', import.meta.url);
const upgrade = '202612130003_transactional_email_delivery.sql';
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select null::uuid$$;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
  for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql') && n < upgrade).sort()) {
    await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace(/create extension if not exists pgcrypto;/gi, ''));
  }
  return pg;
}
async function version(pg, session, ready = false) {
  const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Pet',
    JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
      mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const art = randomUUID(), path = `${session}/${art}/master.png`;
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    generation_status,master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,'oil-0','fixture','fixture','ready',$5,$6,3600,4800)`,
  [art, photo.pet_id, photo.id, session, path, `${session}/${art}/preview.webp`]);
  const id = (await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
    master_storage_path,preview_storage_path,width_px,height_px)
    select id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px
    from artworks where id=$1 returning id`, [art])).id;
  await pg.query('insert into artwork_version_availability(artwork_version_id,available) values($1,$2)', [id, ready]);
  if (ready) await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1)", [path]);
  return { id, path };
}
async function fixture(pg, readiness = [true, false, false], overrides = {}) {
  const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
  const versions = [];
  for (const ready of readiness) versions.push(await version(pg, session, ready));
  const items = versions.map(v => ({ artworkVersionId: v.id, designId: 'oil-0', quantity: 1,
    digitalAddon: true, digitalAddonPriceCents: 1500, ...overrides }));
  const order = (await one(pg, 'insert into gallery_orders(session_id,items) values($1,$2) returning id', [session, JSON.stringify(items)])).id;
  await pg.exec('begin');
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,
    settled_cents,merchandise_cents,shipping_cents,tax_cents,status)
    values($1,$2,'fixture',false,'usd',10000,10000,0,0,'paid')`, [order, `pi_${order}`]);
  await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','buyer@example.test')", [order]);
  await pg.exec('commit');
  return { order, versions };
}
const jobs = async (pg, order, kind) => (await pg.query('select * from customer_communication_jobs where order_id=$1 and kind=$2 order by created_at,id', [order, kind])).rows;
async function claim(pg, id) {
  // Isolate one target so real claim semantics aren't masked by previous fixtures.
  await pg.query("update customer_communication_jobs set next_attempt_at=now()+interval '1 day' where status in ('queued','retry','running') and id<>$1", [id]);
  await pg.query('update customer_communication_jobs set next_attempt_at=now(),lease_until=now() where id=$1', [id]);
  return one(pg, 'select * from communications_claim(false)');
}
const prepare = (pg, j) => one(pg, 'select * from communications_prepare_transactional($1,$2)', [j.id, j.lease_token]);
async function accept(pg, j, earlyDelivery = false) {
  await pg.query('select * from communications_begin_send($1,$2,$3)', [j.id, j.lease_token, JSON.stringify({ subject: 'Frozen', text: 'fixture' })]);
  const provider = randomUUID();
  if (earlyDelivery) await pg.query("select communications_receive_event($1,$2,$3,'email.delivered',now())", [randomUUID(), 'a'.repeat(64), provider]);
  assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [j.id, j.lease_token, provider])).ok, true);
  return provider;
}
async function ready(pg, v) {
  await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [v.id]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1) on conflict(bucket_id,name) do update set updated_at=now()", [v.path]);
}

test('shipping correction: checked Shipped only, arrival supersession and immutable attempted jobs', async t => {
  const pg = await boot();
  try {
    for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql') && n >= upgrade).sort()) {
      await pg.exec(await readFile(new URL(name, directory), 'utf8'));
    }
    async function supplierFixture() {
      const f = await fixture(pg, []);
      const integration = `shipping-correction-${f.order}`;
      await pg.query(`insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status)
        values($1,false,$2,$3,'submitted')`, [f.order, `supplier-${f.order}`, integration]);
      return { ...f, integration };
    }
    async function finish(f, status, packages = true) {
      await pg.query('update supplier_order_progress set next_poll_at=now() where order_id=$1', [f.order]);
      const claims = (await one(pg, 'select supplier_claim_status($1,false,25) data', [f.integration])).data;
      const token = claims.find(c => c.orderId === f.order)?.token;
      assert.ok(token);
      await pg.query('select supplier_finish_status($1,$2,$3,false,clock_timestamp(),$4,false)',
        [f.order, token, f.integration, JSON.stringify({ status, shipments: packages ? [{
          key: 'a'.repeat(64), carrier: 'UPS', trackingNumber: 'TRACK',
          trackingUrl: 'https://www.ups.com/track?tracknum=TRACK' }] : [] })]);
    }
    await t.test('first-observed Delivered queues only arrival, including replay and explicit enqueue', async () => {
      for (const packages of [true, false]) {
        const f = await supplierFixture();
        await finish(f, 'Delivered', packages);
        const arrival = (await jobs(pg, f.order, 'delivery'))[0];
        assert.equal(arrival.template_version, 4);
        assert.equal((await jobs(pg, f.order, 'shipping')).length, 0);
        await finish(f, 'Delivered', packages);
        await pg.query("select communications_enqueue($1,'shipping','manual-bypass')", [f.order]);
        assert.deepEqual(await jobs(pg, f.order, 'delivery'), [arrival]);
        assert.equal((await jobs(pg, f.order, 'shipping')).length, 0);
      }
    });
    await t.test('checked Shipped still queues once and requires tracking', async () => {
      const f = await supplierFixture();
      await finish(f, 'Shipped', false);
      assert.equal((await jobs(pg, f.order, 'shipping')).length, 0);
      await finish(f, 'Shipped');
      const shipping = (await jobs(pg, f.order, 'shipping'))[0];
      assert.equal(shipping.template_version, 4);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 0);
      await finish(f, 'Shipped');
      assert.deepEqual(await jobs(pg, f.order, 'shipping'), [shipping]);
    });
    await t.test('arrival retires never-attempted queued or leased shipping without changing identity', async () => {
      for (const leased of [false, true]) {
        const f = await supplierFixture();
        await finish(f, 'Shipped');
        let shipping = (await jobs(pg, f.order, 'shipping'))[0];
        if (leased) shipping = await prepare(pg, await claim(pg, shipping.id));
        await finish(f, 'Delivered');
        const held = (await jobs(pg, f.order, 'shipping'))[0];
        assert.equal(held.status, 'review');
        assert.equal(held.failure_code, 'shipping_superseded_by_delivery');
        assert.equal(held.lease_token, null);
        for (const field of ['id', 'source_key', 'provider_request_key', 'email_data', 'request_payload', 'first_attempt_at']) {
          assert.deepEqual(held[field], shipping[field]);
        }
        if (leased) {
          assert.equal(await one(pg, 'select * from communications_begin_send($1,$2,$3)',
            [shipping.id, shipping.lease_token, '{}']), undefined);
        }
        assert.equal((await jobs(pg, f.order, 'delivery')).length, 1);
        await finish(f, 'Delivered');
        assert.deepEqual(await jobs(pg, f.order, 'shipping'), [held]);
      }
    });
    await t.test('arrival preserves accepted and ambiguous attempted shipping payloads and keys', async () => {
      for (const outcome of ['accepted', 'retry']) {
        const f = await supplierFixture();
        await finish(f, 'Shipped');
        const shipping = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'shipping'))[0].id));
        await pg.query('select * from communications_begin_send($1,$2,$3)',
          [shipping.id, shipping.lease_token, JSON.stringify({ subject: 'Frozen shipping', text: 'Unchanged' })]);
        await pg.query('select communications_finish($1,$2,$3,$4,$5)',
          [shipping.id, shipping.lease_token, outcome, outcome === 'accepted' ? randomUUID() : null,
            outcome === 'retry' ? 'resend_transport_ambiguous' : null]);
        const before = (await jobs(pg, f.order, 'shipping'))[0];
        await finish(f, 'Delivered');
        assert.deepEqual(await jobs(pg, f.order, 'shipping'), [before]);
        assert.equal((await jobs(pg, f.order, 'delivery')).length, 1);
      }
    });
    await t.test('non-$15 purchased version is rendered before its confirmation reservation is accepted', async () => {
      const f = await fixture(pg, [true], { digitalAddonPriceCents: 1000 });
      const c = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'confirmation'))[0].id));
      assert.deepEqual(c.email_data.readyDigitalVersionIds, [f.versions[0].id]);
      const payload = await buildTransactionalCommunication(c, {
        APP_ORIGIN: 'https://thecompanionpiece.com', RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com',
        RESEND_REPLY_TO_EMAIL: 'hello@thecompanionpiece.com', SESSION_HMAC_SECRET: 'fixture-only-secret-at-least-thirty-two-characters',
      });
      for (const body of [payload.html, payload.text]) {
        assert.match(body, /Download artwork/);
        assert.match(body, /Digital copy included/);
        assert.ok(body.includes(`digitalVersion=${f.versions[0].id}`));
      }
      await pg.query('select * from communications_begin_send($1,$2,$3)', [c.id, c.lease_token, JSON.stringify(payload)]);
      await pg.query("select communications_finish($1,$2,'accepted',$3,null)", [c.id, c.lease_token, randomUUID()]);
      assert.equal((await one(pg, 'select status from communication_digital_deliveries where order_id=$1', [f.order])).status, 'accepted');
      assert.equal((await jobs(pg, f.order, 'digital')).length, 0);
    });
  } finally { await pg.close(); }
});

test('durable v4: real additive migrations, per-version reservations, partial readiness and acceptance gates', async t => {
  const pg = await boot();
  try {
    const historical = await fixture(pg, [true]);
    const prior = (await jobs(pg, historical.order, 'confirmation'))[0];
    await pg.exec(await readFile(new URL(upgrade, directory), 'utf8'));
    await t.test('no migration backfill and legacy anchor cannot trigger new digital', async () => {
      assert.deepEqual((await jobs(pg, historical.order, 'confirmation'))[0], prior);
      await pg.query('select communications_enqueue_digital($1)', [historical.order]);
      assert.equal((await jobs(pg, historical.order, 'digital')).length, 1, 'existing v3 job unchanged, no new fallback');
      assert.equal((await one(pg, 'select count(*)::int n from communication_digital_deliveries')).n, 0);
    });
    await t.test('confirmation prepares partial ready inclusion once; later ready versions wait for acceptance', async () => {
      const f = await fixture(pg);
      let c = (await jobs(pg, f.order, 'confirmation'))[0];
      assert.equal(c.template_version, 4);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 0);
      c = await claim(pg, c.id);
      assert.equal(await prepare(pg, { ...c, lease_token: randomUUID() }), undefined);
      await assert.rejects(pg.query('select * from communications_begin_send($1,$2,$3)', [c.id, c.lease_token, '{}']), /communications_prepare_required/);
      c = await prepare(pg, c);
      assert.deepEqual(c.email_data.readyDigitalVersionIds, [f.versions[0].id]);
      assert.deepEqual((await prepare(pg, c)).email_data, c.email_data);
      await assert.rejects(pg.query("update customer_communication_jobs set email_data='{}' where id=$1", [c.id]), /communications_identity_immutable/);
      await ready(pg, f.versions[1]);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 0);
      await accept(pg, c, true);
      let d = (await jobs(pg, f.order, 'digital'))[0];
      assert.ok(d, 'accepted confirmation queues only outstanding ready versions');
      assert.equal(d.template_version, 4);
      d = await prepare(pg, await claim(pg, d.id));
      assert.deepEqual(d.email_data.readyDigitalVersionIds, [f.versions[1].id]);
      await ready(pg, f.versions[2]);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 1, 'no parallel active fallback');
      await accept(pg, d);
      const next = (await jobs(pg, f.order, 'digital')).find(j => j.id !== d.id);
      const prepared = await prepare(pg, await claim(pg, next.id));
      assert.deepEqual(prepared.email_data.readyDigitalVersionIds, [f.versions[2].id]);
      await accept(pg, prepared);
      for (const v of f.versions) await ready(pg, v);
      await pg.query('select communications_enqueue_digital($1)', [f.order]);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 2);
      const deliveries = (await pg.query('select * from communication_digital_deliveries where order_id=$1', [f.order])).rows;
      assert.equal(deliveries.length, 3);
      assert.equal(deliveries.find(r => r.version_id === f.versions[0].id).channel, 'confirmation');
      assert.equal(deliveries.find(r => r.version_id === f.versions[0].id).status, 'delivered');
      await assert.rejects(pg.query('update communication_digital_deliveries set job_id=$1 where order_id=$2', [prepared.id, f.order]), /communications_digital_reservation_immutable/);
      await assert.rejects(pg.query("update communication_digital_deliveries set status='pending' where order_id=$1", [f.order]), /communications_digital_reservation_immutable/);
    });
    await t.test('revoked fallback at prepare cannot lose a later-restored entitlement', async () => {
      const f = await fixture(pg, [false]);
      const c = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'confirmation'))[0].id));
      await ready(pg, f.versions[0]);
      await accept(pg, c);
      const d = (await jobs(pg, f.order, 'digital'))[0];
      await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [f.versions[0].id]);
      const held = await prepare(pg, await claim(pg, d.id));
      assert.equal(held.status, 'review');
      assert.deepEqual(held.email_data.readyDigitalVersionIds, []);
      await ready(pg, f.versions[0]);
      const replacement = (await jobs(pg, f.order, 'digital')).find(j => j.id !== held.id);
      assert.ok(replacement);
      const p = await prepare(pg, await claim(pg, replacement.id));
      assert.deepEqual(p.email_data.readyDigitalVersionIds, [f.versions[0].id]);
      // A failed/ambiguous send holds the SAME pending reservation for recovery.
      await pg.query("select communications_finish($1,$2,'review',null,'template_configuration_invalid')", [p.id, p.lease_token]);
      await ready(pg, f.versions[0]);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 2);
      const pending = await one(pg, 'select * from communication_digital_deliveries where order_id=$1', [f.order]);
      assert.equal(pending.status, 'pending');
      assert.equal(pending.job_id, p.id);
    });
    await t.test('prepared confirmation survives reclaim and readiness changes without changing frozen request', async () => {
      const f = await fixture(pg, [false]);
      let c = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'confirmation'))[0].id));
      assert.deepEqual(c.email_data.readyDigitalVersionIds, []);
      const payload = { subject: 'Exact original', text: 'No digital yet' };
      await pg.query('select * from communications_begin_send($1,$2,$3)', [c.id, c.lease_token, JSON.stringify(payload)]);
      await ready(pg, f.versions[0]);
      const reclaimed = await claim(pg, c.id);
      assert.notEqual(reclaimed.lease_token, c.lease_token);
      assert.equal(await prepare(pg, c), undefined);
      c = await prepare(pg, reclaimed);
      assert.deepEqual(c.email_data.readyDigitalVersionIds, []);
      assert.deepEqual(c.request_payload, payload);
      await pg.query("select communications_finish($1,$2,'accepted',$3,null)", [c.id, c.lease_token, randomUUID()]);
      assert.equal((await jobs(pg, f.order, 'digital')).length, 1);
    });
    await t.test('no readiness entitlement from opt-out, malformed price, preview-only or revoked availability', async () => {
      for (const overrides of [{ digitalAddon: false }, { digitalAddonPriceCents: 0 }, { digitalAddonPriceCents: '1500' }, { digitalAddonPriceCents: null }]) {
        const f = await fixture(pg, [true], overrides);
        const c = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'confirmation'))[0].id));
        assert.deepEqual(c.email_data.readyDigitalVersionIds, []);
        await accept(pg, c);
        assert.equal((await jobs(pg, f.order, 'digital')).length, 0);
      }
      const f = await fixture(pg, [false]);
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [f.versions[0].id]);
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1)", [f.versions[0].path.replace('master.png', 'preview.webp')]);
      assert.equal((await pg.query('select * from communications_ready_versions($1)', [f.order])).rows.length, 0);
      await ready(pg, f.versions[0]);
      await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [f.versions[0].id]);
      assert.equal((await pg.query('select * from communications_ready_versions($1)', [f.order])).rows.length, 0);
    });
    await t.test('delivery requires checked bound Delivered snapshot, never direct status', async () => {
      const f = await fixture(pg, []);
      await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status) values($1,false,'supplier','fixture','submitted')", [f.order]);
      await pg.query("update print_fulfillments set supplier_status='Delivered' where order_id=$1", [f.order]);
      await pg.query("select communications_enqueue($1,'delivery','bypass')", [f.order]);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 0);
      await pg.query(`update supplier_order_progress set last_checked_at=now(),claimed_supplier_order_id='wrong',snapshot='{"status":"Delivered","shipments":[]}' where order_id=$1`, [f.order]);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 0);
      await pg.query("update supplier_order_progress set claimed_supplier_order_id='supplier' where order_id=$1", [f.order]);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 0, 'claim identity is not completed-check evidence');
      const claims = (await one(pg, "select supplier_claim_status('fixture',false,25) data")).data;
      const token = claims.find(c => c.orderId === f.order).token;
      await pg.query("select supplier_finish_status($1,$2,'fixture',false,clock_timestamp(),$3,false)",
        [f.order, token, JSON.stringify({ status: 'Delivered', shipments: [] })]);
      const saved = (await jobs(pg, f.order, 'delivery'))[0];
      assert.equal(saved.template_version, 4);
      assert.ok(Array.isArray(saved.email_data.items));
      await pg.query("select communications_enqueue($1,'delivery',$2)", [f.order, saved.source_key]);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 1);
    });
    await t.test('service-only RPC/table ACLs and internal enqueue cannot bypass wrapper', async () => {
      for (const role of ['anon', 'authenticated']) {
        await pg.exec(`set role ${role}`);
        try {
          await assert.rejects(pg.query('select * from communication_digital_deliveries'), /permission denied/);
          await assert.rejects(pg.query('select * from communications_prepare_transactional($1,$2)', [randomUUID(), randomUUID()]), /permission denied/);
          await assert.rejects(pg.query('select * from communications_ready_versions($1)', [historical.order]), /permission denied/);
        } finally { await pg.exec('reset role'); }
      }
      await pg.exec('set role service_role');
      try {
        await assert.rejects(pg.query("select communications_enqueue_internal($1,'delivery','bypass')", [historical.order]), /permission denied/);
        assert.equal((await pg.query('select * from communications_prepare_transactional($1,$2)', [randomUUID(), randomUUID()])).rows.length, 0);
      } finally { await pg.exec('reset role'); }
    });
    await t.test('checked shipping upgrades to v4; a new supplier claim cannot reuse old Delivered evidence', async () => {
      const f = await fixture(pg, []);
      await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status) values($1,false,'first-supplier','binding-fixture','submitted')", [f.order]);
      let claims = (await one(pg, "select supplier_claim_status('binding-fixture',false,25) data")).data;
      await pg.query("select supplier_finish_status($1,$2,'binding-fixture',false,clock_timestamp(),$3,false)",
        [f.order, claims.find(c => c.orderId === f.order).token, JSON.stringify({ status: 'Shipped', shipments: [{
          key: 'a'.repeat(64), carrier: 'USPS', trackingNumber: 'TRACK', trackingUrl: 'https://example.test/track' }] })]);
      assert.equal((await jobs(pg, f.order, 'shipping'))[0].template_version, 4);
      // A completed Delivered check for supplier A cannot authorize supplier B.
      await pg.query("update supplier_order_progress set next_poll_at=now() where order_id=$1", [f.order]);
      claims = (await one(pg, "select supplier_claim_status('binding-fixture',false,25) data")).data;
      await pg.query("select supplier_finish_status($1,$2,'binding-fixture',false,clock_timestamp(),$3,false)",
        [f.order, claims.find(c => c.orderId === f.order).token, JSON.stringify({ status: 'Delivered', shipments: [] })]);
      const delivery = (await jobs(pg, f.order, 'delivery'))[0];
      await pg.query("update print_fulfillments set supplier_order_id='second-supplier' where order_id=$1", [f.order]);
      await pg.query("update supplier_order_progress set next_poll_at=now() where order_id=$1", [f.order]);
      await pg.query("select supplier_claim_status('binding-fixture',false,25)");
      await pg.query("select communications_enqueue($1,'delivery','rebound-bypass')", [f.order]);
      assert.deepEqual((await jobs(pg, f.order, 'delivery')).map(j => j.id), [delivery.id]);
    });
    await t.test('reserved confirmation and fallback defer revoked included versions and recover the same frozen request', async () => {
      for (const kind of ['confirmation', 'digital']) {
        const f = await fixture(pg, kind === 'confirmation' ? [true, true] : [false, false]);
        let j = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'confirmation'))[0].id));
        if (kind === 'digital') {
          for (const v of f.versions) await ready(pg, v);
          await accept(pg, j);
          j = await prepare(pg, await claim(pg, (await jobs(pg, f.order, 'digital'))[0].id));
        }
        const ids = f.versions.map(v => v.id).sort();
        assert.deepEqual(j.email_data.readyDigitalVersionIds, ids);
        const payload = { subject: `Frozen ${kind}`, text: 'Two included masters' };
        await pg.query('select * from communications_begin_send($1,$2,$3)', [j.id, j.lease_token, JSON.stringify(payload)]);
        const before = await one(pg, 'select * from customer_communication_jobs where id=$1', [j.id]);
        const reservations = (await pg.query('select * from communication_digital_deliveries where order_id=$1 order by version_id', [f.order])).rows;
        assert.equal(reservations.length, 2);
        for (const revoked of f.versions) {
          await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [revoked.id]);
          assert.equal(await prepare(pg, j), undefined, 'one revoked included version blocks the whole frozen inclusion');
          const reclaimed = await claim(pg, j.id);
          assert.notEqual(reclaimed.lease_token, j.lease_token);
          assert.equal(await prepare(pg, j), undefined, 'old fence cannot prepare after reclaim');
          assert.equal(await prepare(pg, reclaimed), undefined, 'new lease does not bypass revoked readiness');
          assert.equal((await one(pg, "select communications_finish($1,$2,'accepted',$3,null) ok", [j.id, j.lease_token, randomUUID()])).ok, false);
          assert.deepEqual((await pg.query('select * from communication_digital_deliveries where order_id=$1 order by version_id', [f.order])).rows, reservations);
          await ready(pg, revoked);
          j = await prepare(pg, reclaimed);
          assert.ok(j, 'restored readiness recovers the original job');
          for (const field of ['id', 'source_key', 'provider_request_key', 'email_data', 'request_payload', 'first_attempt_at']) {
            assert.deepEqual(j[field], before[field], `${kind}: ${field} remains frozen`);
          }
          assert.equal((await jobs(pg, f.order, kind)).length, 1, 'recovery creates no replacement job');
          assert.deepEqual((await pg.query('select * from communication_digital_deliveries where order_id=$1 order by version_id', [f.order])).rows, reservations);
        }
        await accept(pg, j);
        assert.deepEqual((await pg.query('select status from communication_digital_deliveries where order_id=$1', [f.order])).rows.map(r => r.status), ['accepted', 'accepted']);
        assert.equal((await jobs(pg, f.order, 'digital')).length, kind === 'digital' ? 1 : 0);
      }
    });
    await t.test('duplicate completed Delivered checks deduplicate and direct fake fulfillment never queues delivery', async () => {
      const f = await fixture(pg, []);
      const integration = `delivered-${f.order}`;
      await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status) values($1,false,'checked-supplier',$2,'submitted')", [f.order, integration]);
      await pg.query("update print_fulfillments set supplier_status='Delivered' where order_id=$1", [f.order]);
      assert.equal((await jobs(pg, f.order, 'delivery')).length, 0);
      let saved;
      for (let attempt = 0; attempt < 2; attempt++) {
        await pg.query('update supplier_order_progress set next_poll_at=now() where order_id=$1', [f.order]);
        const claims = (await one(pg, 'select supplier_claim_status($1,false,25) data', [integration])).data;
        const token = claims.find(c => c.orderId === f.order)?.token;
        assert.ok(token);
        await pg.query('select supplier_finish_status($1,$2,$3,false,clock_timestamp(),$4,false)',
          [f.order, token, integration, JSON.stringify({ status: 'Delivered', shipments: [] })]);
        const deliveries = await jobs(pg, f.order, 'delivery');
        assert.equal(deliveries.length, 1);
        if (saved) assert.deepEqual(deliveries[0], saved, 'duplicate successful supplier check leaves the job unchanged');
        saved = deliveries[0];
      }
      const fake = await fixture(pg, []);
      await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status) values($1,false,'fake-supplier',$2,'submitted')", [fake.order, integration]);
      await pg.query("update print_fulfillments set supplier_status='Delivered' where order_id=$1", [fake.order]);
      await pg.query("select communications_enqueue($1,'delivery','direct-fake')", [fake.order]);
      assert.equal((await jobs(pg, fake.order, 'delivery')).length, 0);
    });
  } finally { await pg.close(); }
});

test('durable v4 production activation boundary and distinct outstanding leases (single-engine PGlite)', async t => {
  const pg = await boot();
  try {
    const historical = await fixture(pg, []);
    // Legitimate pre-upgrade identities; v2 is operations-only, not a fabricated confirmation.
    const cutoff = '2026-12-13T00:00:00.000Z';
    const legacy = [];
    for (const v of [1, 2, 3]) {
      legacy.push(await one(pg, `insert into customer_communication_jobs(order_id,kind,source_key,recipient,livemode,template_version,created_at)
        values($1,$2,$3,'buyer@example.test',true,$4,'2026-12-12') returning *`,
      [v === 2 ? null : historical.order, v === 2 ? 'operations' : 'confirmation',
        v === 2 ? `business-alert:${randomUUID()}` : `historical:${randomUUID()}`, v]));
    }
    await pg.exec(await readFile(new URL(upgrade, directory), 'utf8'));
    const oldV4 = await one(pg, `insert into customer_communication_jobs(order_id,kind,source_key,recipient,livemode,template_version,created_at)
      values($1,'confirmation',$2,'buyer@example.test',true,4,'2026-12-12') returning *`, [historical.order, randomUUID()]);
    async function liveFixture() {
      const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
      const v = await version(pg, session, true);
      const order = (await one(pg, 'insert into gallery_orders(session_id,items) values($1,$2) returning id', [session,
        JSON.stringify([{ artworkVersionId: v.id, designId: 'oil-0', quantity: 1, digitalAddon: true, digitalAddonPriceCents: 1500 }])])).id;
      await pg.exec('begin');
      await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,
        settled_cents,merchandise_cents,shipping_cents,tax_cents,status)
        values($1,$2,'fixture',true,'usd',10000,10000,0,0,'paid')`, [order, `pi_${order}`]);
      await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','buyer@example.test')", [order]);
      await pg.exec('commit');
      return { order, versions: [v] };
    }
    await t.test('null/future cutoff and historical live v1-v3 or pre-cutoff v4 leave all rows untouched', async () => {
      for (const boundary of [null, '2999-01-01', cutoff]) {
        assert.deepEqual((await pg.query('select * from communications_claim_production($1)', [boundary])).rows, []);
      }
      for (const j of [...legacy, oldV4]) {
        assert.deepEqual(await one(pg, 'select * from customer_communication_jobs where id=$1', [j.id]), j);
      }
    });
    await t.test('new paid live v4 enqueued confirmations claim once per outstanding lease', async () => {
      const eligible = [];
      for (let i = 0; i < 2; i++) {
        const f = await liveFixture();
        // The live binding is immutable and set at INSERT; the real deferred
        // payment enqueue creates the confirmation, not a direct job insert.
        const j = (await jobs(pg, f.order, 'confirmation')).find(row => row.livemode);
        assert.equal(j.template_version, 4);
        assert.ok(new Date(j.created_at) >= new Date(cutoff));
        eligible.push(j);
      }
      // PGlite serializes queries: overlapping calls prove lease exclusion, not
      // multi-connection PostgreSQL row-lock / SKIP LOCKED contention.
      const results = await Promise.all(Array.from({ length: 4 }, () =>
        pg.query('select * from communications_claim_production($1)', [cutoff])));
      const claimed = results.flatMap(result => result.rows);
      assert.equal(claimed.length, 2);
      assert.deepEqual(claimed.map(j => j.id).sort(), eligible.map(j => j.id).sort());
      assert.equal(new Set(claimed.map(j => j.lease_token)).size, 2);
      for (const j of claimed) {
        assert.equal(j.status, 'running');
        assert.ok(new Date(j.lease_until) > new Date(j.updated_at));
      }
      assert.deepEqual((await pg.query('select * from communications_claim_production($1)', [cutoff])).rows, []);
      for (const j of [...legacy, oldV4]) {
        assert.deepEqual(await one(pg, 'select * from customer_communication_jobs where id=$1', [j.id]), j);
      }
    });
    await t.test('unpaid order without a payment cannot enqueue or become production-claimable', async () => {
      const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
      const order = (await one(pg, "insert into gallery_orders(session_id,items) values($1,'[]') returning id", [session])).id;
      await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','buyer@example.test')", [order]);
      for (const kind of ['confirmation', 'digital', 'shipping', 'delivery']) {
        await pg.query('select communications_enqueue($1,$2,$3)', [order, kind, `unpaid:${randomUUID()}`]);
        assert.equal((await jobs(pg, order, kind)).length, 0);
      }
      assert.deepEqual((await pg.query('select * from communications_claim_production($1)', [cutoff])).rows, []);
    });
    await t.test('production send attempts retain the existing counted retry budget', async () => {
      const f = await liveFixture();
      const original = (await jobs(pg, f.order, 'confirmation'))[0];
      const claimed = await one(pg, 'select * from communications_claim_production($1)', [cutoff]);
      assert.equal(claimed.id, original.id);
      const prepared = await prepare(pg, claimed);
      assert.ok(prepared);
      const begun = await one(pg, 'select * from communications_begin_send($1,$2,$3)',
        [prepared.id, prepared.lease_token, JSON.stringify({ subject: 'Counted production attempt', text: 'fixture' })]);
      assert.ok(begun.first_attempt_at);
      assert.equal(begun.attempt_count, original.attempt_count + 1,
        'claim/begin must count a production send so the five-attempt budget can terminate retries');
    });
    await t.test('non-paid live payment cannot authorize a newly enqueued production confirmation', async () => {
      const f = await liveFixture();
      // Retain the legitimate original confirmation but exclude it from this
      // new-enqueue regression; do not alter any immutable payment/job identity.
      await pg.query("update customer_communication_jobs set status='review' where order_id=$1", [f.order]);
      await pg.query("update payments set status='refunded' where order_id=$1", [f.order]);
      assert.deepEqual((await pg.query('select * from communications_ready_versions($1)', [f.order])).rows, []);
      const source = `refunded:${randomUUID()}`;
      await pg.query("select communications_enqueue($1,'confirmation',$2)", [f.order, source]);
      const live = (await jobs(pg, f.order, 'confirmation')).filter(j => j.source_key === source);
      const claimed = (await pg.query('select * from communications_claim_production($1)', [cutoff])).rows;
      assert.deepEqual({ queuedLiveIds: live.map(j => j.id), claimedIds: claimed.map(j => j.id) },
        { queuedLiveIds: [], claimedIds: [] }, 'a refunded payment is not paid enqueue authorization');
    });
  } finally { await pg.close(); }
});