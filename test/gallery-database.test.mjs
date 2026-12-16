import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

test('real Postgres enforces private galleries, deduplication, quotas and payment immutability', async () => {
  const postgres = new PGlite();
  try {
    await postgres.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    for (const name of (await readdir(new URL('../supabase/migrations/', import.meta.url))).sort()) {
      const sql = await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
      await postgres.exec(sql.replace('create extension if not exists pgcrypto;', ''));
    }
    const owner = (await postgres.query("insert into guest_sessions(token_hash) values('owner') returning id")).rows[0].id;
    const stranger = (await postgres.query("insert into guest_sessions(token_hash) values('stranger') returning id")).rows[0].id;
    const info = JSON.stringify({ width: 1200, height: 800, processedWidth: 1200, processedHeight: 800, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] });
    const reserve = () => postgres.query('select (reserve_photo($1,$2,$3,$4,0.02,10)).*', [owner, 'same-bytes', 'Miso', info]);
    const first = (await reserve()).rows[0];
    const duplicate = (await reserve()).rows[0];
    assert.equal(first.id, duplicate.id);
    assert.equal((await postgres.query('select count(*)::int as count from pets')).rows[0].count, 1);
    await postgres.query("update pet_photos set validation_status='valid' where id=$1", [first.id]);
    const queue = design => postgres.query('select (queue_artwork($1,$2,$3,$4,$5,1,10,3,3)).*', [owner, first.id, design, 'v1', 'gpt-image-1']);
    const concurrent = await Promise.all([queue('oil-0'), queue('oil-0')]);
    assert.equal(concurrent[0].rows[0].id, concurrent[1].rows[0].id);
    assert.equal((await postgres.query('select count(*)::int as count from cost_reservations')).rows[0].count, 2);
    await assert.rejects(postgres.query('select queue_artwork($1,$2,$3,$4,$5,1,10,3,3)', [stranger, first.id, 'oil-1', 'v1', 'gpt-image-1']), /photo_unavailable/);
    await queue('character-0'); await queue('sketchbook-0');
    await assert.rejects(queue('oil-1'), /generation_limit/);
    await postgres.exec("update cost_reservations set created_at=now()-interval '2 days' where actual_cost is null");
    await assert.rejects(postgres.query('select queue_artwork($1,$2,$3,$4,$5,1,1,20,20)', [owner, first.id, 'oil-2', 'v2', 'gpt-image-1']), /generation_limit/);
    const claims = await Promise.all([postgres.query('select * from claim_artwork()'), postgres.query('select * from claim_artwork()')]);
    assert.notEqual(claims[0].rows[0].id, claims[1].rows[0].id);
    const limit = () => postgres.query("select gallery_rate_limit('key',2,3600) as allowed");
    assert.equal((await limit()).rows[0].allowed, true);
    assert.equal((await limit()).rows[0].allowed, true);
    assert.equal((await limit()).rows[0].allowed, false);
    const customer = (await postgres.query('insert into auth.users(id) values(gen_random_uuid()) returning id')).rows[0].id;
    await postgres.query('select attach_guest($1,$2)', [owner, customer]);
    await postgres.exec('set role anon');
    await assert.rejects(postgres.query('select * from pet_photos'), /permission denied/);
    await assert.rejects(postgres.query('select * from claim_artwork()'), /permission denied/);
    await postgres.exec('reset role; set role authenticated');
    await postgres.query("select set_config('request.jwt.claim.sub',$1,false)", [customer]);
    assert.equal((await postgres.query('select * from pet_photos')).rows.length, 1);
    await postgres.query("select set_config('request.jwt.claim.sub',$1,false)", [stranger]);
    assert.equal((await postgres.query('select * from pet_photos')).rows.length, 0);
    assert.equal((await postgres.query('select id,pet_id,design_id,generation_status from artworks')).rows.length, 0);
    await assert.rejects(postgres.query('select generation_parameters from artworks'), /permission denied/);
    await assert.rejects(postgres.query("update pets set name='changed'"), /permission denied/);
    await postgres.exec('reset role');
    const artworkId = concurrent[0].rows[0].id;
    const items = JSON.stringify([{ artworkId, size: '12 × 16', frame: 'oak', quantity: 1 }]);
    await postgres.query('update guest_sessions set cart=$1 where id=$2', [items, owner]);
    const order = (await postgres.query('insert into gallery_orders(session_id,items) values($1,$2) returning id', [owner, items])).rows[0].id;
    await postgres.query("select record_gallery_payment($1,'cs_test_example',9650)", [order]);
    await postgres.query("select record_gallery_payment($1,'cs_test_example',9650)", [order]);
    assert.equal((await postgres.query('select cart from guest_sessions where id=$1', [owner])).rows[0].cart.length, 0);
    assert.deepEqual((await postgres.query('select items from gallery_orders where id=$1', [order])).rows[0].items, JSON.parse(items));
    assert.equal((await postgres.query("select count(*)::int as count from analytics_events where event_name='gallery_revenue'")).rows[0].count, 1);
    assert.equal((await postgres.query('select public from storage.buckets')).rows.every(row => !row.public), true);
  } finally { await postgres.close(); }
});