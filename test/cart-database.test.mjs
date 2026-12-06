import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { getCart, mutateCart, claimCart, snapshotCheckout, expireCartCheckout, stripeLineItems } from '../cart.mjs';

const migrationDirectory = new URL('../supabase/migrations/', import.meta.url);

function adapter(pg) {
  return {
    rpc: async (name, args) => {
      const keys = Object.keys(args);
      try {
        const result = await pg.query(`select public.${name}(${keys.map((key, i) => `${key} => $${i + 1}`).join(',')}) as data`,
          keys.map(key => typeof args[key] === 'object' ? JSON.stringify(args[key]) : args[key]));
        return { data: result.rows[0].data, error: null };
      } catch (error) { return { data: null, error }; }
    },
    storage: { from: bucket => ({ createSignedUrl: async path => ({ data: { signedUrl: `https://private.example/${bucket}/${path}?nonce=${randomUUID()}` }, error: null }) }) },
  };
}

async function owner(pg, name) {
  return (await pg.query('insert into guest_sessions(token_hash) values($1) returning *', [name])).rows[0];
}

async function artwork(pg, session, design = 'oil-0', photo = null) {
  if (!photo) {
    const info = JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] });
    photo = (await pg.query('select (reserve_photo($1,$2,$3,$4,0.02,1000)).*', [session.id, randomUUID(), 'Miso', info])).rows[0];
    await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  }
  const art = (await pg.query('select (queue_artwork($1,$2,$3,$4,$5,1,1000,1000,1000)).*', [session.id, photo.id, design, 'v1', 'test-model'])).rows[0];
  const paths = [`${session.id}/${art.id}/master.png`, `${session.id}/${art.id}/preview.webp`];
  await pg.query("update artworks set generation_status='ready',master_storage_path=$2,preview_storage_path=$3,width_px=3000,height_px=4000 where id=$1", [art.id, ...paths]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", paths);
  return { ...art, photo, paths };
}

const selection = (art, overrides = {}) => ({ artworkId: art.id, size: '12 × 16', frame: 'oak', quantity: 1, ...overrides });
const add = (db, session, cart, item, mutationId = randomUUID()) => mutateCart(db, session, { type: 'add', revision: cart.revision, mutationId, item });
const update = (db, session, cart, itemId, item) => mutateCart(db, session, { type: 'update', revision: cart.revision, mutationId: randomUUID(), itemId, item });

test('persistent carts: real PostgreSQL source of truth and protected snapshots', async t => {
  const pg = new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));
      grant usage on schema storage to service_role; grant all on storage.objects to service_role;`);
    const migrations = (await readdir(migrationDirectory)).sort();
    for (const name of migrations.filter(name => name < '202612050005')) {
      await pg.exec((await readFile(new URL(name, migrationDirectory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    }
    const legacy = await owner(pg, 'legacy');
    const legacyArt = await artwork(pg, legacy);
    await pg.query('update guest_sessions set cart=$1 where id=$2', [JSON.stringify([selection(legacyArt, { quantity: 2 })]), legacy.id]);
    await pg.exec(await readFile(new URL('202612050005_persistent_carts.sql', migrationDirectory), 'utf8'));
    await pg.exec(await readFile(new URL('202612050006_print_pipeline.sql', migrationDirectory), 'utf8'));
    const db = adapter(pg);

    await t.test('migration applies and preserves exact legacy artwork; seeds 24 variants', async () => {
      const cart = await getCart(db, legacy);
      assert.equal(cart.items.length, 1);
      assert.equal(cart.items[0].artworkId, legacyArt.id);
      assert.equal(cart.items[0].quantity, 2);
      assert.equal(cart.items[0].productId, 'oil-0');
      assert.equal(cart.items[0].unitPriceCents, 8900);
      assert.equal(cart.guestSessionId, legacy.id);
      assert.equal(cart.customerId, null);
      assert.equal(cart.status, 'active');
      const storedCart = (await pg.query('select * from carts where id=$1', [cart.id])).rows[0];
      assert.equal(new Date(storedCart.expires_at) - new Date(storedCart.created_at), 180 * 86400000);
      const i = cart.items[0];
      assert.equal(i.designId, i.productId);
      assert.equal((await pg.query('select design_id from cart_items where id=$1', [i.id])).rows[0].design_id, i.productId);
      assert.equal(i.productVariantId, i.variantId);
      assert.deepEqual([i.printWidthInches,i.printHeightInches,i.aspectRatio,i.orientation], [12,16,'3:4','portrait']);
      assert.deepEqual([i.frameMaterial,i.frameFinish,i.frameTier], ['oak','natural','wood']);
      assert.equal(i.paperType, '230 gsm archival matte');
      assert.equal(i.matConfiguration, 'generous white mat');
      assert.equal(i.supplierProductId, null);
      assert.equal(i.bundleId, null);
      assert.ok(i.updatedAt);
      assert.equal((await pg.query('select unit_price_cents from cart_items where id=$1', [i.id])).rows[0].unit_price_cents, 8900);
      assert.equal(cart.totalCents, 17800);
      assert.ok(cart.items[0].previewUrl);
      assert.equal('masterStoragePath' in cart.items[0], false);
      assert.equal('previewStoragePath' in cart.items[0], false);
      assert.notEqual((await getCart(db, legacy)).items[0].previewUrl, cart.items[0].previewUrl);
      const variants = (await pg.query('select * from product_variants')).rows;
      assert.equal(variants.length, 24);
      for (const v of variants) {
        assert.equal(Number(v.print_width_inches) / Number(v.print_height_inches), 3 / 4);
        assert.equal(v.frame_material, v.frame.startsWith('metal-') ? 'metal' : 'oak');
        assert.equal(v.supplier_product_id, null);
      }
      assert.deepEqual([...new Set(variants.map(v => v.price_cents))].sort((a, b) => a - b), [6900, 8900, 14900]);
      assert.equal((await pg.query('select digital_addon_price_cents from cart_settings')).rows[0].digital_addon_price_cents, null);
      assert.equal((await pg.query('select duo_two_price_cents from cart_settings')).rows[0].duo_two_price_cents, null);
    });

    await t.test('analytics whitelist matches frontend; mutation deltas and receipts emit atomically once', async () => {
      const s = await owner(pg, 'analytics');
      const a = await artwork(pg, s);
      let c = await getCart(db, s);
      const events = async () => (await pg.query('select event_name from analytics_events where session_id=$1 order by created_at,id', [s.id])).rows.map(r => r.event_name);
      const count = async name => (await events()).filter(event => event === name).length;
      for (const event of ['cart_restored','cart_viewed','begin_checkout','checkout_abandoned']) {
        await pg.query('select cart_analytics($1,$2)', [s.id,event]);
        assert.equal(await count(event), 1);
      }
      for (const event of [null,'cart_checkout_started','add_to_cart','remove_from_cart','cart_item_updated','bundle_discount_applied','purchase','gallery_revenue']) {
        await assert.rejects(pg.query('select cart_analytics($1,$2)', [s.id,event]), /invalid_event/);
      }
      await assert.rejects(pg.query('select cart_analytics($1,$2,$3)', [legacy.id,'cart_viewed',a.id]), /artwork_not_found/);
      const body = { type: 'add', revision: c.revision, mutationId: randomUUID(), item: selection(a) };
      c = await mutateCart(db, s, body);
      await mutateCart(db, s, body);
      assert.equal(await count('add_to_cart'), 1);
      c = await add(db, s, c, selection(a, { quantity: 2 }));
      assert.equal(await count('add_to_cart'), 2);
      assert.equal(await count('bundle_discount_applied'), 1);
      const noop = { type: 'update', revision: c.revision, mutationId: randomUUID(), itemId: c.items[0].id, item: { quantity: 3 } };
      c = await mutateCart(db, s, noop);
      await mutateCart(db, s, noop);
      assert.equal(await count('cart_item_updated'), 0);
      c = await update(db, s, c, c.items[0].id, { quantity: 4 });
      assert.equal(await count('cart_item_updated'), 1);
      assert.equal(await count('bundle_discount_applied'), 1); // Same discount, no new application.
      const before = await events();
      await assert.rejects(add(db, s, c, selection(a, { quantity: 99 })), error => error.statusCode === 400);
      await assert.rejects(mutateCart(db, s, { ...noop, item: { quantity: 4 } }), error => error.code === 'idempotency_conflict');
      assert.deepEqual(await events(), before);
      c = await mutateCart(db, s, { type: 'remove', revision: c.revision, mutationId: randomUUID(), itemId: c.items[0].id });
      assert.equal(await count('remove_from_cart'), 1);
      const replace = { type: 'replace', revision: c.revision, mutationId: randomUUID(), items: [selection(a, { quantity: 3 })] };
      c = await mutateCart(db, s, replace);
      await mutateCart(db, s, replace);
      assert.equal(await count('add_to_cart'), 3);
      assert.equal(await count('bundle_discount_applied'), 2);
      c = await mutateCart(db, s, { type: 'replace', revision: c.revision, mutationId: randomUUID(), items: [] });
      assert.equal(await count('remove_from_cart'), 2);
      assert.equal(await count('cart_mutated'), 0);
    });

    await t.test('concurrent UUIDs reuse a revision; live receipts report binding, expiry and paid settlement', async () => {
      const s = await owner(pg, 'checkout-reuse');
      const foreign = await owner(pg, 'checkout-foreign');
      const a = await artwork(pg, s);
      let c = await add(db, s, await getCart(db, s), selection(a));
      const bodies = Array.from({ length: 3 }, () => ({ revision: c.revision, mutationId: randomUUID() }));
      const orders = await Promise.all(bodies.map(body => snapshotCheckout(db, s, body)));
      assert.equal(new Set(orders.map(o => o.id)).size, 1);
      const order = orders[0];
      assert.equal(order.checkoutState, 'pending');
      assert.ok(Math.abs(new Date(order.retentionRequiredUntil) - Date.now() - 180 * 86400000) < 10000);
      assert.equal((await pg.query('select count(*)::int n from gallery_orders where cart_id=$1', [c.id])).rows[0].n, 1);
      assert.equal((await pg.query("select count(*)::int n from analytics_events where session_id=$1 and event_name='cart_checkout_snapshotted'", [s.id])).rows[0].n, 1);
      await assert.rejects(pg.query('insert into gallery_orders(session_id,cart_id,cart_revision,items,amount_cents) values($1,$2,$3,$4,$5)',
        [s.id,c.id,c.revision,JSON.stringify(order.items),order.amountCents]), /duplicate key/);
      await assert.rejects(expireCartCheckout(db, s, order.id, 'cs_test_reuse'), error => error.code === 'order_not_found');
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id,'cs_test_reuse']);
      const bound = await snapshotCheckout(db, s, bodies[1]);
      assert.equal(bound.stripeSessionId, 'cs_test_reuse');
      assert.equal(bound.checkoutState, 'open');
      assert.equal(bound.checkoutIdentifier, order.checkoutIdentifier);
      await assert.rejects(expireCartCheckout(db, foreign, order.id, 'cs_test_reuse'), error => error.code === 'order_not_found');
      await assert.rejects(expireCartCheckout(db, s, order.id, 'cs_test_wrong'), error => error.code === 'order_not_found');
      const expired = await expireCartCheckout(db, s, order.id, 'cs_test_reuse');
      assert.equal(expired.checkoutState, 'expired');
      assert.deepEqual(await expireCartCheckout(db, s, order.id, 'cs_test_reuse'), expired);
      assert.deepEqual(await snapshotCheckout(db, s, bodies[0]), expired);
      await assert.rejects(pg.query('update gallery_orders set checkout_expired=false where id=$1', [order.id]), /checkout_binding_immutable/);
      const replacementBody = { revision: c.revision, mutationId: randomUUID() };
      const replacement = await snapshotCheckout(db, s, replacementBody);
      assert.notEqual(replacement.id, order.id);
      assert.notEqual(replacement.checkoutIdentifier, order.checkoutIdentifier);
      assert.equal(replacement.checkoutState, 'pending');
      assert.equal((await snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() })).id, replacement.id);
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [replacement.id,'cs_test_replacement']);
      c = await add(db, s, c, selection(a, { quantity: 2 }));
      await pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [replacement.id,'cs_test_replacement',replacement.amountCents,replacement.totalCents,'usd']);
      const paid = await snapshotCheckout(db, s, replacementBody); // Old revision still replays live state.
      assert.equal(paid.status, 'paid');
      assert.equal(paid.checkoutState, 'completed');
      assert.equal(paid.stripeSessionId, 'cs_test_replacement');
      assert.equal(paid.settledAmountCents, replacement.amountCents);
      assert.deepEqual(await expireCartCheckout(db, s, paid.id, 'cs_test_replacement'), paid);
      assert.equal((await getCart(db, s)).items[0].quantity, 2);
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select expire_cart_checkout($1,$2,$3)', [s.id,order.id,'cs_test_reuse']), /permission denied/);
      await pg.exec('reset role; set role authenticated');
      await assert.rejects(pg.query('select expire_cart_checkout($1,$2,$3)', [s.id,order.id,'cs_test_reuse']), /permission denied/);
      await pg.exec('reset role; set role service_role');
      assert.equal((await expireCartCheckout(db, s, paid.id, 'cs_test_replacement')).status, 'paid');
      await pg.exec('reset role');
    });

    const guest = await owner(pg, 'guest');
    const stranger = await owner(pg, 'stranger');
    const art = await artwork(pg, guest);
    const sibling = await artwork(pg, guest, 'oil-1', art.photo);
    const otherPet = await artwork(pg, guest, 'sketchbook-0');
    let cart = await getCart(db, guest);

    await t.test('operations are idempotent; concurrent same revisions have one winner', async () => {
      const body = { type: 'add', revision: cart.revision, mutationId: randomUUID(), item: selection(art) };
      const results = await Promise.all([mutateCart(db, guest, body), mutateCart(db, guest, body)]);
      assert.equal(results[0].revision, 1);
      assert.equal(results[1].revision, 1);
      assert.equal(results[0].items[0].quantity, 1);
      cart = await getCart(db, guest);
      await assert.rejects(mutateCart(db, guest, { ...body, item: selection(art, { quantity: 2 }) }), error => error.code === 'idempotency_conflict');
      const race = await Promise.allSettled([
        add(db, guest, cart, selection(art)), add(db, guest, cart, selection(sibling)),
      ]);
      assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(race.find(r => r.status === 'rejected').reason.code, 'revision_conflict');
      cart = await getCart(db, guest);
      assert.equal(cart.revision, 2);
      assert.equal(cart.items.reduce((n, i) => n + i.quantity, 0), 2);
      const before = (await pg.query('select count(*)::int n from artworks')).rows[0].n;
      await assert.rejects(add(db, stranger, await getCart(db, stranger), selection(art)), error => error.statusCode === 404);
      await assert.rejects(add(db, guest, cart, selection(art, { size: 'fake', unitPriceCents: 1 })), error => error.statusCode === 400);
      await assert.rejects(add(db, guest, cart, selection(art, { quantity: 1.5 })), error => error.statusCode === 400);
      assert.equal((await pg.query('select count(*)::int n from artworks')).rows[0].n, before);
      assert.equal((await getCart(db, guest)).revision, cart.revision);
    });

    await t.test('SQL pricing: same pet Gallery 3, no Duo, no overlapping sets, ignores client prices', async () => {
      cart = await mutateCart(db, guest, { type: 'replace', revision: cart.revision, mutationId: randomUUID(), items: [
        selection(art, { quantity: 2, unitPriceCents: 1 }), selection(sibling), selection(otherPet),
      ] });
      assert.equal(cart.subtotalCents, 35600);
      assert.equal(cart.discountCents, 4800);
      assert.equal(cart.totalCents, 30800);
      cart = await update(db, guest, cart, cart.items.find(i => i.artworkId === art.id).id, { quantity: 5 });
      assert.equal(cart.discountCents, 9600);
      assert.equal(cart.totalCents, 52700);
      cart = await mutateCart(db, guest, { type: 'replace', revision: cart.revision, mutationId: randomUUID(), items: [selection(art), selection(otherPet)] });
      assert.equal(cart.totalCents, 17800); // No unsupported $159 Duo.
      cart = await mutateCart(db, guest, { type: 'replace', revision: cart.revision, mutationId: randomUUID(), items: [selection(art, { quantity: 3, bundle: 'none' })] });
      assert.equal(cart.discountCents, 0);
      cart = await update(db, guest, cart, cart.items[0].id, { size: '9 × 12', quantity: 1 });
      assert.equal(cart.totalCents, 6900);
      assert.equal(cart.freeShippingEligible, false);
      // A catalog change is read immediately, not a price captured by the client.
      await pg.exec("update product_variants set price_cents=7000 where size='9 × 12' and frame='oak'");
      const oldRevision = cart.revision;
      cart = await getCart(db, guest);
      assert.equal(cart.totalCents, 7000);
      assert.equal(cart.revision, oldRevision + 1);
      assert.deepEqual(cart.notices, [{ code: 'price_changed', itemId: cart.items[0].id, previousUnitPriceCents: 6900, unitPriceCents: 7000 }]);
      assert.equal((await pg.query('select unit_price_cents from cart_items where id=$1', [cart.items[0].id])).rows[0].unit_price_cents, 7000);
      const restored = await getCart(db, guest);
      assert.deepEqual(restored.notices, []);
      assert.equal(restored.revision, cart.revision);
      await assert.rejects(snapshotCheckout(db, guest, { revision: oldRevision, mutationId: randomUUID() }), error => error.code === 'revision_conflict');
      await pg.exec("update product_variants set price_cents=6900 where size='9 × 12' and frame='oak'");
      cart = await getCart(db, guest);
      await assert.rejects(pg.exec("update product_variants set frame='changed' where size='9 × 12' and frame='oak'"), /invalid_variant_change/);
      await pg.exec("update product_variants set available=false where size='9 × 12' and frame='oak'");
      assert.equal((await getCart(db, guest)).items[0].available, false);
      await assert.rejects(snapshotCheckout(db, guest, { revision: cart.revision, mutationId: randomUUID() }), error => error.code === 'cart_unavailable');
      await pg.exec("update product_variants set available=true where size='9 × 12' and frame='oak'");
    });

    await t.test('exact immutable version retained across regeneration; unavailable addon blocks checkout', async () => {
      const versionId = cart.items[0].artworkVersionId;
      await pg.query("update artworks set master_storage_path='new/master.png',preview_storage_path='new/preview.webp' where id=$1", [art.id]);
      cart = await update(db, guest, cart, cart.items[0].id, { frame: 'black', digitalAddon: true });
      assert.equal(cart.items[0].artworkVersionId, versionId);
      assert.equal(cart.items[0].digitalAddon, true);
      assert.equal(cart.items[0].available, false);
      assert.equal(cart.items[0].unitPriceCents, 6900);
      await assert.rejects(snapshotCheckout(db, guest, { revision: cart.revision, mutationId: randomUUID() }), error => error.code === 'cart_unavailable');
      await pg.exec('update cart_settings set digital_addon_price_cents=2500');
      cart = await getCart(db, guest);
      assert.equal(cart.items[0].available, true);
      assert.equal(cart.items[0].unitPriceCents, 9400);
      await assert.rejects(update(db, guest, cart, cart.items[0].id, { artworkId: sibling.id }), error => error.code === 'artwork_identity_immutable');
      await assert.rejects(pg.query("update artwork_versions set preview_storage_path='changed' where id=$1", [versionId]), /artwork_version_immutable/);
      await assert.rejects(pg.query('delete from artworks where id=$1', [art.id]), /foreign key/);
      await pg.query('update artwork_version_availability set available=false where artwork_version_id=$1', [versionId]);
      assert.equal((await getCart(db, guest)).items.length, 1);
      await assert.rejects(snapshotCheckout(db, guest, { revision: cart.revision, mutationId: randomUUID() }), error => error.code === 'cart_unavailable');
      await pg.query('update artwork_version_availability set available=true where artwork_version_id=$1', [versionId]);
      await pg.exec('update cart_settings set digital_addon_price_cents=null');
      cart = await update(db, guest, cart, cart.items[0].id, { digitalAddon: false, size: '12 × 16', frame: 'oak', bundle: 'auto', quantity: 3 });
      assert.ok(cart.notices.some(n => n.code === 'price_changed'));
    });

    await t.test('Duo is opt-in and covers only remainder pairs, never Gallery 3 units', async () => {
      const s = await owner(pg, 'duo-config');
      const a = await artwork(pg, s);
      let c = await add(db, s, await getCart(db, s), selection(a, { quantity: 5 }));
      assert.equal(c.totalCents, 39700); // Gallery 3 + two full-price prints; Duo disabled.
      await pg.exec('update cart_settings set duo_two_price_cents=16001'); // Test-only configuration, not a marketed default.
      const stale = c.revision;
      await assert.rejects(snapshotCheckout(db, s, { revision: stale, mutationId: randomUUID() }), error => error.code === 'revision_conflict');
      c = await getCart(db, s);
      assert.equal(c.revision, stale + 1);
      assert.ok(c.notices.some(n => n.code === 'price_changed'));
      assert.equal(c.totalCents, 21900 + 16001);
      assert.equal(c.discountCents, 44500 - 37901);
      c = await update(db, s, c, c.items[0].id, { quantity: 8 });
      assert.equal(c.totalCents, 2 * 21900 + 16001);
      const order = await snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() });
      assert.equal(stripeLineItems(order).reduce((n,l) => n+l.quantity*l.price_data.unit_amount,0), c.totalCents);
      c = await update(db, s, c, c.items[0].id, { quantity: 4 });
      assert.equal(c.totalCents, 21900 + 8900); // One unpaired remainder.
      c = await update(db, s, c, c.items[0].id, { quantity: 5, bundle: 'gallery3' });
      assert.equal(c.totalCents, 21900 + 17800);
      c = await update(db, s, c, c.items[0].id, { quantity: 5, bundle: 'duo' });
      assert.equal(c.totalCents, 2 * 16001 + 8900);
      c = await update(db, s, c, c.items[0].id, { bundle: 'none' });
      assert.equal(c.totalCents, 44500);
      c = await update(db, s, c, c.items[0].id, { bundle: 'auto', size: '9 × 12' });
      assert.equal(c.discountCents, 0);
      await pg.exec('update cart_settings set duo_two_price_cents=null');
      cart = await getCart(db, guest);
    });

    await t.test('variant changes copy physical configuration without generating artwork or trusting client fields', async () => {
      const s = await owner(pg, 'physical-config');
      const a = await artwork(pg, s);
      let c = await add(db, s, await getCart(db, s), selection(a));
      const versionId = c.items[0].artworkVersionId;
      const before = (await pg.query('select count(*)::int n from artworks')).rows[0].n;
      c = await update(db, s, c, c.items[0].id, { size: '18 × 24', frame: 'metal-gold',
        printWidthInches: 1, frameMaterial: 'plastic', supplierProductId: 'invented', unitPriceCents: 1 });
      assert.deepEqual([c.items[0].printWidthInches,c.items[0].printHeightInches,c.items[0].frameMaterial,
        c.items[0].frameFinish,c.items[0].frameTier], [18,24,'metal','gold','metal']);
      assert.equal(c.items[0].supplierProductId, null);
      assert.equal(c.items[0].unitPriceCents, 14900);
      assert.equal(c.items[0].artworkVersionId, versionId);
      assert.equal((await pg.query('select count(*)::int n from artworks')).rows[0].n, before);
      await pg.exec("update product_variants set price_cents=15000 where size='18 × 24' and frame='metal-gold'");
      const revision = c.revision;
      c = await update(db, s, c, c.items[0].id, { quantity: 2 });
      assert.equal(c.totalCents, 30000);
      assert.equal(c.revision, revision + 2); // Reprice + user mutation.
      assert.deepEqual(c.notices, [{ code: 'price_changed', itemId: c.items[0].id, previousUnitPriceCents: 14900, unitPriceCents: 15000 }]);
      await pg.exec("update product_variants set price_cents=14900 where size='18 × 24' and frame='metal-gold'");
    });

    let paidOrder;
    await t.test('checkout is idempotent and immutable; payment preserves new quantities and changed configs', async () => {
      const body = { revision: cart.revision, mutationId: randomUUID(), totalCents: 1 };
      const order = await snapshotCheckout(db, guest, body);
      paidOrder = order;
      assert.deepEqual(await snapshotCheckout(db, guest, body), order);
      assert.equal(order.totalCents, 21900);
      assert.equal(order.cartId, cart.id);
      assert.equal(order.cartRevision, cart.revision);
      assert.deepEqual(order.items.map(i => i.masterStoragePath), [art.paths[0]]);
      const stripeLines = stripeLineItems(order);
      assert.equal(stripeLines.reduce((n, i) => n + i.price_data.unit_amount * i.quantity, 0), order.totalCents);
      await assert.rejects(pg.query("update gallery_orders set items='[]' where id=$1", [order.id]), /order_snapshot_immutable/);
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_bound', order.totalCents]), /payment_mismatch/);
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id, 'cs_test_bound']);
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_wrong', order.totalCents]), /order_not_found/);
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_bound', 1]), /payment_mismatch/);
      const snapshotLine = cart.items[0];
      cart = await add(db, guest, cart, { ...selection(art, { quantity: 2 }), artworkVersionId: snapshotLine.artworkVersionId });
      cart = await add(db, guest, cart, selection(sibling));
      await pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_bound', order.totalCents]);
      const after = await getCart(db, guest);
      assert.equal(after.items.find(i => i.id === snapshotLine.id).quantity, 2);
      assert.equal(after.items.find(i => i.artworkId === sibling.id).quantity, 1);
      const revision = after.revision;
      await pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_bound', order.totalCents]);
      assert.equal((await getCart(db, guest)).revision, revision);
      await assert.rejects(pg.query("update gallery_orders set status='pending' where id=$1", [order.id]), /order_immutable/);
      await assert.rejects(pg.query('delete from gallery_orders where id=$1', [order.id]), /order_immutable/);
      await assert.rejects(pg.query('delete from gallery_order_versions where order_id=$1', [order.id]), /order_snapshot_immutable/);
      assert.deepEqual((await pg.query('select items from gallery_orders where id=$1', [order.id])).rows[0].items, order.items);
      assert.equal((await pg.query("select count(*)::int n from analytics_events where session_id=$1 and event_name='gallery_revenue'", [guest.id])).rows[0].n, 1);
      assert.equal((await pg.query("select count(*)::int n from analytics_events where session_id=$1 and event_name='purchase'", [guest.id])).rows[0].n, 1);
      cart = after;
      const changedOrder = await snapshotCheckout(db, guest, { revision: cart.revision, mutationId: randomUUID() });
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [changedOrder.id, 'cs_test_changed']);
      const changing = cart.items.find(i => i.artworkId === sibling.id);
      cart = await update(db, guest, cart, changing.id, { frame: 'metal-gold' });
      await pg.query('select record_gallery_payment($1,$2,$3)', [changedOrder.id, 'cs_test_changed', changedOrder.totalCents]);
      cart = await getCart(db, guest);
      assert.equal(cart.items.length, 1);
      assert.equal(cart.items[0].id, changing.id);
      assert.equal(cart.items[0].frame, 'metal-gold');
    });

    await t.test('claim merges atomically, repeated claims and multi-session authentication do not duplicate', async () => {
      const customer = randomUUID();
      await pg.query('insert into auth.users(id) values($1)', [customer]);
      const customerSession = await owner(pg, 'customer-session');
      let customerCart = await claimCart(db, customerSession, customer);
      const customerArt = await artwork(pg, customerSession, 'character-0');
      customerCart = await add(db, customerSession, customerCart, selection(customerArt));
      const sourceCartId = cart.id;
      const merged = await claimCart(db, guest, customer);
      assert.equal(merged.guestSessionId, null);
      assert.equal(merged.customerId, customer);
      assert.equal((await pg.query('select guest_session_id from carts where id=$1', [customerCart.id])).rows[0].guest_session_id, null);
      assert.equal(merged.id, customerCart.id);
      assert.equal(merged.items.length, 2);
      const repeated = await claimCart(db, guest, customer);
      assert.equal(repeated.revision, merged.revision);
      assert.deepEqual(repeated.items.map(i => [i.id, i.quantity]), merged.items.map(i => [i.id, i.quantity]));
      assert.equal((await getCart(db, guest)).id, merged.id);
      assert.equal((await pg.query('select status,merged_into from carts where id=$1', [sourceCartId])).rows[0].status, 'merged');
      const otherCustomer = randomUUID();
      await pg.query('insert into auth.users(id) values($1)', [otherCustomer]);
      await assert.rejects(claimCart(db, guest, otherCustomer), error => error.code === 'already_claimed');
      // Simulate an orphaned legacy guest cart for this same claimed session.
      // Its exact version/configuration is identical to the target.
      const lateCart = (await pg.query('insert into carts(session_id) values($1) returning id', [guest.id])).rows[0];
      const existing = merged.items.find(i => i.artworkId === sibling.id);
      await pg.query(`insert into cart_items(cart_id,artwork_version_id,variant_id,artwork_id,pet_id,photo_id,product_id,pet_name,digital_addon,bundle,quantity)
        select $1,artwork_version_id,variant_id,artwork_id,pet_id,photo_id,product_id,pet_name,digital_addon,bundle,2 from cart_items where id=$2`, [lateCart.id, existing.id]);
      const consolidated = await claimCart(db, guest, customer);
      assert.equal(consolidated.items.find(i => i.id === existing.id).quantity, 3);
      assert.equal((await claimCart(db, guest, customer)).revision, consolidated.revision);

      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from carts'), /permission denied/);
      await assert.rejects(pg.query('select get_cart($1)', [guest.id]), /permission denied/);
      await pg.exec('reset role; set role authenticated');
      await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [customer]);
      assert.ok((await pg.query('select * from carts')).rows.length >= 1);
      assert.equal((await pg.query('select * from cart_items')).rows.length, 2);
      assert.ok((await pg.query('select * from artwork_versions')).rows.length >= 2);
      await assert.rejects(pg.query('select mutate_cart($1,$2)', [guest.id, '{}']), /permission denied/);
      await assert.rejects(pg.query('select cart_render($1)', [merged.id]), /permission denied/);
      await assert.rejects(pg.query('delete from cart_items'), /permission denied/);
      await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [otherCustomer]);
      assert.equal((await pg.query('select * from carts')).rows.length, 0);
      assert.equal((await pg.query('select * from cart_items')).rows.length, 0);
      assert.equal((await pg.query('select * from artwork_versions')).rows.length, 0);
      await pg.exec('reset role');
    });

    await t.test('missing storage and unready designs remain exact and cannot be checked out', async () => {
      const s = await owner(pg, 'missing-storage');
      const missing = await artwork(pg, s);
      await pg.query('delete from storage.objects where name=any($1::text[])', [missing.paths]);
      let c = await add(db, s, await getCart(db, s), selection(missing));
      assert.equal(c.items[0].artworkId, missing.id);
      assert.equal(c.items[0].available, false);
      await assert.rejects(snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() }), error => error.code === 'cart_unavailable');
      await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", missing.paths);
      c = await getCart(db, s);
      assert.equal(c.items[0].available, true);
      await pg.query("update artworks set generation_status='queued' where id=$1", [missing.id]);
      await assert.rejects(add(db, s, c, selection(missing)), error => error.code === 'artwork_unavailable');
      assert.equal((await getCart(db, s)).items[0].artworkId, missing.id);
      const foreign = await getCart(db, stranger);
      await assert.rejects(update(db, stranger, foreign, c.items[0].id, { quantity: 1 }), error => error.code === 'item_not_found');
      await assert.rejects(mutateCart(db, stranger, { type: 'remove', revision: foreign.revision, mutationId: randomUUID(), itemId: c.items[0].id }), error => error.code === 'item_not_found');
      const revision = c.revision;
      await assert.rejects(add(db, s, c, { artworkVersionId: c.items[0].artworkVersionId, size: '12 × 16', frame: 'oak', quantity: 99 }), error => error.statusCode === 400);
      assert.equal((await getCart(db, s)).revision, revision);
    });

    await t.test('paid single-item snapshot includes shipping, converts only an empty cart, and cannot run twice', async () => {
      const s = await owner(pg, 'single-payment');
      const a = await artwork(pg, s);
      const c = await add(db, s, await getCart(db, s), selection(a));
      const order = await snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() });
      assert.equal(order.totalCents, 8900);
      assert.equal(order.shippingCents, 750);
      assert.equal(order.amountCents, 9650);
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id, 'cs_test_single']);
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_single', order.totalCents]), /payment_mismatch/);
      await pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_single', order.amountCents]);
      assert.equal((await pg.query('select status from carts where id=$1', [c.id])).rows[0].status, 'converted');
      const empty = await getCart(db, s);
      assert.notEqual(empty.id, c.id);
      assert.equal(empty.items.length, 0);
      await assert.rejects(snapshotCheckout(db, s, { revision: empty.revision, mutationId: randomUUID() }), error => error.code === 'cart_empty');
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_single', order.amountCents + 1]), /payment_mismatch/);
    });

    await t.test('verified payment enqueues each artwork once and repeat purchases serialize compatible preparation', async () => {
      const s = await owner(pg, 'print-payment');
      const first = await artwork(pg, s);
      const second = await artwork(pg, s, 'oil-1', first.photo);
      let cart = await add(db, s, await getCart(db, s), selection(first));
      cart = await add(db, s, cart, selection(second, { size: '18 × 24' }));
      const buy = async (c, suffix) => {
        const order = await snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() });
        const checkout = 'cs_test_print' + suffix;
        await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id, checkout]);
        const args = [order.id, checkout, order.amountCents, order.totalCents, 'usd',
          JSON.stringify({ name: 'Test Buyer', zipcode: '95113', country: 'US' }), false];
        await assert.rejects(pg.query('select record_print_payment($1,$2,$3,$4,$5,$6,$7)',
          [order.id, checkout, 1, 1, 'usd', args[5], false]), /payment_mismatch/);
        for (let attempt = 0; attempt < 2; attempt++) await pg.query('select record_print_payment($1,$2,$3,$4,$5,$6,$7)', args);
        return order;
      };
      const one = await buy(cart, 'One');
      const again = await add(db, s, await getCart(db, s), selection(first, { frame: 'black' }));
      const two = await buy(again, 'Two');
      const jobs = (await pg.query('select * from print_preparation_jobs where order_id in ($1,$2)', [one.id, two.id])).rows;
      assert.equal(jobs.length, 3);
      assert.equal(new Set(jobs.map(job => job.artwork_version_id)).size, 2);
      assert.equal(new Set(jobs.map(job => job.cache_group)).size, 2);
      assert.equal((await pg.query("select count(*)::int n from print_fulfillment_audit where action='paid_jobs_queued' and order_id=$1", [one.id])).rows[0].n, 1);
      const claims = [];
      for (let attempt = 0; attempt < 3; attempt++) claims.push(...(await pg.query('select * from claim_print_job()')).rows);
      assert.equal(claims.length, 2);
      assert.equal(new Set(claims.map(job => job.cache_group)).size, 2);
      assert.equal((await pg.query("select * from claim_print_fulfillment('test')")).rows.length, 0);
      const claimed = claims[0];
      await pg.query("update print_preparation_jobs set status='held',error_message='artwork_asset_missing' where id=$1", [claimed.id]);
      await pg.query("select print_admin_action($1,$2,'operator','retry','Original storage was restored')", [claimed.order_id, claimed.id]);
      assert.equal((await pg.query('select status from print_preparation_jobs where id=$1', [claimed.id])).rows[0].status, 'queued');
      await pg.exec('set role anon');
      await assert.rejects(pg.query('select * from print_files'), /permission denied/);
      await assert.rejects(pg.query('select * from claim_print_job()'), /permission denied/);
      await pg.exec('reset role');
    });

    await t.test('late payment follows merged and consolidated snapshot line IDs, preserving later additions', async () => {
      const customer = randomUUID();
      await pg.query('insert into auth.users(id) values($1)', [customer]);
      const signedIn = await owner(pg, 'merge-payment-customer');
      let target = await claimCart(db, signedIn, customer);
      const s = await owner(pg, 'merge-payment-guest');
      const a = await artwork(pg, s);
      const source = await add(db, s, await getCart(db, s), selection(a, { quantity: 2 }));
      const order = await snapshotCheckout(db, s, { revision: source.revision, mutationId: randomUUID() });
      await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id, 'cs_test_merge']);
      await pg.query('select attach_guest($1,$2)', [s.id, customer]);
      target = await add(db, signedIn, target, selection(a, { quantity: 3, artworkVersionId: source.items[0].artworkVersionId }));
      const merged = await claimCart(db, s, customer);
      assert.equal(merged.items.length, 1);
      assert.equal(merged.items[0].quantity, 5);
      assert.equal((await pg.query('select count(*)::int n from cart_item_merges where source_item_id=$1', [source.items[0].id])).rows[0].n, 1);
      await pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_merge', order.amountCents]);
      const after = await getCart(db, signedIn);
      assert.equal(after.items[0].quantity, 3);
      assert.equal(after.revision, merged.revision + 1);
      await pg.query('select record_gallery_payment($1,$2,$3)', [order.id, 'cs_test_merge', order.amountCents]);
      assert.equal((await getCart(db, s)).items[0].quantity, 3);

      // Quantity overflow during a merge rolls back customer attachment, items,
      // lineage and revisions together rather than partially merging a bag.
      const overflow = await owner(pg, 'merge-overflow');
      const overflowArt = await artwork(pg, overflow);
      const overflowCart = await add(db, overflow, await getCart(db, overflow), selection(overflowArt, { quantity: 99 }));
      await pg.query('select attach_guest($1,$2)', [overflow.id, customer]);
      let current = await getCart(db, signedIn);
      current = await add(db, signedIn, current, selection(overflowArt, { quantity: 1 }));
      await assert.rejects(claimCart(db, overflow, customer), error => error.statusCode === 400);
      assert.equal((await pg.query('select status from carts where id=$1', [overflowCart.id])).rows[0].status, 'active');
      assert.equal((await getCart(db, signedIn)).revision, current.revision);
      assert.equal((await pg.query('select quantity from cart_items where cart_id=$1', [overflowCart.id])).rows[0].quantity, 99);
      await assert.rejects(pg.query("update cart_mutations set response='{}' where session_id=$1", [s.id]), /immutable/);
    });

    await t.test('verified Stripe totals allow dynamic shipping/tax but require exact merchandise, currency and immutable settlement', async () => {
      for (const extra of [0, 500, 2200]) {
        const s = await owner(pg, `verified-payment-${extra}`);
        const a = await artwork(pg, s);
        const c = await add(db, s, await getCart(db, s), selection(a));
        const order = await snapshotCheckout(db, s, { revision: c.revision, mutationId: randomUUID() });
        const checkoutId = `cs_test_verified_${extra}`;
        const total = order.totalCents + extra; // Below or above baseline shipping, with arbitrary verified tax.
        await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)',
          [order.id,checkoutId,total,order.totalCents,'usd']), /payment_mismatch/);
        await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [order.id,checkoutId]);
        for (const args of [
          [total,order.totalCents-1,'usd'], [total,order.totalCents,'eur'], [order.totalCents-1,order.totalCents,'usd'],
          [total,null,'usd'], [total,order.totalCents,null], [null,order.totalCents,'usd'],
        ]) await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [order.id,checkoutId,...args]), /payment_mismatch/);
        await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)',
          [order.id,'cs_wrong',total,order.totalCents,'usd']), /order_not_found/);
        await assert.rejects(pg.query('update gallery_orders set settled_amount_cents=$2 where id=$1', [order.id,total]), /order_snapshot_immutable/);
        await pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [order.id,checkoutId,total,order.totalCents,'usd']);
        const settled = (await pg.query('select * from gallery_orders where id=$1', [order.id])).rows[0];
        assert.equal(settled.status, 'paid');
        assert.equal(settled.settled_amount_cents, total);
        assert.equal(settled.amount_cents, order.amountCents); // Expected snapshot baseline is retained.
        assert.equal(settled.shipping_cents, 750); // Estimate is not relabeled as actual paid shipping.
        assert.deepEqual(settled.items, order.items);
        await pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [order.id,checkoutId,total,order.totalCents,'usd']);
        await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)',
          [order.id,checkoutId,total+1,order.totalCents,'usd']), /payment_mismatch/);
        await assert.rejects(pg.query('update gallery_orders set settled_amount_cents=$2 where id=$1', [order.id,total+1]), /order_immutable/);
        assert.equal((await pg.query("select count(*)::int n from analytics_events where session_id=$1 and event_name='gallery_revenue' and amount_cents=$2", [s.id,total])).rows[0].n, 1);
      }
      await pg.exec('set role authenticated');
      await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [randomUUID(),'cs_untrusted',100,100,'usd']), /permission denied/);
      await pg.exec('reset role');
    });

    await t.test('legacy five-argument verified USD payments keep JSON clearing semantics and retry once', async () => {
      for (const preserveNewItems of [false, true]) {
        const s = await owner(pg, `legacy-five-${preserveNewItems}`);
        const checkoutId = `cs_test_legacy_${preserveNewItems}`;
        const items = [{ product: 'original-legacy-selection' }];
        const o = (await pg.query('insert into gallery_orders(session_id,items,amount_cents) values($1,$2,1) returning *', [s.id,JSON.stringify(items)])).rows[0];
        const current = preserveNewItems ? [...items, { product: 'later-selection' }] : items;
        await pg.query('update guest_sessions set cart=$2 where id=$1', [s.id,JSON.stringify(current)]);
        for (const args of [[9650,8900,'eur'],[9650,null,'usd'],[9650,8900,null],[null,8900,'usd'],[8899,8900,'usd'],[9650,-1,'usd']]) {
          await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [o.id,checkoutId,...args]), /payment_mismatch/);
        }
        await pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [o.id,checkoutId,9650,8900,'usd']);
        const paid = (await pg.query('select * from gallery_orders where id=$1', [o.id])).rows[0];
        assert.equal(paid.cart_id, null);
        assert.equal(paid.status, 'paid');
        assert.equal(paid.amount_cents, 9650);
        assert.equal(paid.settled_amount_cents, 9650);
        assert.equal(paid.stripe_session_id, checkoutId);
        assert.deepEqual((await pg.query('select cart from guest_sessions where id=$1', [s.id])).rows[0].cart, preserveNewItems ? current : []);
        await pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [o.id,checkoutId,9650,8900,'usd']);
        await pg.query('select record_gallery_payment($1,$2,$3)', [o.id,checkoutId,9650]);
        await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [o.id,checkoutId,9651,8900,'usd']), /payment_mismatch/);
        await assert.rejects(pg.query('select record_gallery_payment($1,$2,$3,$4,$5)', [o.id,'cs_test_wrong',9650,8900,'usd']), /order_not_found/);
        for (const event of ['purchase','gallery_revenue']) assert.equal((await pg.query('select count(*)::int n from analytics_events where session_id=$1 and event_name=$2 and amount_cents=9650', [s.id,event])).rows[0].n, 1);
      }
    });

    await t.test('storage retention is bounded for unpaid attempts, indefinite for paid and live carts', async () => {
      for (const mode of ['pending','deadline','expired','paid','active']) {
        const s = await owner(pg, `retention-${mode}`);
        const a = await artwork(pg, s);
        const c = await add(db, s, await getCart(db, s), selection(a));
        // Simulate passage of 180 days without weakening immutable order guards.
        if (['deadline','paid'].includes(mode)) await pg.exec("alter table gallery_orders alter column retention_required_until set default (now()-interval '1 second')");
        const body = { revision: c.revision, mutationId: randomUUID() };
        const o = await snapshotCheckout(db, s, body);
        await pg.exec("alter table gallery_orders alter column retention_required_until set default (now()+interval '180 days')");
        await pg.query('update gallery_orders set stripe_session_id=$2 where id=$1', [o.id,`cs_test_${mode}`]);
        if (mode === 'expired') await expireCartCheckout(db, s, o.id, `cs_test_${mode}`);
        if (mode === 'paid') await pg.query('select record_gallery_payment($1,$2,$3)', [o.id,`cs_test_${mode}`,o.amountCents]);
        if (mode !== 'active') await pg.query("update carts set expires_at=now()-interval '1 second' where id=$1", [c.id]);
        await assert.rejects(pg.query("update gallery_orders set retention_required_until=now() where id=$1", [o.id]), /order_(snapshot_)?immutable/);
        await pg.exec('set role service_role');
        if (['pending','paid','active'].includes(mode)) {
          for (const path of a.paths) await assert.rejects(pg.query('delete from storage.objects where name=$1', [path]), /artwork_storage_retained/);
        } else {
          for (const path of a.paths) await pg.query('delete from storage.objects where name=$1', [path]);
          assert.equal((await pg.query('select count(*)::int n from storage.objects where name=any($1::text[])', [a.paths])).rows[0].n, 0);
          const replay = await snapshotCheckout(db, s, body);
          assert.equal(replay.id, o.id);
          assert.equal(replay.checkoutExpired, mode === 'expired');
          assert.equal((await pg.query('select count(*)::int n from gallery_order_versions where order_id=$1', [o.id])).rows[0].n, 1);
          await assert.rejects(pg.query('delete from gallery_orders where id=$1', [o.id]), /order_immutable/);
        }
        await pg.exec('reset role');
      }
    });

    await t.test('expired carts retain selections but resolve to a new 180-day active cart', async () => {
      const s = await owner(pg, 'expired-cart');
      const a = await artwork(pg, s);
      const c = await add(db, s, await getCart(db, s), selection(a));
      await pg.query("update carts set expires_at=now()-interval '1 second' where id=$1", [c.id]);
      const replacement = await getCart(db, s);
      assert.notEqual(replacement.id, c.id);
      assert.equal(replacement.status, 'active');
      assert.equal(replacement.guestSessionId, s.id);
      assert.deepEqual(replacement.items, []);
      const expired = (await pg.query('select status,revision from carts where id=$1', [c.id])).rows[0];
      assert.equal(expired.status, 'expired');
      assert.equal(expired.revision, c.revision+1);
      assert.equal((await pg.query('select count(*)::int n from cart_items where cart_id=$1', [c.id])).rows[0].n, 1);
    });

    await t.test('service-role FK/triggers retain active and ordered master/preview; safe analytics whitelist', async () => {
      await pg.exec('set role service_role');
      for (const path of art.paths) await assert.rejects(pg.query('delete from storage.objects where name=$1', [path]), /artwork_storage_retained/);
      await assert.rejects(pg.query("update storage.objects set name='moved' where name=$1", [art.paths[0]]), /artwork_storage_retained/);
      await assert.rejects(pg.query("update storage.objects set metadata='{\"eTag\":\"replaced\"}' where name=$1", [art.paths[0]]), /artwork_storage_retained/);
      await pg.query('update storage.objects set updated_at=now() where name=$1', [art.paths[0]]);
      await assert.rejects(pg.query('delete from artwork_versions where id=$1', [paidOrder.items[0].artworkVersionId]), /foreign key/);
      await assert.rejects(pg.query('select cart_analytics($1,$2)', [guest.id, 'gallery_revenue']), /invalid_event/);
      await pg.query('select cart_analytics($1,$2)', [guest.id, 'cart_viewed']);
      const active = (await getCart(db, guest)).items.find(i => i.artworkId === sibling.id);
      const path = (await pg.query('select preview_storage_path from artwork_versions where id=$1', [active.artworkVersionId])).rows[0].preview_storage_path;
      await assert.rejects(pg.query('delete from storage.objects where name=$1', [path]), /artwork_storage_retained/);
      await pg.exec('reset role');
    });
  } finally { await pg.close(); }
});