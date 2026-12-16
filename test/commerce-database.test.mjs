import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// No network, environment, production credentials, or real supplier identifiers.
const directory = new URL('../supabase/migrations/', import.meta.url);
const finalMigration = '202612060011_checkout_address_collection.sql';
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
const jsonRpc = async (pg, name, args) => (await one(pg, `select ${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) data`,
  args.map(a => a && typeof a === 'object' ? JSON.stringify(a) : a))).data;
const destination = { country: 'US', state: 'CA', postalCode: '94107' };
const fullDestination = { ...destination, line1: '123 Fixture Street', line2: 'Unit 2', city: 'San Francisco', name: 'Fixture Customer' };
async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,
      updated_at timestamptz,unique(bucket_id,name));
    grant usage on schema storage to service_role; grant all on storage.objects to service_role;`);
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= finalMigration).sort();
  assert.equal(names.length, 11);
  try {
    for (const name of names) await pg.exec((await readFile(new URL(name, directory), 'utf8'))
      .replace('create extension if not exists pgcrypto;', ''));
  } catch (error) { await pg.close(); throw error; }
  return pg;
}
async function asRole(pg, role, fn, uid = '') {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
  await pg.exec(`set role ${role}`);
  try { return await fn(); } finally { await pg.exec('reset role'); }
}
async function owner(pg, customer = null) {
  return (await one(pg, 'insert into guest_sessions(token_hash,customer_id) values($1,$2) returning id', [randomUUID(), customer])).id;
}
async function artwork(pg, session, design = 'oil-0', createVersion = true) {
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
    mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const p = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Test pet', JSON.stringify(info)]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [p.id]);
  const id = randomUUID();
  const paths = [`${session}/${id}/master.png`, `${session}/${id}/preview.webp`];
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    generation_status,master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,$5,$6,'local-fixture','ready',$7,$8,3600,4800)`, [id, p.pet_id, p.id, session, design, randomUUID(), ...paths]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", paths);
  if (!createVersion) return { id, version: null, pet: p.pet_id, paths };
  const version = await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,
    prompt_version,master_storage_path,preview_storage_path,width_px,height_px)
    select id,pet_id,pet_photo_id,session_id,design_id,prompt_version,master_storage_path,preview_storage_path,width_px,height_px
    from artworks where id=$1 returning id`, [id]);
  await pg.query('insert into artwork_version_availability(artwork_version_id) values($1)', [version.id]);
  return { id, version: version.id, pet: p.pet_id, paths };
}
const item = (a, extras = {}) => ({ artworkVersionId: a.version, size: '12 × 16', frame: 'oak', quantity: 1, ...extras });
async function cart(pg, session) { return jsonRpc(pg, 'get_cart', [session]); }
async function mutate(pg, session, type, fields) {
  const c = await cart(pg, session);
  return jsonRpc(pg, 'mutate_cart', [session, { mutationId: randomUUID(), revision: c.revision, type, ...fields }]);
}
async function approve(pg) {
  await pg.exec(`update commerce_settings set production_approved_at=now(),production_approved_by='local-test-verifier',
    shipping_approved_at=now(),shipping_approved_by='local-test-verifier',
    minimum_margin_cents=500,minimum_margin_bps=1000,processor_fee_bps=290,processor_fee_fixed_cents=30,
    fraud_reserve_cents=100,generation_cost_per_version_cents=100,print_preparation_per_unit_cents=200,refund_reserve_cents=100,
    shipping_brackets='[{"minUnits":1,"maxUnits":1,"costCents":900},{"minUnits":2,"maxUnits":3,"costCents":1200},{"minUnits":4,"maxUnits":99,"costCents":1800}]';
    update product_variants set supplier_product_id='LOCAL-TEST-NOT-ARTELO-' || id;
    insert into artelo_variant_mappings(product_variant_id,supplier_product_id,product_info,
      print_canvas_width_inches,print_canvas_height_inches,frame_outer_width_inches,frame_outer_height_inches,frame_lip_inches,
      verified_at,verification_status,verified_by,verification_evidence_sha256,last_verified_at,verified_until,production_cost_cents,production_cost_currency)
    select id,supplier_product_id,jsonb_build_object('catalogProductId',supplier_product_id,'size',product_size_id,
      'orientation','portrait','frameColor',frame_finish,'paperType','TEST-ONLY','includeMats',false),
      print_width_inches,print_height_inches,print_width_inches+2,print_height_inches+2,0.25,
      now(),'verified','local-test-verifier',repeat('a',64),now(),now()+interval '1 day',1500,'usd' from product_variants;`);
}
async function checkout(pg, { count = 1, extra = {}, customer = null, preflight = true } = {}) {
  const s = await owner(pg, customer), artworks = [];
  for (let i = 0; i < count; i++) artworks.push(await artwork(pg, s, i % 2 ? 'character-0' : 'oil-0'));
  const c = await mutate(pg, s, 'replace', { items: artworks.map(a => item(a, extra)) });
  const body = { mutationId: randomUUID(), revision: c.revision, ...(preflight ? { shippingAddress: destination } : {}) };
  const order = await asRole(pg, 'service_role', () => jsonRpc(pg, 'snapshot_checkout', [s, body]));
  const sessionId = `cs_test_${order.id}`;
  const params = { mode: 'payment', metadata: { orderId: order.id }, line_items: [{ quantity: 1,
    price_data: { currency: 'usd', unit_amount: order.total_cents } }],
  shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: order.shipping_cents } } }] };
  await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_store_checkout_params', [order.id, params]));
  await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_bind_checkout', [order.id, sessionId, params]));
  const envelope = { orderId: order.id, sessionId, paymentStatus: 'paid', currency: 'usd', merchandiseCents: order.total_cents,
    shippingCents: order.shipping_cents, taxCents: 800, totalCents: order.total_cents + order.shipping_cents + 800,
    discountCents: 0, paymentIntentId: `pi_test_${order.id}`, shippingAddress: fullDestination, email: 'fixture@example.test', riskHold: false };
  return { s, artworks, c, body, order, params, envelope };
}
async function receive(pg, kind, envelope, external = randomUUID(), integration = 'goodcompany', live = false) {
  const hash = createHash('sha256').update(JSON.stringify({ kind, envelope })).digest('hex');
  const id = await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_receive_webhook', [external, kind, live, hash, envelope, integration]));
  return { id, hash, external };
}
const processEvent = (pg, id) => asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_process_webhook', [id]));
async function event(pg, kind, envelope) {
  const e = await receive(pg, kind, envelope);
  return { ...e, result: await processEvent(pg, e.id) };
}

test('commerce: eleven migrations, durable service-only checkout and settlement', async t => {
  const pg = await boot();
  try {
    await t.test('seed leaves all approvals disabled and preserves reference views/prices', async () => {
      await pg.exec(await readFile(new URL('../supabase/seed.sql', import.meta.url), 'utf8'));
      const cfg = await one(pg, 'select * from commerce_settings');
      assert.equal(cfg.production_approved_at, null);
      assert.equal(cfg.shipping_approved_at, null);
      assert.equal(cfg.processor_fee_bps, null);
      assert.equal(cfg.auto_preparation_enabled, false);
      assert.deepEqual(await one(pg, 'select standard_shipping_cents,free_shipping_threshold_cents from cart_settings'),
        { standard_shipping_cents: 750, free_shipping_threshold_cents: 9900 });
      assert.equal((await one(pg, 'select count(*)::int n from commerce_bundle_prices')).n, 12);
      assert.equal((await one(pg, 'select count(*)::int n from commerce_bundle_prices where enabled or approved_at is not null')).n, 0);
      assert.equal((await one(pg, "select min(price_cents)::int price from bundle_rules where quantity=3 and product_size_id='12x16'")).price, 21900);
      assert.equal((await one(pg, "select source from bundle_rules where quantity=3 and product_size_id='12x16' limit 1")).source,
        'cart_settings.gallery_three_price_cents');
      for (const [size, duo, trio] of [['9 × 12', 12500, 16900], ['12 × 16', 15900, 21900], ['18 × 24', 26900, 37900]]) {
        assert.deepEqual((await pg.query('select quantity,price_cents from commerce_bundle_prices where size=$1 and frame_tier=$2 order by quantity',
          [size, 'wood'])).rows, [{ quantity: 2, price_cents: duo }, { quantity: 3, price_cents: trio }]);
      }
      assert.equal((await one(pg, 'select count(*)::int n from artelo_variant_mappings')).n, 0);
      const s = await owner(pg), a = await artwork(pg, s);
      const c = await mutate(pg, s, 'add', { item: item(a) });
      assert.equal(c.shippingCents, null); assert.equal(c.taxCents, null); assert.equal(c.shippingVerified, false);
      assert.equal(c.estimatedTotalCents, 8900); assert.deepEqual(c.bundleSuggestions, []);
      const body = { mutationId: randomUUID(), revision: c.revision, shippingAddress: destination };
      await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [s, body]), /commerce_cost_unapproved/);
      assert.equal((await one(pg, 'select count(*)::int n from checkout_sessions')).n, 0);
      assert.equal((await one(pg, 'select count(*)::int n from gallery_orders')).n, 0);
    });
    await approve(pg);
    await t.test('Checkout alone collects addresses; optional preflight preserves receipts and policy review', async () => {
      const attempt = await checkout(pg, { preflight: false });
      const receipt = await one(pg, 'select expected_shipping_destination,shipping_policy_snapshot from checkout_sessions where order_id=$1', [attempt.order.id]);
      assert.equal(receipt.expected_shipping_destination, null);
      assert.ok(receipt.shipping_policy_snapshot.allowedStates.includes('CA'));
      const replay = await jsonRpc(pg, 'snapshot_checkout', [attempt.s, attempt.body]);
      assert.equal(replay.id, attempt.order.id);
      await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [attempt.s, { ...attempt.body, shippingAddress: destination }]), /idempotency_conflict/);
      const paid = await event(pg, 'checkout.session.completed', { ...attempt.envelope,
        shippingAddress: { ...fullDestination, postalCode: '95133' } });
      assert.equal(paid.result.ok, true);
      assert.equal((await one(pg, 'select shipping_review from checkout_sessions where order_id=$1', [attempt.order.id])).shipping_review, false);
      assert.equal((await one(pg, 'select tax_cents from payments where order_id=$1', [attempt.order.id])).tax_cents, 800);

      const excluded = await checkout(pg, { preflight: false });
      const held = await event(pg, 'checkout.session.completed', { ...excluded.envelope,
        shippingAddress: { ...fullDestination, state: 'HI', postalCode: '96815' } });
      assert.equal(held.result.ok, true);
      assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [excluded.order.id])).status, 'paid');
      assert.equal((await one(pg, 'select shipping_review from checkout_sessions where order_id=$1', [excluded.order.id])).shipping_review, true);
    });
    await t.test('shipping uses inclusive threshold and nonlinear approved order-expense brackets', async () => {
      const quote = (dest, cents, units) => asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_shipping_quote', [dest, cents, units]));
      assert.equal((await quote(destination, 9899, 1)).shippingCents, 750);
      assert.equal((await quote(destination, 9900, 1)).shippingCents, 0);
      assert.equal((await quote(destination, 9901, 1)).shippingCents, 0);
      assert.deepEqual((await Promise.all([1, 2, 3, 4].map(n => quote(destination, 8900, n)))).map(q => q.supplierShippingCostCents), [900, 1200, 1200, 1800]);
      for (const bad of [{ ...destination, country: 'CA' }, { ...destination, state: 'HI' }, { ...destination, state: 'AK' },
        { ...destination, state: 'AA' }, { ...destination, postalCode: '09012' }, { ...destination, postalCode: '34001' },
        { ...destination, postalCode: '9410' }, { ...destination, postalCode: '94107oops' }, { ...destination, postalCode: '99901' }, {}])
        await assert.rejects(quote(bad, 8900, 1), /shipping_destination_ineligible/);
      assert.equal((await quote({ country: 'us', state: 'ca', postalCode: '94107-1234' }, 8900, 1)).destination.postalCode, '94107-1234');
      await pg.exec("update commerce_settings set shipping_approved_at=null");
      await assert.rejects(quote(destination, 8900, 1), /shipping_policy_unapproved/);
      await pg.exec("update commerce_settings set shipping_approved_at=now(),shipping_brackets='[]'");
      await assert.rejects(quote(destination, 8900, 1), /shipping_cost_unknown/);
      await pg.exec(`update commerce_settings set shipping_brackets='[{"minUnits":1,"maxUnits":2,"costCents":100},{"minUnits":2,"maxUnits":3,"costCents":200}]'`);
      await assert.rejects(quote(destination, 8900, 2), /shipping_cost_unknown/);
      await pg.exec(`update commerce_settings set shipping_brackets='[{"minUnits":1,"maxUnits":1,"costCents":900},{"minUnits":2,"maxUnits":3,"costCents":1200},{"minUnits":4,"maxUnits":99,"costCents":1800}]'`);
    });
    await t.test('mixed-pet/style bundles, all sizes, distinct versions, no overlaps and revision invalidation', async () => {
      await pg.exec("update commerce_bundle_prices set enabled=true,approved_at=now(),approved_by='local-test-verifier'");
      const s = await owner(pg), a = await artwork(pg, s), b = await artwork(pg, s, 'character-0'), c = await artwork(pg, s, 'sketchbook-0');
      assert.notEqual(a.pet, b.pet);
      let result = await mutate(pg, s, 'replace', { items: [item(a), item(b, { frame: 'black' }), item(c)] });
      assert.equal(result.totalCents, 21900); assert.equal(result.discountCents, 4800);
      assert.equal(result.items.reduce((n, i) => n + i.linePayableCents, 0), 21900);
      assert.deepEqual(result.bundleSuggestions, []); // no suggestion to expand a complete trio
      const revision = result.revision;
      assert.equal((await cart(pg, s)).revision, revision);
      await pg.exec("update commerce_bundle_prices set price_cents=21901 where size='12 × 16' and frame_tier='wood' and quantity=3");
      result = await cart(pg, s);
      assert.equal(result.revision, revision + 1); assert.equal(result.totalCents, 21901);
      assert.equal(result.items.reduce((n, i) => n + i.discountCents, 0), 4799);
      assert.equal((await cart(pg, s)).revision, result.revision);
      await pg.exec("update commerce_bundle_prices set price_cents=21900 where size='12 × 16' and frame_tier='wood' and quantity=3");
      result = await mutate(pg, s, 'replace', { items: [item(a, { quantity: 3 })] });
      assert.equal(result.discountCents, 0); assert.equal(result.totalCents, 26700);
      result = await mutate(pg, s, 'replace', { items: [item(a), item(a, { frame: 'black' }), item(a, { frame: 'white' })] });
      assert.equal(result.discountCents, 0);
      for (const [size, price] of [['9 × 12', 16900], ['18 × 24', 37900]]) {
        result = await mutate(pg, s, 'replace', { items: [a, b, c].map(x => item(x, { size })) });
        assert.equal(result.totalCents, price);
      }
      result = await mutate(pg, s, 'replace', { items: [item(a), item(b), item(c, { frame: 'metal-black' })] });
      assert.equal(result.totalCents, 15900 + 8900); // wood duo; metal never overlaps
      await pg.exec('update cart_settings set digital_addon_price_cents=500');
      result = await mutate(pg, s, 'replace', { items: [item(a), item(b), item(c, { digitalAddon: true })] });
      assert.equal(result.totalCents, 15900 + 9400);
      result = await mutate(pg, s, 'replace', { items: [item(a, { quantity: 2 }), item(b), item(c)] });
      assert.equal(result.totalCents, 21900 + 8900); // exactly one eligible copy
    });
    await t.test('customer-safe approved shipping estimates, bracket failures and expanded repricing signature', async () => {
      const s = await owner(pg), a = await artwork(pg, s), b = await artwork(pg, s);
      let c = await mutate(pg, s, 'replace', { items: [item(a)] });
      assert.equal(c.shippingVerified, true); assert.equal(c.shippingCents, 750);
      assert.equal(c.estimatedTotalCents, 9650); assert.equal(c.freeShippingRemainingCents, 1000);
      assert.equal(c.taxCents, null);
      assert.deepEqual(c.bundleSuggestions.map(({ quantity, priceCents, savingsCents, additionalCents, size, frameTier }) =>
        ({ quantity, priceCents, savingsCents, additionalCents, size, frameTier })), [
        { quantity: 2, priceCents: 15900, savingsCents: 1900, additionalCents: 7000, size: '12 × 16', frameTier: 'wood' },
        { quantity: 3, priceCents: 21900, savingsCents: 4800, additionalCents: 13000, size: '12 × 16', frameTier: 'wood' },
      ]);
      assert.doesNotMatch(JSON.stringify(c), /supplierShippingCost|productionCost|processorFee|approvedBy|shipping_brackets|minimum_margin/);
      const rev = c.revision;
      await pg.exec('update cart_settings set standard_shipping_cents=800');
      c = await cart(pg, s);
      assert.equal(c.revision, rev + 1); assert.equal(c.shippingCents, 800); assert.equal(c.estimatedTotalCents, 9700);
      assert.equal((await cart(pg, s)).revision, c.revision);
      await pg.exec('update cart_settings set standard_shipping_cents=750');
      c = await mutate(pg, s, 'replace', { items: [item(a), item(b)] });
      assert.equal(c.shippingCents, 0); assert.equal(c.estimatedTotalCents, 15900); assert.equal(c.freeShippingRemainingCents, 0);
      assert.equal(c.bundleSuggestions.length, 1); assert.equal(c.bundleSuggestions[0].additionalCents, 6000);
      const revision = c.revision;
      await pg.exec(`update commerce_settings set shipping_brackets='[{"minUnits":1,"maxUnits":1,"costCents":900}]'`);
      c = await cart(pg, s);
      assert.equal(c.revision, revision + 1); assert.equal(c.shippingVerified, false); assert.equal(c.shippingCents, null);
      assert.equal((await cart(pg, s)).revision, c.revision);
      await pg.exec(`update commerce_settings set shipping_brackets='[{"minUnits":1,"maxUnits":1,"costCents":900},{"minUnits":2,"maxUnits":3,"costCents":1200},{"minUnits":4,"maxUnits":99,"costCents":1800}]'`);
      c = await mutate(pg, s, 'replace', { items: [item(a, { bundle: 'none' }), item(b, { digitalAddon: true })] });
      assert.deepEqual(c.bundleSuggestions, []);
      c = await mutate(pg, s, 'replace', { items: [item(a), item(b, { frame: 'metal-black' })] });
      assert.equal(c.bundleSuggestions.length, 4); // separate wood and metal groups
      assert.deepEqual([...new Set(c.bundleSuggestions.map(x => x.frameTier))].sort(), ['metal', 'wood']);
    });
    await t.test('larger automatic carts suggest only extensions of their compatible remainder', async () => {
      const s = await owner(pg), pets = [];
      for (let i = 0; i < 6; i++) pets.push(await artwork(pg, s, i % 2 ? 'character-0' : 'oil-0'));
      let c = await mutate(pg, s, 'replace', { items: pets.slice(0, 4).map(a => item(a)) });
      assert.equal(c.totalCents, 21900 + 8900);
      assert.deepEqual(c.bundleSuggestions.map(x => [x.quantity, x.additionalCents]), [[2, 7000], [3, 13000]]);
      c = await mutate(pg, s, 'add', { item: item(pets[4]) });
      assert.equal(c.totalCents, 21900 + 15900);
      assert.deepEqual(c.bundleSuggestions.map(x => [x.quantity, x.additionalCents]), [[3, 6000]]);
      c = await mutate(pg, s, 'add', { item: item(pets[5]) });
      assert.equal(c.totalCents, 43800); assert.deepEqual(c.bundleSuggestions, []);
    });
    await t.test('bundle enabling rejects unknown/unprofitable costs; override requires explicit trusted approval', async () => {
      const where = "where size='9 × 12' and frame_tier='wood' and quantity=2";
      await pg.exec(`update commerce_bundle_prices set enabled=false ${where}`);
      await assert.rejects(pg.exec(`update commerce_bundle_prices set enabled=true,price_cents=100,approved_by='arbitrary approval' ${where}`), /bundle_margin_insufficient/);
      await pg.exec("update artelo_variant_mappings set verification_status='unverified',production_cost_cents=null,production_cost_currency=null where product_variant_id in (select id from product_variants where size='9 × 12' and frame='oak')");
      await assert.rejects(pg.exec(`update commerce_bundle_prices set enabled=true ${where}`), /bundle_cost_unknown/);
      await pg.exec("update artelo_variant_mappings set verification_status='verified',production_cost_cents=1500,production_cost_currency='usd' where production_cost_cents is null");
      await pg.exec('update commerce_settings set processor_fee_bps=null');
      await assert.rejects(pg.exec(`update commerce_bundle_prices set enabled=true ${where}`), /bundle_cost_unapproved/);
      await pg.exec('update commerce_settings set processor_fee_bps=290');
      // One expensive eligible finish must veto the whole tier, not be averaged away.
      await pg.exec("update artelo_variant_mappings set production_cost_cents=10000 where product_variant_id in (select id from product_variants where size='9 × 12' and frame='white')");
      await assert.rejects(pg.exec(`update commerce_bundle_prices set enabled=true ${where}`), /bundle_margin_insufficient/);
      await pg.exec('update artelo_variant_mappings set production_cost_cents=1500');
      await assert.rejects(pg.exec(`update commerce_bundle_prices set enabled=true,price_cents=100,margin_override_reason='Approved' ${where}`), /bundle_margin_override_invalid/);
      await asRole(pg, 'service_role', () => pg.query(`update commerce_bundle_prices set enabled=true,price_cents=100,
        margin_override_reason='Local loss-leader approval',margin_override_approved_by=$1,margin_override_approved_at=now() ${where}`, [randomUUID()]));
      await assert.rejects(checkout(pg, { count: 2, extra: { size: '9 × 12' } }), /commerce_margin_insufficient/);
      await pg.exec(`update commerce_bundle_prices set price_cents=12500,margin_override_reason=null,
        margin_override_approved_by=null,margin_override_approved_at=null ${where}`);
    });
    await t.test('atomic add_bundle receipts, ownership, quantity/identity/ready validation and rollback', async () => {
      const s = await owner(pg), a = await artwork(pg, s), b = await artwork(pg, s, 'character-0');
      const foreign = await artwork(pg, await owner(pg));
      let c = await cart(pg, s);
      const request = { type: 'add_bundle', mutationId: randomUUID(), revision: c.revision, items: [item(a), item(b)] };
      c = await jsonRpc(pg, 'mutate_cart', [s, request]);
      assert.equal(c.totalCents, 15900);
      assert.deepEqual(await jsonRpc(pg, 'mutate_cart', [s, request]), c);
      await assert.rejects(jsonRpc(pg, 'mutate_cart', [s, { ...request, items: [item(a), item(foreign)] }]), /idempotency_conflict/);
      for (const items of [[item(a), item(a)], [item(a), item(foreign)], [item(a, { quantity: 2 }), item(b)],
        [item(a), item(b, { frame: 'metal-black' })], [item(a), item(b, { size: '9 × 12' })]]) {
        await assert.rejects(jsonRpc(pg, 'mutate_cart', [s, { ...request, mutationId: randomUUID(), revision: c.revision, items }]),
          /invalid_bundle|artwork_not_found|bundle_artwork_already_selected/);
        assert.deepEqual(await cart(pg, s), c);
      }
      const s2 = await owner(pg), x = await artwork(pg, s2), y = await artwork(pg, s2);
      await pg.query("update artworks set generation_status='failed' where id=$1", [y.id]);
      await assert.rejects(mutate(pg, s2, 'add_bundle', { items: [item(x), item(y)] }), /invalid_bundle/);
      assert.equal((await cart(pg, s2)).items.length, 0);
      await pg.exec("update commerce_bundle_prices set enabled=false where quantity=2");
      await pg.query("update artworks set generation_status='ready' where id=$1", [y.id]);
      await assert.rejects(mutate(pg, s2, 'add_bundle', { items: [item(x), item(y)] }), /bundle_unapproved/);
      assert.equal((await cart(pg, s2)).items.length, 0);
      await pg.exec('update commerce_bundle_prices set enabled=true where quantity=2');
    });
    await t.test('artwork-only atomic bundles create pinned versions with no generation and never mix independent walls', async () => {
      const s = await owner(pg), pets = [];
      // Ready gallery assets do not have pinned cart versions until selection.
      for (let i = 0; i < 9; i++) pets.push(await artwork(pg, s, i % 2 ? 'character-0' : 'oil-0', i >= 2));
      const generationBefore = await one(pg, 'select count(*)::int n from artworks');
      const selectArtwork = a => ({ artworkId: a.id, size: '12 × 16', frame: 'oak', quantity: 1 });
      let c = await mutate(pg, s, 'add_bundle', { items: pets.slice(0, 2).map(selectArtwork) });
      assert.equal(c.totalCents, 15900);
      const duoId = c.items[0].bundleId;
      assert.ok(duoId); assert.ok(c.items.every(i => i.bundleId === duoId && i.artworkVersionId));
      assert.notEqual(c.items[0].artworkVersionId, pets[0].version);
      c = await mutate(pg, s, 'add_bundle', { items: pets.slice(2, 5).map((a, i) => item(a, { frame: i === 1 ? 'black' : 'oak' })) });
      const trioId = c.items.find(i => i.artworkVersionId === pets[2].version).bundleId;
      assert.ok(trioId); assert.notEqual(trioId, duoId);
      c = await mutate(pg, s, 'add_bundle', { items: pets.slice(5, 7).map(a => item(a, { frame: 'metal-black' })) });
      const metalId = c.items.find(i => i.artworkVersionId === pets[5].version).bundleId;
      assert.equal(new Set(c.items.map(i => i.bundleId)).size, 3);
      c = await mutate(pg, s, 'add', { item: item(pets[7]) });
      assert.equal(c.totalCents, 15900 + 21900 + 15900 + 8900);
      assert.equal(c.items.find(i => i.artworkVersionId === pets[7].version).discountCents, 0);
      assert.deepEqual(await one(pg, 'select count(*)::int n from artworks'), generationBefore);
      // Breaking the duo leaves its survivor retail, NOT paired with the auto unit.
      const remove = c.items.find(i => i.bundleId === duoId);
      c = await mutate(pg, s, 'remove', { itemId: remove.id });
      assert.equal(c.items.find(i => i.bundleId === duoId).discountCents, 0);
      assert.equal(c.items.filter(i => i.bundleId === trioId).reduce((n, i) => n + i.linePayableCents, 0), 21900);
      assert.equal(c.items.filter(i => i.bundleId === metalId).reduce((n, i) => n + i.linePayableCents, 0), 15900);
      assert.equal(c.items.find(i => i.artworkVersionId === pets[7].version).discountCents, 0);
      // Incompatible variant update breaks only that bundle; the other one stays intact.
      c = await mutate(pg, s, 'update', { itemId: c.items.find(i => i.bundleId === trioId).id, item: { frame: 'metal-black' } });
      assert.ok(c.items.filter(i => i.bundleId === trioId).every(i => i.discountCents === 0));
      assert.equal(c.items.filter(i => i.bundleId === metalId).reduce((n, i) => n + i.linePayableCents, 0), 15900);
      const before = c;
      await assert.rejects(mutate(pg, s, 'add_bundle', { items: [selectArtwork(pets[8]), item(pets[8])] }), /invalid_bundle/);
      assert.deepEqual(await cart(pg, s), before); // actual resolved versions must be distinct
      const foreign = await artwork(pg, await owner(pg));
      await assert.rejects(mutate(pg, s, 'add_bundle', { items: [selectArtwork(pets[8]), selectArtwork(foreign)] }), /artwork_not_found/);
      assert.deepEqual(await cart(pg, s), before);
      // A caller cannot synthesize an unidentified explicit wall via legacy add.
      const s2 = await owner(pg), raw = [await artwork(pg, s2), await artwork(pg, s2)];
      const ungrouped = await mutate(pg, s2, 'replace', { items: raw.map(a => item(a, { bundle: 'duo' })) });
      assert.equal(ungrouped.discountCents, 0);
    });

    let paid;
    await t.test('snapshots preserve exact versions, forged prices cannot override SQL, cost ledger and immutable params', async () => {
      paid = await checkout(pg, { extra: { unitPriceCents: 1, discountCents: 999999, supplierProductId: 'forged' } });
      paid.envelope.shippingAddress = { ...destination, line1: '123 Fixture Street', line2: 'Unit 2', city: 'San Francisco', name: 'Fixture Customer' };
      assert.equal(paid.order.total_cents, 8900); assert.equal(paid.order.shipping_cents, 750);
      assert.equal(paid.order.items[0].artworkVersionId, paid.artworks[0].version);
      const cs = await one(pg, 'select * from checkout_sessions where order_id=$1', [paid.order.id]);
      assert.equal(cs.id, paid.body.mutationId); assert.equal(cs.tax_status, 'pending');
      assert.deepEqual(cs.expected_shipping_destination, destination);
      assert.equal(cs.product_snapshot.length, 1);
      const mapping = (await one(pg, 'select to_jsonb(m) data from artelo_variant_mappings m where product_variant_id=$1 and supplier_product_id=$2',
        [paid.order.items[0].variantId, paid.order.items[0].supplierProductId])).data;
      assert.deepEqual(cs.product_snapshot[0].mapping, mapping);
      assert.equal(Number(cs.product_snapshot[0].mapping.frame_outer_width_inches), 14);
      assert.deepEqual(cs.product_snapshot[0].mapping.product_info, mapping.product_info);
      assert.equal(cs.product_snapshot[0].orderItemId, paid.order.items[0].id);
      await pg.query('update artelo_variant_mappings set production_cost_cents=1501 where product_variant_id=$1', [mapping.product_variant_id]);
      assert.deepEqual((await one(pg, 'select product_snapshot from checkout_sessions where order_id=$1', [paid.order.id])).product_snapshot, cs.product_snapshot);
      await pg.query('update artelo_variant_mappings set production_cost_cents=1500 where product_variant_id=$1', [mapping.product_variant_id]);
      const costs = cs.commerce_cost_snapshot;
      assert.equal(costs.productionCostCents, 1500); assert.equal(costs.supplierShippingCostCents, 900);
      assert.equal(costs.printPreparationCostCents, 200); assert.equal(costs.generationCostCents, 100);
      assert.equal(costs.processorFeeCents, 310); assert.equal(costs.totalCostCents, 3210); assert.equal(costs.marginCents, 6440);
      assert.equal((await one(pg, 'select reserved_cost_cents from cost_events where id=$1', [cs.id])).reserved_cost_cents, 3210);
      assert.equal((await one(pg, 'select count(*)::int n from order_items where order_id=$1', [paid.order.id])).n, 1);
      assert.equal((await jsonRpc(pg, 'snapshot_checkout', [paid.s, paid.body])).id, paid.order.id);
      await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [paid.s, { ...paid.body, shippingAddress: { ...destination, postalCode: '94108' } }]), /idempotency_conflict/);
      await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [paid.s, { ...paid.body, mutationId: randomUUID(), shippingAddress: { ...destination, state: 'NY' } }]), /idempotency_conflict/);
      for (const field of ['expected_shipping_destination', 'shipping_policy_snapshot', 'commerce_cost_snapshot', 'product_snapshot', 'request_params'])
        await assert.rejects(pg.query(`update checkout_sessions set ${field}='{}' where order_id=$1`, [paid.order.id]), /commerce_snapshot_immutable/);
      await assert.rejects(pg.query('delete from checkout_sessions where order_id=$1', [paid.order.id]), /commerce_snapshot_immutable/);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_checkout', [paid.order.id, 'cs_other', paid.params]), /checkout_binding_immutable/);
      await assert.rejects(jsonRpc(pg, 'commerce_store_checkout_params', [paid.order.id, { ...paid.params, mode: 'subscription' }]), /checkout_params_immutable/);
      await assert.rejects(pg.query('update gallery_orders set total_cents=1 where id=$1', [paid.order.id]), /order_snapshot_immutable/);
      await pg.exec('update commerce_settings set minimum_margin_cents=100000');
      await assert.rejects(checkout(pg), /commerce_margin_insufficient/);
      await pg.exec('update commerce_settings set minimum_margin_cents=500');
      await pg.exec("update artelo_variant_mappings set verification_status='revoked'");
      await assert.rejects(checkout(pg), /supplier_mapping_unverified/);
      await pg.exec("update artelo_variant_mappings set verification_status='verified'");
    });
    await t.test('pre-Stripe parameter validation, one binding per order/session and missing-cost approvals fail closed', async () => {
      const s = await owner(pg), a = await artwork(pg, s);
      const c = await mutate(pg, s, 'add', { item: item(a) });
      const body = { mutationId: randomUUID(), revision: c.revision, shippingAddress: destination };
      await pg.exec('update commerce_settings set generation_cost_per_version_cents=null');
      await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [s, body]), /commerce_cost_unapproved/);
      assert.equal((await one(pg, 'select count(*)::int n from gallery_orders where session_id=$1', [s])).n, 0);
      await pg.exec('update commerce_settings set generation_cost_per_version_cents=100');
      const o = await jsonRpc(pg, 'snapshot_checkout', [s, body]);
      const valid = { ...paid.params, metadata: { orderId: o.id } };
      for (const params of [{ ...valid, mode: 'subscription' }, { ...valid, metadata: { orderId: paid.order.id } },
        { ...valid, discounts: [] }, { ...valid, allow_promotion_codes: true }, { ...valid, line_items: [] },
        { ...valid, line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: 8900 } }] },
        { ...valid, line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: 1 } }] },
        { ...valid, shipping_options: [{ shipping_rate_data: { fixed_amount: { currency: 'usd', amount: 1 } } }] }]) {
        await assert.rejects(jsonRpc(pg, 'commerce_store_checkout_params', [o.id, params]), /checkout_params_invalid/);
        assert.equal((await one(pg, 'select request_params from checkout_sessions where order_id=$1', [o.id])).request_params, null);
      }
      await jsonRpc(pg, 'commerce_store_checkout_params', [o.id, valid]);
      assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='checkout_params_stored'", [o.id])).n, 1);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_checkout', [o.id, paid.envelope.sessionId, valid]), /duplicate key/);
      assert.equal((await one(pg, 'select stripe_session_id from checkout_sessions where order_id=$1', [o.id])).stripe_session_id, null);
      const binding = await jsonRpc(pg, 'commerce_bind_checkout', [o.id, `cs_test_${o.id}`, valid]);
      assert.deepEqual(await jsonRpc(pg, 'commerce_bind_checkout', [o.id, `cs_test_${o.id}`, valid]), binding);
      assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='checkout_bound'", [o.id])).n, 1);
      const unknownOrder = await receive(pg, 'checkout.session.completed', { ...paid.envelope, orderId: randomUUID() });
      assert.equal((await processEvent(pg, unknownOrder.id)).ok, false);
      assert.equal((await one(pg, 'select status from webhook_events where id=$1', [unknownOrder.id])).status, 'failed');
    });
    await t.test('checkout recovery retains exact stored Stripe creation parameters despite live configuration changes', async () => {
      const pending = await checkout(pg);
      const cfg = await one(pg, 'select standard_shipping_cents from cart_settings');
      await pg.exec('update cart_settings set standard_shipping_cents=975');
      try {
        assert.deepEqual(await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_store_checkout_params', [pending.order.id, pending.params])),
          { checkoutAttemptId: pending.body.mutationId, requestParams: pending.params });
        await assert.rejects(jsonRpc(pg, 'commerce_store_checkout_params', [pending.order.id, { ...pending.params,
          shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: 975 } } }] }]), /checkout_params_immutable/);
        assert.equal((await event(pg, 'checkout.session.completed', pending.envelope)).result.ok, true);
        assert.deepEqual((await jsonRpc(pg, 'commerce_store_checkout_params', [pending.order.id, pending.params])).requestParams, pending.params);
        assert.equal((await jsonRpc(pg, 'commerce_bind_checkout', [pending.order.id, pending.envelope.sessionId, pending.params])).stripeSessionId, pending.envelope.sessionId);
        assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='checkout_params_stored'", [pending.order.id])).n, 1);
      } finally { await pg.query('update cart_settings set standard_shipping_cents=$1', [cfg.standard_shipping_cents]); }
    });
    await t.test('verified webhook seam rejects bad financial totals/currency/discount/binding; durable retry rolls back all effects', async () => {
      for (const patch of [{ currency: 'eur' }, { merchandiseCents: 1 }, { shippingCents: 1 }, { totalCents: 1 },
        { taxCents: -1 }, { discountCents: 1 }, { sessionId: 'cs_forged' }, { paymentIntentId: 'forged' }]) {
        const e = await event(pg, 'checkout.session.completed', { ...paid.envelope, ...patch });
        assert.equal(e.result.ok, false);
        const stored = await one(pg, 'select status,attempts,last_error from webhook_events where id=$1', [e.id]);
        assert.equal(stored.status, 'failed'); assert.equal(stored.attempts, 1);
        assert.match(stored.last_error, /^commerce_processing_failed:[A-Z0-9]{5}$/);
        assert.equal((await one(pg, 'select count(*)::int n from payments where order_id=$1', [paid.order.id])).n, 0);
        assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [paid.order.id])).status, 'pending');
      }
      await asRole(pg, 'anon', () => assert.rejects(jsonRpc(pg, 'commerce_receive_webhook', ['unsigned', 'checkout.session.completed', false, 'a'.repeat(64), paid.envelope]), /permission denied/));
      const earlyRefund = await event(pg, 'refund.created', { paymentIntentId: paid.envelope.paymentIntentId, refundId: 're_before_payment',
        amountCents: 100, currency: 'usd', status: 'succeeded', createdAt: '2026-12-06T00:00:00Z' });
      assert.equal(earlyRefund.result.ok, false);
      paid.earlyRefund = earlyRefund;
      const completed = await event(pg, 'checkout.session.completed', { ...paid.envelope, paymentStatus: 'unpaid' });
      assert.equal(completed.result.ok, true);
      assert.equal((await one(pg, 'select count(*)::int n from payments where order_id=$1', [paid.order.id])).n, 0);
      const additional = await artwork(pg, paid.s, 'sketchbook-0');
      await mutate(pg, paid.s, 'add', { item: item(additional, { petName: 'Kept extra' }) });
      const settled = await event(pg, 'checkout.session.async_payment_succeeded', { ...paid.envelope, rawObject: { customer: 'DO NOT STORE' } });
      assert.equal(settled.result.ok, true);
      assert.equal((await processEvent(pg, settled.id)).duplicate, true);
      const duplicate = await receive(pg, 'checkout.session.async_payment_succeeded', { ...paid.envelope, rawObject: { customer: 'DO NOT STORE' } }, settled.external);
      assert.equal(duplicate.id, settled.id);
      await assert.rejects(jsonRpc(pg, 'commerce_receive_webhook', [settled.external, 'checkout.session.async_payment_succeeded', false, 'b'.repeat(64), paid.envelope]), /webhook_hash_conflict/);
      assert.equal((await one(pg, 'select payload from webhook_events where id=$1', [settled.id])).payload.rawObject, undefined);
      assert.equal(await jsonRpc(pg, 'commerce_receive_webhook', [settled.external, 'checkout.session.async_payment_succeeded', false,
        settled.hash, { ...paid.envelope, riskHold: true }]), settled.id); // same signed bytes pin original retrieval
      assert.equal((await one(pg, 'select payload from webhook_events where id=$1', [settled.id])).payload.riskHold, false);
      assert.equal((await event(pg, 'checkout.session.completed', paid.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select count(*)::int n from order_email_outbox where order_id=$1', [paid.order.id])).n, 1);
      for (const name of ['purchase', 'checkout_completed']) assert.equal((await one(pg,
        'select count(*)::int n from analytics_events where session_id=$1 and event_name=$2', [paid.s, name])).n, 1);
      const remaining = await cart(pg, paid.s);
      assert.equal(remaining.items.length, 1); assert.equal(remaining.items[0].artworkVersionId, additional.version);
      assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [paid.order.id])).status, 'paid');
      assert.deepEqual(await one(pg, 'select manual_hold,status from print_fulfillments where order_id=$1', [paid.order.id]), { manual_hold: true, status: 'held' });
      assert.deepEqual((await one(pg, 'select shipping_address from print_fulfillments where order_id=$1', [paid.order.id])).shipping_address,
        { country: 'US', state: 'CA', zipcode: '94107', street1: '123 Fixture Street', street2: 'Unit 2', city: 'San Francisco', name: 'Fixture Customer' });
      await assert.rejects(pg.query('update gallery_orders set checkout_expired=true where id=$1', [paid.order.id]), /order_immutable/);
      await assert.rejects(pg.query('delete from artwork_versions where id=$1', [paid.artworks[0].version]), /artwork_version_immutable/);
      await assert.rejects(pg.query('delete from storage.objects where name=$1', [paid.artworks[0].paths[0]]), /artwork_storage_retained/);
      assert.equal((await jsonRpc(pg, 'snapshot_checkout', [paid.s, paid.body])).id, paid.order.id);
    });
    await t.test('tax-inclusive fee margin shortfall settles once, holds for review and permits guarded manual release', async () => {
      await pg.exec('update commerce_settings set auto_preparation_enabled=true');
      try {
        const pending = await checkout(pg);
        const before = await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]);
        const { commerce_cost_snapshot: costs } = await one(pg, 'select commerce_cost_snapshot from checkout_sessions where order_id=$1', [pending.order.id]);
        const taxCents = 300000;
        const envelope = { ...pending.envelope, taxCents,
          totalCents: pending.envelope.merchandiseCents + pending.envelope.shippingCents + taxCents };
        const fee = Math.ceil(envelope.totalCents * costs.settings.processor_fee_bps / 10000) + costs.settings.processor_fee_fixed_cents;
        assert.ok(costs.marginCents >= costs.settings.minimum_margin_cents);
        assert.ok(costs.marginCents - fee + costs.processorFeeCents < costs.settings.minimum_margin_cents);
        const settled = await event(pg, 'checkout.session.completed', envelope);
        assert.equal(settled.result.ok, true);
        assert.equal((await processEvent(pg, settled.id)).duplicate, true);
        assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', envelope)).result.ok, true);
        assert.deepEqual(await one(pg, 'select status,last_error from webhook_events where id=$1', [settled.id]),
          { status: 'processed', last_error: null });
        assert.deepEqual(await one(pg, 'select status,settled_cents,tax_cents from payments where order_id=$1', [pending.order.id]),
          { status: 'paid', settled_cents: envelope.totalCents, tax_cents: taxCents });
        assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [pending.order.id])).status, 'paid');
        assert.deepEqual(await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]), before);
        assert.equal((await cart(pg, pending.s)).items.length, 0);
        assert.deepEqual(await one(pg, 'select payment_status,tax_status,risk_hold,shipping_review,fulfillment_status from checkout_sessions where order_id=$1',
          [pending.order.id]), { payment_status: 'paid', tax_status: 'verified', risk_hold: true, shipping_review: false, fulfillment_status: 'held' });
        assert.deepEqual(await one(pg, 'select manual_hold,status,supplier_order_id from print_fulfillments where order_id=$1', [pending.order.id]),
          { manual_hold: true, status: 'held', supplier_order_id: null });
        assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='margin_review'", [pending.order.id])).n, 1);
        assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='commerce_hold' and reason='margin_review'", [pending.order.id])).n, 1);
        assert.equal((await one(pg, 'select count(*)::int n from order_email_outbox where order_id=$1', [pending.order.id])).n, 1);
        for (const name of ['purchase', 'checkout_completed']) assert.equal((await one(pg,
          'select count(*)::int n from analytics_events where session_id=$1 and event_name=$2', [pending.s, name])).n, 1);
        const actor = randomUUID();
        const refund = await jsonRpc(pg, 'commerce_prepare_refund', [pending.order.id, actor, randomUUID(), 100, 'Review refund']);
        await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [pending.order.id, actor, 'release', 'Margin reviewed']), /payment_unresolved/);
        await event(pg, 'refund.failed', { paymentIntentId: envelope.paymentIntentId, refundId: 're_margin_failed', requestId: refund.requestId,
          amountCents: 100, currency: 'usd', status: 'failed', createdAt: '2026-12-06T00:00:00Z' });
        await jsonRpc(pg, 'commerce_admin_action', [pending.order.id, actor, 'release', 'Approved actual fee margin']);
        assert.equal((await event(pg, 'checkout.session.completed', envelope)).result.ok, true);
        assert.deepEqual(await one(pg, 'select risk_hold,fulfillment_status from checkout_sessions where order_id=$1', [pending.order.id]),
          { risk_hold: false, fulfillment_status: 'preparing' });
        assert.deepEqual(await one(pg, 'select manual_hold,status from print_fulfillments where order_id=$1', [pending.order.id]),
          { manual_hold: false, status: 'preparing' });
      } finally { await pg.exec('update commerce_settings set auto_preparation_enabled=false'); }
    });
    await t.test('missing or invalid scalar email settles once with no outbox, private audit and review hold', async () => {
      await pg.exec('update commerce_settings set auto_preparation_enabled=true');
      try {
        for (const email of [undefined, null, '', 'bad', 'bad email@example.test', 'a'.repeat(255) + '@example.test',
          'bad\u0001@example.test', 123, true]) {
          const pending = await checkout(pg);
          const envelope = { ...pending.envelope, email };
          if (email === undefined) delete envelope.email;
          const settled = await event(pg, 'checkout.session.completed', envelope);
          assert.equal(settled.result.ok, true);
          assert.equal((await processEvent(pg, settled.id)).duplicate, true);
          assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', envelope)).result.ok, true);
          assert.deepEqual(await one(pg, 'select status,last_error from webhook_events where id=$1', [settled.id]),
            { status: 'processed', last_error: null });
          assert.deepEqual(await one(pg, 'select status,settled_cents from payments where order_id=$1', [pending.order.id]),
            { status: 'paid', settled_cents: envelope.totalCents });
          assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [pending.order.id])).status, 'paid');
          assert.equal((await cart(pg, pending.s)).items.length, 0);
          assert.equal((await one(pg, 'select count(*)::int n from order_email_outbox where order_id=$1', [pending.order.id])).n, 0);
          assert.deepEqual(await one(pg, 'select payment_status,tax_status,risk_hold,shipping_review,fulfillment_status from checkout_sessions where order_id=$1',
            [pending.order.id]), { payment_status: 'paid', tax_status: 'verified', risk_hold: true, shipping_review: false, fulfillment_status: 'held' });
          assert.deepEqual(await one(pg, 'select manual_hold,status,supplier_order_id from print_fulfillments where order_id=$1', [pending.order.id]),
            { manual_hold: true, status: 'held', supplier_order_id: null });
          assert.deepEqual((await pg.query("select actor,action,reason from print_fulfillment_audit where order_id=$1 and action='confirmation_email_missing'",
            [pending.order.id])).rows, [{ actor: 'stripe', action: 'confirmation_email_missing', reason: null }]);
          assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='commerce_hold' and reason='confirmation_email_missing'", [pending.order.id])).n, 1);
          for (const name of ['purchase', 'checkout_completed']) assert.equal((await one(pg,
            'select count(*)::int n from analytics_events where session_id=$1 and event_name=$2', [pending.s, name])).n, 1);
          await jsonRpc(pg, 'commerce_admin_action', [pending.order.id, randomUUID(), 'release', 'Contact availability reviewed']);
          assert.equal((await event(pg, 'checkout.session.completed', envelope)).result.ok, true);
          assert.deepEqual(await one(pg, 'select risk_hold,fulfillment_status from checkout_sessions where order_id=$1', [pending.order.id]),
            { risk_hold: false, fulfillment_status: 'preparing' });
          assert.equal((await one(pg, 'select count(*)::int n from order_email_outbox where order_id=$1', [pending.order.id])).n, 0);
        }
      } finally { await pg.exec('update commerce_settings set auto_preparation_enabled=false'); }
    });
    await t.test('changed ZIP/state, ZIP+4 and invalid actual destinations settle paid but block manufacture', async () => {
      await pg.exec('update commerce_settings set auto_preparation_enabled=true');
      try {
        for (const actual of [{ ...fullDestination, state: 'NY' }, { ...fullDestination, postalCode: '94108' },
          { ...fullDestination, postalCode: '94107-1234' }, { ...fullDestination, state: 'AK' },
          { ...fullDestination, country: 'CA' }, { ...fullDestination, postalCode: 'invalid ZIP' },
          { ...fullDestination, line1: '' }, {}]) {
          const pending = await checkout(pg);
          const before = await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]);
          const result = await event(pg, 'checkout.session.completed', { ...pending.envelope,
            shippingAddress: { ...actual, secret: 'DROP THIS FIELD' } });
          assert.equal(result.result.ok, true, JSON.stringify(actual));
          assert.equal((await one(pg, 'select status from webhook_events where id=$1', [result.id])).status, 'processed');
          assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [pending.order.id])).status, 'paid');
          assert.deepEqual(await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]), before);
          assert.equal((await cart(pg, pending.s)).items.length, 0);
          assert.equal((await one(pg, 'select count(*)::int n from order_email_outbox where order_id=$1', [pending.order.id])).n, 1);
          assert.deepEqual(await one(pg, 'select payment_status,shipping_review,risk_hold,fulfillment_status from checkout_sessions where order_id=$1',
            [pending.order.id]), { payment_status: 'paid', shipping_review: true, risk_hold: true, fulfillment_status: 'held' });
          const f = await one(pg, 'select manual_hold,status,supplier_order_id,shipping_address from print_fulfillments where order_id=$1', [pending.order.id]);
          assert.equal(f.manual_hold, true); assert.equal(f.status, 'held'); assert.equal(f.supplier_order_id, null);
          assert.equal(f.shipping_address.zipcode, actual.postalCode ?? null);
          assert.equal(f.shipping_address.state, actual.state ?? null);
          assert.doesNotMatch(JSON.stringify(f.shipping_address), /DROP THIS FIELD|secret/);
          assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='commerce_hold' and reason='shipping_review'", [pending.order.id])).n, 1);
          await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [pending.order.id, randomUUID(), 'release', 'Reviewed']), /shipping_review_unresolved/);
          await assert.rejects(jsonRpc(pg, 'print_admin_action', [pending.order.id, null, randomUUID(), 'release', 'Reviewed']), /shipping_review_unresolved/);
          await assert.rejects(jsonRpc(pg, 'print_admin_action', [pending.order.id, null, randomUUID(), 'retry-supplier', 'Reviewed']), /payment_unresolved/);
          const badMoney = await event(pg, 'checkout.session.async_payment_succeeded', { ...pending.envelope,
            shippingAddress: actual, shippingCents: pending.envelope.shippingCents + 1, totalCents: pending.envelope.totalCents + 1 });
          assert.equal(badMoney.result.ok, false);
          assert.equal((await one(pg, 'select count(*)::int n from payments where order_id=$1', [pending.order.id])).n, 1);
        }
      } finally { await pg.exec('update commerce_settings set auto_preparation_enabled=false'); }
    });
    await t.test('shipping reconciliation attests full actual address using pinned policy and leaves separate release required', async () => {
      const pending = await checkout(pg, { count: 2 });
      const actual = { ...fullDestination, state: 'ny', postalCode: ' 10001-1234 ', line1: ' 123 Fixture Street ' };
      assert.equal((await event(pg, 'checkout.session.completed', { ...pending.envelope, shippingAddress: actual })).result.ok, true);
      const actor = randomUUID(), args = [pending.order.id, actor, 'Actual eligible Stripe destination verified', actual];
      const before = await one(pg, 'select expected_shipping_destination,shipping_policy_snapshot,commerce_cost_snapshot,product_snapshot,request_params from checkout_sessions where order_id=$1', [pending.order.id]);
      const financial = await one(pg, 'select * from payments where order_id=$1', [pending.order.id]);
      const snapshots = await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]);
      for (const [dest, error] of [[destination, /shipping_address_invalid/], [{ ...actual, line1: 'Different street' }, /shipping_address_mismatch/],
        [{ ...actual, postalCode: '94107' }, /shipping_address_mismatch/]])
        await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', [...args.slice(0, 3), dest]), error);
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', [pending.order.id, 'forged', 'Review', actual]), /admin_justification_required/);
      await pg.query("update print_fulfillments set lease_until=now()+interval '1 minute',lease_token=gen_random_uuid() where order_id=$1", [pending.order.id]);
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', args), /fulfillment_already_claimed/);
      await pg.query('update print_fulfillments set lease_until=null,lease_token=null where order_id=$1', [pending.order.id]);
      const job = await one(pg, 'select id from print_preparation_jobs where order_id=$1 limit 1', [pending.order.id]);
      await pg.query("update print_preparation_jobs set lease_until=now()+interval '1 minute',lease_token=gen_random_uuid() where id=$1", [job.id]);
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', args), /fulfillment_already_claimed/);
      await pg.query('update print_preparation_jobs set lease_until=null,lease_token=null where id=$1', [job.id]);
      // Live policy has become ineligible and far more expensive. Only the
      // immutable order bracket and charged shipping may authorize this review.
      await pg.exec(`update commerce_settings set allowed_states=array['CA'],shipping_brackets='[{"minUnits":1,"maxUnits":99,"costCents":99000}]';
        update cart_settings set standard_shipping_cents=99000,free_shipping_threshold_cents=999999`);
      try {
        const result = await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_resolve_shipping', args));
        assert.deepEqual(result, { orderId: pending.order.id, shippingReview: false, fulfillmentStatus: 'held' });
        assert.deepEqual(await jsonRpc(pg, 'commerce_resolve_shipping', args), result);
        const reviewed = await one(pg, 'select shipping_review,risk_hold,shipping_review_receipt from checkout_sessions where order_id=$1', [pending.order.id]);
        assert.equal(reviewed.shipping_review, false); assert.equal(reviewed.risk_hold, true);
        assert.deepEqual(reviewed.shipping_review_receipt.destination, { country: 'US', state: 'NY', postalCode: '10001-1234' });
        assert.equal(reviewed.shipping_review_receipt.units, 2);
        assert.equal(reviewed.shipping_review_receipt.supplierShippingCostCents, 1200);
        assert.equal(reviewed.shipping_review_receipt.shippingCents, 0);
        assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='commerce_shipping_resolved'", [pending.order.id])).n, 1);
        assert.equal((await one(pg, 'select manual_hold from print_fulfillments where order_id=$1', [pending.order.id])).manual_hold, true);
        assert.deepEqual(await one(pg, 'select * from payments where order_id=$1', [pending.order.id]), financial);
        assert.deepEqual(await one(pg, 'select items,procurement_snapshot from gallery_orders where id=$1', [pending.order.id]), snapshots);
        assert.deepEqual(await one(pg, 'select expected_shipping_destination,shipping_policy_snapshot,commerce_cost_snapshot,product_snapshot,request_params from checkout_sessions where order_id=$1', [pending.order.id]), before);
        await jsonRpc(pg, 'commerce_admin_action', [pending.order.id, actor, 'release', 'Separate manufacture approval']);
        assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', { ...pending.envelope, shippingAddress: actual, riskHold: true })).result.ok, true);
        assert.deepEqual(await one(pg, 'select manual_hold,status from print_fulfillments where order_id=$1', [pending.order.id]), { manual_hold: false, status: 'preparing' });
      } finally {
        await pg.query('update commerce_settings set allowed_states=$1,shipping_brackets=$2',
          [before.shipping_policy_snapshot.allowedStates, JSON.stringify(before.shipping_policy_snapshot.brackets)]);
        await pg.exec('update cart_settings set standard_shipping_cents=750,free_shipping_threshold_cents=9900');
      }
    });
    await t.test('shipping review cannot reconcile unsupported addresses, unresolved refunds/disputes or submitted manufacture', async () => {
      const actor = randomUUID();
      for (const actual of [{ ...fullDestination, state: 'AK' }, { ...fullDestination, line1: '' }, { ...fullDestination, postalCode: 'invalid' }]) {
        const pending = await checkout(pg);
        assert.equal((await event(pg, 'checkout.session.completed', { ...pending.envelope, shippingAddress: actual })).result.ok, true);
        await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', [pending.order.id, actor, 'Cannot fix paid address', actual]), /shipping_destination_ineligible|shipping_address_invalid/);
        assert.equal((await one(pg, 'select shipping_review from checkout_sessions where order_id=$1', [pending.order.id])).shipping_review, true);
      }
      const pending = await checkout(pg), actual = { ...fullDestination, postalCode: '94108' };
      await event(pg, 'checkout.session.completed', { ...pending.envelope, shippingAddress: actual });
      const args = [pending.order.id, actor, 'Review', actual];
      await pg.query('update print_fulfillments set submission_started=true where order_id=$1', [pending.order.id]);
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', args), /fulfillment_already_claimed/);
      await pg.query('update print_fulfillments set submission_started=false where order_id=$1', [pending.order.id]);
      await jsonRpc(pg, 'commerce_prepare_refund', [pending.order.id, actor, randomUUID(), 100, 'Pending refund']);
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', args), /payment_unresolved/);
      await event(pg, 'charge.dispute.created', { paymentIntentId: pending.envelope.paymentIntentId, disputeId: 'dp_shipping_review', currency: 'usd', amountCents: 100, status: 'needs_response' });
      await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', args), /payment_unresolved/);
    });
    await t.test('retrieved-session scope, settled amount and unique intent cannot be changed by replay', async () => {
      for (const [integration, live] of [['other-integration', false], ['goodcompany', true]]) {
        const wrongScope = await receive(pg, 'checkout.session.completed', paid.envelope, randomUUID(), integration, live);
        assert.equal((await processEvent(pg, wrongScope.id)).ok, false);
      }
      const changed = await event(pg, 'checkout.session.completed', { ...paid.envelope,
        taxCents: 801, totalCents: paid.envelope.totalCents + 1 });
      assert.equal(changed.result.ok, false);
      const other = await checkout(pg);
      assert.equal((await event(pg, 'checkout.session.completed', { ...other.envelope, paymentIntentId: paid.envelope.paymentIntentId })).result.ok, false);
      assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [other.order.id])).status, 'pending');
      assert.equal((await one(pg, 'select count(*)::int n from payments where order_id=$1', [other.order.id])).n, 0);
      assert.equal((await cart(pg, other.s)).items.length, 1);
    });
    await t.test('failed/expired never remove cart or reverse paid; late async success settles an expired attempt', async () => {
      const pending = await checkout(pg);
      assert.equal((await event(pg, 'checkout.session.async_payment_failed', pending.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select payment_status from checkout_sessions where order_id=$1', [pending.order.id])).payment_status, 'failed');
      assert.equal((await cart(pg, pending.s)).items.length, 1);
      assert.equal((await event(pg, 'checkout.session.expired', pending.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select checkout_expired from gallery_orders where id=$1', [pending.order.id])).checkout_expired, true);
      assert.equal((await cart(pg, pending.s)).items.length, 1);
      assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='payment_status' and reason in ('failed','canceled')", [pending.order.id])).n, 2);
      const secondAttempt = await jsonRpc(pg, 'snapshot_checkout', [pending.s, { ...pending.body, mutationId: randomUUID() }]);
      assert.notEqual(secondAttempt.id, pending.order.id);
      assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', pending.envelope)).result.ok, true);
      assert.equal((await event(pg, 'checkout.session.expired', pending.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select payment_status from checkout_sessions where order_id=$1', [pending.order.id])).payment_status, 'paid');
      assert.equal((await jsonRpc(pg, 'snapshot_checkout', [pending.s, pending.body])).id, pending.order.id); // converted cart receipt
      assert.equal((await event(pg, 'checkout.session.async_payment_failed', paid.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select payment_status from checkout_sessions where order_id=$1', [paid.order.id])).payment_status, 'paid');
      assert.equal((await event(pg, 'customer.updated', { unrelated: 'ignored' })).result.ignored, true);
    });
    await t.test('risk and default holds; service admin release, lease/submission and unresolved-payment safeguards', async () => {
      const actor = randomUUID();
      await jsonRpc(pg, 'commerce_admin_action', [paid.order.id, actor, 'release', 'Verified operator approval']);
      assert.equal((await one(pg, 'select manual_hold from print_fulfillments where order_id=$1', [paid.order.id])).manual_hold, false);
      assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', paid.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select manual_hold from print_fulfillments where order_id=$1', [paid.order.id])).manual_hold, false);
      await pg.query("update print_fulfillments set lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute' where order_id=$1", [paid.order.id]);
      await jsonRpc(pg, 'commerce_admin_action', [paid.order.id, actor, 'hold', 'Lease test']);
      await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [paid.order.id, actor, 'release', 'Lease test']), /fulfillment_already_claimed/);
      await pg.query('update print_fulfillments set lease_token=null,lease_until=null where order_id=$1', [paid.order.id]);
      await jsonRpc(pg, 'commerce_admin_action', [paid.order.id, actor, 'hold', 'Manual review']);
      await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [paid.order.id, 'browser-actor', 'release', 'Forged']), /admin_justification_required/);
      await pg.exec('update commerce_settings set auto_preparation_enabled=true');
      const risky = await checkout(pg);
      assert.equal((await event(pg, 'checkout.session.completed', { ...risky.envelope, riskHold: true })).result.ok, true);
      assert.equal((await one(pg, 'select risk_hold from checkout_sessions where order_id=$1', [risky.order.id])).risk_hold, true);
      assert.deepEqual(await one(pg, 'select manual_hold,status from print_fulfillments where order_id=$1', [risky.order.id]), { manual_hold: true, status: 'held' });
      await jsonRpc(pg, 'commerce_admin_action', [risky.order.id, actor, 'release', 'Risk reviewed']);
      assert.equal((await event(pg, 'checkout.session.async_payment_succeeded', { ...risky.envelope, riskHold: true })).result.ok, true);
      assert.deepEqual(await one(pg, 'select manual_hold,status from print_fulfillments where order_id=$1', [risky.order.id]), { manual_hold: false, status: 'preparing' });
      assert.equal((await one(pg, 'select risk_hold from checkout_sessions where order_id=$1', [risky.order.id])).risk_hold, false);
      await pg.exec('update commerce_settings set auto_preparation_enabled=false');
    });
    await t.test('restored expiry validates owner/binding; print-admin gates retry and projects legacy fulfillment states', async () => {
      const pending = await checkout(pg), actor = randomUUID(), stranger = await owner(pg);
      await asRole(pg, 'service_role', () => assert.rejects(jsonRpc(pg, 'expire_cart_checkout', [stranger, pending.order.id, pending.envelope.sessionId]), /order_not_found/));
      await asRole(pg, 'service_role', () => assert.rejects(jsonRpc(pg, 'expire_cart_checkout', [pending.s, pending.order.id, 'cs_wrong']), /order_not_found/));
      const expired = await asRole(pg, 'service_role', () => jsonRpc(pg, 'expire_cart_checkout', [pending.s, pending.order.id, pending.envelope.sessionId]));
      assert.equal(expired.checkout_expired, true); assert.equal(expired.status, 'pending');
      assert.equal((await cart(pg, pending.s)).items.length, 1);
      const attempt = await jsonRpc(pg, 'snapshot_checkout', [pending.s, { ...pending.body, mutationId: randomUUID() }]);
      assert.notEqual(attempt.id, pending.order.id);
      // Settling the old attempt is still valid; expiring it again cannot reverse payment.
      assert.equal((await event(pg, 'checkout.session.completed', pending.envelope)).result.ok, true);
      assert.equal((await jsonRpc(pg, 'expire_cart_checkout', [pending.s, pending.order.id, pending.envelope.sessionId])).status, 'paid');
      const job = await one(pg, 'select id from print_preparation_jobs where order_id=$1', [pending.order.id]);
      await pg.query("update print_preparation_jobs set status='failed' where id=$1", [job.id]);
      await asRole(pg, 'service_role', () => jsonRpc(pg, 'print_admin_action', [pending.order.id, job.id, actor, 'retry', 'Local operator retry']));
      assert.equal((await one(pg, 'select status from print_preparation_jobs where id=$1', [job.id])).status, 'queued');
      await pg.query("update print_fulfillments set lease_until=now()+interval '1 minute',lease_token=gen_random_uuid() where order_id=$1", [pending.order.id]);
      await asRole(pg, 'service_role', () => jsonRpc(pg, 'print_admin_action', [pending.order.id, null, actor, 'hold', 'Hold active worker']));
      await assert.rejects(jsonRpc(pg, 'print_admin_action', [pending.order.id, null, actor, 'release', 'No active lease bypass']), /fulfillment_already_claimed/);
      await pg.query('update print_fulfillments set lease_until=null,lease_token=null where order_id=$1', [pending.order.id]);
      await jsonRpc(pg, 'print_admin_action', [pending.order.id, null, actor, 'release', 'Verified release']);
      for (const [status, supplier, projected] of [
        ['submitting', null, 'submitting'], ['submitted', 'Pending', 'submitted'], ['supplier_review', 'PendingFulfillmentAction', 'supplier_review'],
        ['submitted', 'Printing', 'in_production'], ['submitted', 'Shipped', 'shipped'], ['submitted', 'Delivered', 'delivered'], ['submitted', 'Canceled', 'canceled'],
      ]) {
        await pg.query('update print_fulfillments set status=$2,supplier_status=$3 where order_id=$1', [pending.order.id, status, supplier]);
        assert.equal((await one(pg, 'select fulfillment_status from checkout_sessions where order_id=$1', [pending.order.id])).fulfillment_status, projected);
      }
      await jsonRpc(pg, 'commerce_prepare_refund', [pending.order.id, actor, randomUUID(), 100, 'Review refund']);
      for (const action of ['approve', 'retry', 'release', 'retry-supplier'])
        await assert.rejects(jsonRpc(pg, 'print_admin_action', [pending.order.id, job.id, actor, action, 'Cannot bypass payment review']), /payment_unresolved/);
      await jsonRpc(pg, 'print_admin_action', [pending.order.id, null, actor, 'hold', 'Hold remains safe']);
    });
    await t.test('refund retry, idempotent admin reservation, authoritative transitions and duplicate prevention', async () => {
      assert.equal((await processEvent(pg, paid.earlyRefund.id)).ok, true);
      assert.equal((await one(pg, 'select status,refunded_cents from payments where order_id=$1', [paid.order.id])).refunded_cents, 100);
      const request = randomUUID(), actor = randomUUID();
      const args = [paid.order.id, actor, request, 200, 'Approved partial refund'];
      const prepared = await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_prepare_refund', args));
      assert.equal(prepared.idempotencyKey, `commerce-refund-${request}`);
      assert.equal(prepared.paymentIntentId, paid.envelope.paymentIntentId);
      assert.equal(prepared.status, 'requested');
      assert.deepEqual(await jsonRpc(pg, 'commerce_prepare_refund', args), prepared); // failed HTTP request retries unchanged
      await assert.rejects(jsonRpc(pg, 'commerce_prepare_refund', [paid.order.id, actor, request, 201, 'Approved partial refund']), /idempotency_conflict/);
      await assert.rejects(jsonRpc(pg, 'commerce_prepare_refund', [paid.order.id, actor, randomUUID(), paid.envelope.totalCents, 'Too much']), /refund_exceeds_payment/);
      await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [paid.order.id, actor, 'release', 'Cannot release']), /payment_unresolved/);
      const refund = { refundId: 're_admin_fixture', requestId: request, paymentIntentId: paid.envelope.paymentIntentId,
        amountCents: 200, currency: 'usd', status: 'pending', createdAt: '2026-12-06T01:00:00Z' };
      const bound = await asRole(pg, 'service_role', () => jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, request, refund.refundId]));
      assert.deepEqual(bound, { requestId: request, refundId: refund.refundId, status: 'requested' });
      assert.deepEqual(await jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, request, refund.refundId]), bound);
      assert.equal((await one(pg, 'select refunded_cents from payments where order_id=$1', [paid.order.id])).refunded_cents, 100);
      assert.equal((await one(pg, "select count(*)::int n from audit_logs where order_id=$1 and action='commerce_refund_bound'", [paid.order.id])).n, 1);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, request, 're_different']), /refund_binding_immutable/);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [randomUUID(), request, refund.refundId]), /refund_reservation_mismatch/);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, randomUUID(), 're_missing']), /refund_reservation_mismatch/);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, request, 'pi_wrong']), /refund_binding_invalid/);
      await assert.rejects(pg.query("update refunds set external_id='re_changed' where request_uuid=$1", [request]), /refund_immutable/);
      assert.equal((await event(pg, 'refund.created', refund)).result.ok, true);
      assert.equal((await event(pg, 'refund.updated', { ...refund, status: 'succeeded' })).result.ok, true);
      assert.equal((await jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, request, refund.refundId])).status, 'succeeded');
      assert.equal((await event(pg, 'refund.updated', refund)).result.ok, true); // out-of-order pending
      assert.equal((await event(pg, 'refund.updated', { ...refund, status: 'succeeded' })).result.ok, true);
      assert.deepEqual(await one(pg, 'select status,refunded_cents from payments where order_id=$1', [paid.order.id]), { status: 'partially_refunded', refunded_cents: 300 });
      assert.equal((await one(pg, 'select count(*)::int n from refunds where request_uuid=$1', [request])).n, 1);
      assert.equal((await one(pg, "select count(*)::int n from analytics_events where session_id=$1 and event_name='refund'", [paid.s])).n, 2);
      assert.equal((await event(pg, 'checkout.session.completed', paid.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'partially_refunded');
      const failedRefund = { ...refund, requestId: undefined, refundId: 're_failed_fixture', amountCents: 50, status: 'failed' };
      assert.equal((await event(pg, 'refund.failed', failedRefund)).result.ok, true);
      assert.equal((await one(pg, "select status from refunds where external_id='re_failed_fixture'")).status, 'failed');
      assert.equal((await event(pg, 'refund.updated', { ...failedRefund, status: 'pending' })).result.ok, true);
      assert.equal((await one(pg, "select status from refunds where external_id='re_failed_fixture'")).status, 'failed');
      assert.equal((await event(pg, 'refund.updated', { ...refund, amountCents: 201 })).result.ok, false);
      const full = { ...refund, requestId: undefined, refundId: 're_remainder_fixture', amountCents: paid.envelope.totalCents - 300, status: 'succeeded' };
      assert.equal((await event(pg, 'charge.refunded', full)).result.ok, true);
      assert.equal((await one(pg, 'select payment_status from checkout_sessions where order_id=$1', [paid.order.id])).payment_status, 'refunded');
      assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [paid.order.id])).status, 'paid');
    });
    await t.test('refund response binding rejects cross-reservation collisions and settles through webhook without metadata', async () => {
      const pending = await checkout(pg), actor = randomUUID();
      await event(pg, 'checkout.session.completed', pending.envelope);
      const request = randomUUID(), other = randomUUID();
      await jsonRpc(pg, 'commerce_prepare_refund', [pending.order.id, actor, request, 100, 'First refund']);
      await jsonRpc(pg, 'commerce_prepare_refund', [pending.order.id, actor, other, 100, 'Second refund']);
      const before = await one(pg, 'select * from payments where order_id=$1', [pending.order.id]);
      const reservation = await one(pg, 'select id,status,created_at from refunds where request_uuid=$1', [request]);
      await jsonRpc(pg, 'commerce_bind_refund', [pending.order.id, request, 're_bound_no_metadata']);
      assert.deepEqual(await one(pg, 'select id,status,created_at from refunds where request_uuid=$1', [request]), reservation);
      assert.deepEqual(await one(pg, 'select * from payments where order_id=$1', [pending.order.id]), before);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [null, request, 're_bound_no_metadata']), /refund_reservation_mismatch/);
      await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [pending.order.id, other, 're_bound_no_metadata']), /refund_binding_conflict/);
      assert.equal((await one(pg, 'select external_id from refunds where request_uuid=$1', [other])).external_id, null);
      assert.equal((await event(pg, 'refund.updated', { refundId: 're_bound_no_metadata', paymentIntentId: pending.envelope.paymentIntentId,
        currency: 'usd', amountCents: 100, status: 'succeeded', createdAt: '2026-12-06T02:00:00Z' })).result.ok, true);
      assert.equal((await one(pg, 'select status from refunds where request_uuid=$1', [request])).status, 'succeeded');
      assert.equal((await one(pg, 'select refunded_cents from payments where order_id=$1', [pending.order.id])).refunded_cents, 100);
      assert.equal((await one(pg, 'select count(*)::int n from refunds where order_id=$1', [pending.order.id])).n, 2);
    });
    await t.test('duplicate refund event streams count once, terminal success wins and hash conflicts fail closed', async () => {
      const pending = await checkout(pg);
      assert.equal((await event(pg, 'checkout.session.completed', pending.envelope)).result.ok, true);
      const refund = { refundId: 're_audit_duplicate', paymentIntentId: pending.envelope.paymentIntentId,
        amountCents: 100, currency: 'usd', status: 'succeeded', createdAt: '2026-12-06T02:00:00Z' };
      // Independent charge-wide and refund-specific deliveries are queued
      // together. PGlite serializes execution; this is not a multi-process PG race test.
      const events = await Promise.all(['charge.refunded', 'refund.updated'].map(kind => receive(pg, kind, refund)));
      const results = await Promise.all(events.map(e => processEvent(pg, e.id)));
      assert.ok(results.every(result => result.ok));
      assert.equal((await one(pg, 'select count(*)::int n from refunds where order_id=$1', [pending.order.id])).n, 1);
      assert.equal((await one(pg, 'select refunded_cents from payments where order_id=$1', [pending.order.id])).refunded_cents, 100);
      assert.equal((await one(pg, "select count(*)::int n from analytics_events where session_id=$1 and event_name='refund'", [pending.s])).n, 1);
      for (const status of ['failed', 'pending']) {
        assert.equal((await event(pg, 'refund.updated', { ...refund, status, createdAt: '2026-12-06T01:00:00Z' })).result.ok, true);
        assert.equal((await one(pg, "select status from refunds where external_id='re_audit_duplicate'")).status, 'succeeded');
      }
      await assert.rejects(receive(pg, 'refund.updated', { ...refund, amountCents: 101 }, events[1].external), /webhook_hash_conflict/);
      assert.equal((await one(pg, 'select refunded_cents from payments where order_id=$1', [pending.order.id])).refunded_cents, 100);
      assert.equal((await event(pg, 'refund.updated', { ...refund, refundId: 're_audit_excess', amountCents: pending.envelope.totalCents })).result.ok, false);
      assert.equal((await one(pg, 'select count(*)::int n from refunds where order_id=$1', [pending.order.id])).n, 1);
    });
    await t.test('disputes hold settlement, won restores refund-derived state, lost never regresses', async () => {
      const dispute = { disputeId: 'dp_fixture', paymentIntentId: paid.envelope.paymentIntentId, currency: 'usd', amountCents: 100, status: 'needs_response' };
      assert.equal((await event(pg, 'charge.dispute.created', dispute)).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'disputed');
      assert.equal((await event(pg, 'checkout.session.completed', paid.envelope)).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'disputed');
      assert.equal((await event(pg, 'charge.dispute.closed', { ...dispute, status: 'won' })).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'refunded');
      assert.equal((await event(pg, 'charge.dispute.created', dispute)).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'refunded');
      const lost = { ...dispute, disputeId: 'dp_lost_fixture', status: 'lost' };
      assert.equal((await event(pg, 'charge.dispute.closed', lost)).result.ok, true);
      assert.equal((await one(pg, 'select status from payments where order_id=$1', [paid.order.id])).status, 'disputed');
      await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [paid.order.id, randomUUID(), 'release', 'Cannot bypass dispute']), /payment_unresolved/);
    });
    await t.test('RLS and ACLs deny customer costs/inbox/refunds and every hidden bypass RPC', async () => {
      const hidden = ['commerce_settings', 'commerce_bundle_prices', 'checkout_sessions', 'payments', 'refunds', 'order_email_outbox',
        'cost_reservations', 'cost_events', 'audit_logs', 'webhook_events', 'orders'];
      for (const role of ['anon', 'authenticated']) await asRole(pg, role, async () => {
        for (const table of hidden) await assert.rejects(pg.exec(`select * from ${table}`), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'snapshot_checkout', [paid.s, paid.body]), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'commerce_process_webhook', [paid.earlyRefund.id]), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'commerce_admin_action', [paid.order.id, randomUUID(), 'release', 'Forged']), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'commerce_prepare_refund', [paid.order.id, randomUUID(), randomUUID(), 1, 'Forged']), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'commerce_bind_refund', [paid.order.id, randomUUID(), 're_forged']), /permission denied/);
        await assert.rejects(jsonRpc(pg, 'commerce_resolve_shipping', [paid.order.id, randomUUID(), 'Forged', fullDestination]), /permission denied/);
        await assert.rejects(pg.exec('select procurement_snapshot from gallery_orders'), /permission denied/);
        for (const query of ['select generation_cost from artworks', 'select generation_cost from artwork_versions', 'select shipping_cost_cents from shipments'])
          await assert.rejects(pg.exec(query), /permission denied/);
      });
      const internals = ['commerce_legacy_mutate_cart_internal', 'commerce_foundation_snapshot_internal', 'foundation_snapshot_checkout_internal',
        'commerce_legacy_cart_render_internal', 'commerce_legacy_cart_reprice_internal', 'commerce_legacy_print_admin_internal',
        'commerce_shipping_policy_quote', 'commerce_cart_shipping', 'commerce_bundle_margin_guard', 'commerce_sync_fulfillment',
        'record_gallery_payment', 'record_print_payment'];
      for (const fn of internals) assert.equal((await one(pg, `select bool_or(has_function_privilege('service_role',oid,'EXECUTE')) allowed
        from pg_proc where pronamespace='public'::regnamespace and proname=$1`, [fn])).allowed, false, fn);
      for (const fn of ['print_admin_action', 'expire_cart_checkout', 'commerce_bind_refund', 'commerce_resolve_shipping']) {
        assert.equal((await one(pg, `select has_function_privilege('service_role',oid,'EXECUTE') allowed
          from pg_proc where pronamespace='public'::regnamespace and proname=$1`, [fn])).allowed, true);
        for (const role of ['anon', 'authenticated']) assert.equal((await one(pg, `select has_function_privilege($1,oid,'EXECUTE') allowed
          from pg_proc where pronamespace='public'::regnamespace and proname=$2`, [role, fn])).allowed, false);
      }
      assert.equal((await one(pg, `select count(*)::int n from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity`)).n, 0);
      assert.equal((await one(pg, `select count(*)::int n from pg_policies where tablename in ('checkout_sessions','payments','refunds','commerce_settings','commerce_bundle_prices','order_email_outbox')`)).n, 0);
      const customer = randomUUID(); await pg.query('insert into auth.users(id) values($1)', [customer]);
      const visible = await checkout(pg, { customer });
      await asRole(pg, 'authenticated', async () => {
        assert.equal((await one(pg, 'select id,total_cents from gallery_orders where id=$1', [visible.order.id])).id, visible.order.id);
        await assert.rejects(pg.query('select items from gallery_orders where id=$1', [visible.order.id]), /permission denied/);
        await assert.rejects(pg.query('select snapshot from order_items where order_id=$1', [visible.order.id]), /permission denied/);
        await assert.rejects(pg.query('select count(*) from order_items where order_id=$1', [visible.order.id]), /permission denied/);
        assert.equal((await one(pg, 'select count(*)::int n from gallery_orders where id=$1', [paid.order.id])).n, 0);
      }, customer);
      assert.ok((await one(pg, 'select count(*)::int n from audit_logs')).n > 0);
      await assert.rejects(pg.exec("update print_fulfillment_audit set action='tampered'"), /artwork_version_immutable/);
    });
  } finally { await pg.close(); }
});