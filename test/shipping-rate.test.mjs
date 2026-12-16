import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('shipping rate migration changes only the standard rate and default, preserving threshold and checkout snapshots', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`create schema if not exists public;
      create table public.cart_settings(id boolean primary key default true,
        standard_shipping_cents integer not null default 750,
        free_shipping_threshold_cents integer not null default 9900,
        gallery_three_price_cents integer default 21900);
      insert into public.cart_settings default values;
      create table public.checkout_sessions(snapshot jsonb);
      insert into public.checkout_sessions values(' {"shippingCents":750,"totalCents":9650}');`);
    const before = (await pg.query('select * from public.checkout_sessions')).rows;
    const migration = await readFile(new URL('../supabase/migrations/202612120003_standard_shipping_rate.sql', import.meta.url), 'utf8');
    await pg.exec(migration); await pg.exec(migration);
    assert.deepEqual((await pg.query('select * from public.cart_settings')).rows, [{
      id: true, standard_shipping_cents: 695, free_shipping_threshold_cents: 9900, gallery_three_price_cents: 21900,
    }]);
    assert.deepEqual((await pg.query('select * from public.checkout_sessions')).rows, before);
    await pg.exec('delete from public.cart_settings; insert into public.cart_settings default values;');
    assert.equal((await pg.query('select standard_shipping_cents from public.cart_settings')).rows[0].standard_shipping_cents, 695);
  } finally { await pg.close(); }
});