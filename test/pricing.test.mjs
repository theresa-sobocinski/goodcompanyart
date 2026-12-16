import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { getCart, mutateCart, snapshotCheckout, stripeLineItems } from '../cart.mjs';

const migrationDirectory = new URL('../supabase/migrations/', import.meta.url);
const prices = { '9 × 12': 6900, '12 × 16': 8900, '18 × 24': 13900 };
const frames = ['oak', 'black', 'white', 'dark', 'metal-white', 'metal-black', 'metal-silver', 'metal-gold'];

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
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://private.example/offline-preview' }, error: null }) }) },
  };
}

// Replicate the cart database fixture: no generation, storage, Supabase or Stripe calls.
async function readyArtwork(pg, session) {
  const info = JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
    mimeType: 'image/jpeg', fileSize: 1000, warnings: [] });
  const photo = (await pg.query('select (reserve_photo($1,$2,$3,$4,0.02,1000)).*',
    [session.id, randomUUID(), 'Miso', info])).rows[0];
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const art = (await pg.query('select (queue_artwork($1,$2,$3,$4,$5,1,1000,1000,1000)).*',
    [session.id, photo.id, 'oil-0', 'v1', 'test-model'])).rows[0];
  const paths = [`${session.id}/${art.id}/master.png`, `${session.id}/${art.id}/preview.webp`];
  await pg.query("update artworks set generation_status='ready',master_storage_path=$2,preview_storage_path=$3,width_px=3000,height_px=4000 where id=$1",
    [art.id, ...paths]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", paths);
  return art;
}

async function addLarge(db, session, cart, art) {
  return mutateCart(db, session, { type: 'add', revision: cart.revision, mutationId: randomUUID(),
    item: { artworkId: art.id, size: '18 × 24', frame: 'oak', quantity: 1, unitPriceCents: 1 } });
}

// Compare every public table, including settings, bundle tables (when present),
// order snapshots, receipts and metadata. Only variant price_cents may differ.
async function preservedState(pg) {
  const columns = (await pg.query(`select * from information_schema.columns
    where table_schema='public' order by table_name,ordinal_position`)).rows;
  const tables = (await pg.query(`select tablename from pg_tables where schemaname='public' order by tablename`)).rows;
  const data = {};
  for (const { tablename } of tables) {
    const table = `"${tablename.replaceAll('"', '""')}"`;
    const row = tablename === 'product_variants' ? "to_jsonb(t)-'price_cents'" : 'to_jsonb(t)';
    data[tablename] = (await pg.query(`select ${row} as row from public.${table} t order by (${row})::text`)).rows;
  }
  return { columns, data };
}

test('031 pricing migration preserves existing data and snapshots while carts and Stripe use current USD prices', async t => {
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
    // Deliberately keep historical 005 prices intact and apply 031 additively.
    for (const name of (await readdir(migrationDirectory)).sort().filter(name => name < '202612060007')) {
      await pg.exec((await readFile(new URL(name, migrationDirectory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    }
    const db = adapter(pg);
    const session = (await pg.query('insert into guest_sessions(token_hash) values($1) returning *', [randomUUID()])).rows[0];
    const art = await readyArtwork(pg, session);
    // Non-default prices on all three sizes catch migrations that update only
    // large prints. Non-default config makes accidental resets observable.
    await pg.exec(`update product_variants set price_cents=case size when '9 × 12' then 7100 when '12 × 16' then 9100 else 14900 end,
      supplier_product_id='preserve-' || frame, available=not(size='9 × 12' and frame='white');
      update cart_settings set digital_addon_price_cents=2700,duo_two_price_cents=16000,
        gallery_three_price_cents=23900,standard_shipping_cents=825,free_shipping_threshold_cents=10000;`);
    const oldCart = await addLarge(db, session, await getCart(db, session), art);
    assert.equal(oldCart.status, 'active');
    assert.equal(oldCart.items[0].unitPriceCents, 14900);
    assert.equal(oldCart.totalCents, 14900);
    const oldBody = { revision: oldCart.revision, mutationId: randomUUID() };
    const oldOrder = await snapshotCheckout(db, session, oldBody);
    const oldStripe = stripeLineItems(oldOrder);
    assert.equal(oldOrder.items[0].unitPriceCents, 14900);
    assert.equal(oldOrder.items[0].linePayableCents, 14900);
    assert.equal(oldOrder.totalCents, 14900);
    assert.equal(oldStripe[0].price_data.unit_amount, 14900);
    const storedOrder = (await pg.query('select * from gallery_orders where id=$1', [oldOrder.id])).rows[0];
    const before = await preservedState(pg);
    assert.equal(before.data.cart_settings.length, 1);
    const migration = await readFile(new URL('202612090031_framed_artwork_pricing.sql', migrationDirectory), 'utf8');

    await t.test('additive migration changes only the price column for all 24 size/frame combinations', async () => {
      await pg.exec(migration);
      assert.deepEqual(await preservedState(pg), before);
      const variants = (await pg.query('select * from product_variants order by size,frame')).rows;
      assert.equal(variants.length, 24);
      for (const [size, price] of Object.entries(prices)) {
        const matches = variants.filter(variant => variant.size === size);
        assert.deepEqual(matches.map(variant => variant.frame).sort(), [...frames].sort());
        for (const variant of matches) {
          assert.equal(variant.currency, 'usd');
          assert.equal(variant.price_cents, price, `${size}, ${variant.frame}`);
        }
      }
    });

    await t.test('applying 031 twice is idempotent and preserves every other column/table', async () => {
      const firstVariants = (await pg.query('select * from product_variants order by id')).rows;
      await pg.exec(migration);
      assert.deepEqual((await pg.query('select * from product_variants order by id')).rows, firstVariants);
      assert.deepEqual(await preservedState(pg), before);
    });

    await t.test('active cart reprices to 13900 with a revision notice; stale checkout is rejected', async () => {
      const cart = await getCart(db, session);
      assert.equal(cart.status, 'active');
      assert.equal(cart.id, oldCart.id);
      assert.equal(cart.items[0].id, oldCart.items[0].id);
      assert.equal(cart.items[0].artworkVersionId, oldCart.items[0].artworkVersionId);
      assert.equal(cart.items[0].unitPriceCents, 13900);
      assert.equal(cart.subtotalCents, 13900);
      assert.equal(cart.totalCents, 13900);
      assert.equal(cart.revision, oldCart.revision + 1);
      assert.deepEqual(cart.notices, [{ code: 'price_changed', itemId: cart.items[0].id,
        previousUnitPriceCents: 14900, unitPriceCents: 13900 }]);
      assert.equal((await pg.query('select unit_price_cents from cart_items where id=$1', [cart.items[0].id])).rows[0].unit_price_cents, 13900);
      const restored = await getCart(db, session);
      assert.equal(restored.revision, cart.revision);
      assert.deepEqual(restored.notices, []);
      await assert.rejects(snapshotCheckout(db, session, { revision: oldCart.revision, mutationId: randomUUID() }),
        error => error.code === 'revision_conflict');
      const order = await snapshotCheckout(db, session, { revision: cart.revision, mutationId: randomUUID() });
      assert.notEqual(order.id, oldOrder.id);
      assert.equal(order.items[0].unitPriceCents, 13900);
      assert.equal(order.items[0].linePayableCents, 13900);
      assert.equal(order.totalCents, 13900);
      assert.equal(order.amountCents, 13900);
      const lines = stripeLineItems(order);
      assert.equal(lines.length, 1);
      assert.equal(lines[0].quantity, 1);
      assert.equal(lines[0].price_data.currency, 'usd');
      assert.equal(lines[0].price_data.unit_amount, 13900);
    });

    await t.test('new active cart uses database price, ignoring a client-supplied price', async () => {
      const freshSession = (await pg.query('insert into guest_sessions(token_hash) values($1) returning *', [randomUUID()])).rows[0];
      const freshArt = await readyArtwork(pg, freshSession);
      const cart = await addLarge(db, freshSession, await getCart(db, freshSession), freshArt);
      assert.equal(cart.status, 'active');
      assert.equal(cart.items[0].unitPriceCents, 13900);
      assert.equal(cart.totalCents, 13900);
      const order = await snapshotCheckout(db, freshSession, { revision: cart.revision, mutationId: randomUUID() });
      assert.equal(order.totalCents, 13900);
      assert.equal(stripeLineItems(order)[0].price_data.unit_amount, 13900);
    });

    await t.test('old snapshot, receipt replay and Stripe parameters remain exactly 14900 after repricing', async () => {
      assert.deepEqual((await pg.query('select * from gallery_orders where id=$1', [oldOrder.id])).rows[0], storedOrder);
      const replay = await snapshotCheckout(db, session, oldBody);
      assert.deepEqual(replay, oldOrder);
      assert.deepEqual(stripeLineItems(replay), oldStripe);
      assert.equal(replay.amountCents, 14900);
      assert.equal(replay.items[0].unitPriceCents, 14900);
    });
  } finally { await pg.close(); }
});