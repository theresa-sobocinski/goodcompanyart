import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { handleOperationsAdmin } from '../operations-admin.mjs';

const directory = new URL('../supabase/migrations/', import.meta.url);
const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
async function boot() {
  const pg = new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= '202612060018_operations_order_search.sql').sort();
    assert.ok(names.includes('202612060017_operations_alerts.sql'));
    for (const name of names) await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
    return pg;
  } catch (error) { await pg.close(); throw error; }
}
const search = async (pg, args = {}) => {
  const values = { live: false, ...args };
  const keys = Object.keys(values);
  // Identifiers here are fixed fixture keys, not customer input.
  return (await one(pg, `select operations_search_orders(${keys.map((k, i) => `${k}=>$${i + 1}`).join(',')}) data`, Object.values(values))).data;
};
async function paid(pg, session, items, live = false, time = '2026-12-05T12:00:00Z') {
  const order = (await one(pg, `insert into gallery_orders(session_id,items,status,subtotal_cents,total_cents)
    values($1,$2,'paid',10000,10000) returning id`, [session, JSON.stringify(items)])).id;
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents,created_at)
    values($1,$2,'goodcompany',$3,'usd',12000,10000,1000,1000,$4)`, [order, `pi_${order}`, live, time]);
  return order;
}
function httpClient(pg, actor, { role = 'reader', user = actor, fail = false } = {}) {
  const calls = [];
  return { calls, auth: { getUser: async () => ({ data: { user: { id: user } } }) },
    from(table) {
      const q = { select() { return q; }, eq() { return q; }, order() { return q; }, limit() { return q; },
        maybeSingle: async () => ({ data: { role } }),
        then(resolve, reject) { return Promise.resolve({ data: [] }).then(resolve, reject); } };
      calls.push({ table }); return q;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      if (fail) return { error: { message: 'PRIVATE_CUSTOMER_PROVIDER_PAYLOAD' } };
      try { return { data: await search(pg, args) }; } catch (error) { return { error }; }
    } };
}

test('secure order search: full migration chain, actual identities, filters, direct finance, pagination and HTTP authorization', async t => {
  const pg = await boot();
  try {
    const session = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
    const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Miso',
      JSON.stringify({ width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] })]);
    const artwork = (await one(pg, `insert into artworks(pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model)
      values($1,$2,$3,'oil-0','fixture','fixture') returning id`, [photo.pet_id, photo.id, session])).id;
    await pg.query(`insert into cost_reservations(id,kind,reserved_cost,actual_cost,spent_cost) values($1,'generation',1,0.12,0.25)`, [artwork]);
    await pg.query("insert into operations_ai_scope values($1,false,'Audited fixture provenance')", [artwork]);
    const line = { artworkId: artwork, designId: 'oil-0', petName: 'Miso', quantity: 2, size: '12 × 16', bundle: 'duo', previewStoragePath: 'PRIVATE_RAW_PATH' };
    const order = await paid(pg, session, [line, { ...line, quantity: 1 }, { designId: 'sketchbook-0', petName: 'Luna', quantity: 1, size: '9 × 12', bundle: 'none' }]);
    const production = await paid(pg, session, [line], true);
    await pg.query("insert into order_email_outbox(order_id,kind,recipient) values($1,'confirmation','alice%_@example.test')", [order]);
    await pg.query(`insert into print_fulfillments(order_id,livemode,shipping_address,supplier_order_id,status)
      values($1,false,'{"name":"Alice Example","street1":"PRIVATE_STREET"}','supplier-fixture','submitted')`, [order]);
    for (const [key, category, cents, live, id] of [
      ['production', 'supplier_production', 2000, false, order], ['stripe', 'stripe_fee', 300, false, order],
      ['ads', 'advertising', 500, false, order], ['global', 'storage', 99999, false, null],
      ['wrong-mode', 'supplier_shipping', 88888, true, order], ['live', 'supplier_production', 77777, true, production],
    ]) await pg.query(`insert into operations_cost_ledger(cost_key,order_id,category,amount_cents,currency,livemode,basis,occurred_at,evidence)
      values($1,$2,$3,$4,'usd',$5,'estimate','2026-12-05','{}')`, [key, id, category, cents, live]);

    await t.test('search each supported identity, literal substrings, no wildcard or SQL injection', async () => {
      for (const needle of [order, order.slice(0, 8), 'ALICE%_', 'alice example', 'mIsO', `pi_${order}`, 'SUPPLIER-FIXTURE']) {
        const result = await search(pg, { search_text: needle });
        assert.equal(result.count, 1, needle); assert.equal(result.list[0].order_id, order);
      }
      assert.equal((await search(pg, { search_text: "' OR true --" })).count, 0);
      assert.equal((await search(pg, { live: true, search_text: 'alice' })).count, 0);
      assert.equal((await search(pg, { search_text: production })).count, 0);
      assert.doesNotMatch(JSON.stringify(await search(pg)), /PRIVATE_RAW_PATH|PRIVATE_STREET|shipping_address|storage_path|previewStoragePath/);
    });
    await t.test('same-item style/size/bundle filters, payment/fulfillment, half-open dates and missing legacy units', async () => {
      const filters = { style_filter: 'oil', size_filter: '12x16', bundle_filter: 'duo', payment_filter: 'paid', fulfillment_filter: 'submitted' };
      assert.equal((await search(pg, filters)).count, 1);
      for (const bad of [{ style_filter: 'unknown' }, { size_filter: '9x12' }, { bundle_filter: 'gallery3' }, { payment_filter: 'refunded' }, { fulfillment_filter: 'held' }]) {
        assert.equal((await search(pg, { ...filters, ...bad })).count, 0);
      }
      assert.equal((await search(pg, { start_at: '2026-12-05T12:00:00Z', end_at: '2026-12-05T12:00:01Z' })).count, 1);
      assert.equal((await search(pg, { end_at: '2026-12-05T12:00:00Z' })).count, 0);
      const legacy = await paid(pg, session, { legacy: 'not-an-array' }, false, '2026-12-04');
      assert.equal((await search(pg, { search_text: legacy })).list[0].printCount, null);
      assert.equal((await search(pg, { search_text: legacy, style_filter: 'oil' })).count, 0);
    });
    await t.test('order-direct ledger only, explicit provisional profit, AI identity dedup and retry spend', async () => {
      const row = (await search(pg, { search_text: order })).list[0];
      assert.equal(row.customerEmail, 'alice%_@example.test'); assert.equal(row.name, 'Alice Example');
      assert.equal(row.printCount, 4); assert.equal(row.totalCents, 12000);
      assert.equal(row.netRevenueCents, 11000); assert.equal(row.directCostCents, 2300);
      assert.equal(row.contributionCents, 8700); assert.equal(row.profitCents, 8200);
      assert.equal(row.directGenerationCostCents, 25); assert.equal(row.missingAiCostItems, 1);
      assert.equal(row.profitIsComplete, false); assert.equal(row.aiCostIsComplete, false);
      assert.match(row.profitBasis, /no_ai_allocation/);
      // Wrong-mode or unknown provenance is missing, never guessed from buyer.
      await pg.query('delete from operations_ai_scope where reservation_id=$1', [artwork]);
      const unknown = (await search(pg, { search_text: order })).list[0];
      assert.equal(unknown.directGenerationCostCents, null); assert.equal(unknown.missingAiCostItems, 2);
      assert.equal(unknown.profitCents, 8200);
      await pg.query("insert into operations_ai_scope values($1,true,'Opposite-mode fixture')", [artwork]);
      assert.equal((await search(pg, { search_text: order })).list[0].directGenerationCostCents, null);
    });
    await t.test('101-row lookahead, stable tie-breaker, bounded list count and nonoverlapping pages', async () => {
      await pg.query(`with orders as (insert into gallery_orders(session_id,items)
        select $1,'[{"quantity":1}]'::jsonb from generate_series(1,104) returning id)
        insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents,created_at)
        select id,'pi_'||id,'goodcompany',false,'usd',100,100,0,0,'2026-12-03' from orders`, [session]);
      const a = await search(pg), b = await search(pg, { page_offset: 100 });
      assert.equal(a.list.length, 100); assert.equal(a.count, 100); assert.equal(a.hasMore, true);
      assert.equal(b.count, 6); assert.equal(b.hasMore, false);
      assert.equal(new Set([...a.list, ...b.list].map(x => x.order_id)).size, 106);
      assert.deepEqual(a, await search(pg));
      assert.equal((await search(pg, { page_offset: 100000 })).count, 0);
      for (const args of [{ live: null }, { page_offset: -1 }, { page_offset: 100001 }, { page_offset: null },
        { search_text: 'x'.repeat(201) }, { start_at: 'infinity' }, { start_at: '2026-12-06', end_at: '2026-12-05' }]) {
        await assert.rejects(search(pg, args), /operations_search_invalid/);
      }
    });
    await t.test('purchased version identity overrides stale design JSON; foreign owners and malformed versions cannot bind AI', async () => {
      await pg.query('delete from operations_ai_scope where reservation_id=$1', [artwork]);
      await pg.query("insert into operations_ai_scope values($1,false,'Audited owner-bound fixture')", [artwork]);
      await pg.query("update artworks set generation_status='ready',master_storage_path='fixture/PRIVATE_MASTER',preview_storage_path='fixture/PRIVATE_PREVIEW' where id=$1", [artwork]);
      const version = (await one(pg, `insert into artwork_versions(artwork_id,session_id,pet_id,photo_id,product_id,master_storage_path,preview_storage_path,prompt_version)
        values($1,$2,$3,$4,'oil-0','fixture/PRIVATE_MASTER','fixture/PRIVATE_PREVIEW','fixture') returning id`, [artwork, session, photo.pet_id, photo.id])).id;
      const purchased = { artworkVersionId: version, designId: 'sketchbook-0', quantity: 1, size: '12 × 16', bundle: 'duo' };
      const versionOrder = await paid(pg, session, [purchased, { ...purchased, quantity: 3 }]);
      const found = await search(pg, { search_text: versionOrder, style_filter: 'oil' });
      assert.equal(found.count, 1); assert.equal(found.list[0].directGenerationCostCents, 25);
      assert.equal(found.list[0].missingAiCostItems, 0);
      assert.equal((await search(pg, { search_text: versionOrder, style_filter: 'sketchbook' })).count, 0);
      assert.doesNotMatch(JSON.stringify(found), /PRIVATE_MASTER|PRIVATE_PREVIEW/);
      const foreignSession = (await one(pg, 'insert into guest_sessions(token_hash) values($1) returning id', [randomUUID()])).id;
      const foreignOrder = await paid(pg, foreignSession, [purchased]);
      // A reservation UUID equal to the order UUID is not generation identity.
      await pg.query("insert into cost_reservations(id,kind,reserved_cost,actual_cost) values($1,'generation',9,9)", [foreignOrder]);
      await pg.query("insert into operations_ai_scope values($1,false,'Fixture not a purchased artwork')", [foreignOrder]);
      assert.equal((await search(pg, { search_text: foreignOrder })).list[0].directGenerationCostCents, null);
      const malformed = await paid(pg, session, [{ ...line, artworkVersionId: 'not-a-uuid' }]);
      assert.equal((await search(pg, { search_text: malformed })).list[0].directGenerationCostCents, null);
    });
    await t.test('anon/authenticated cannot search/read finance or other owners PII; service role succeeds', async () => {
      for (const role of ['anon', 'authenticated']) {
        await pg.exec(`set role ${role}`);
        try {
          await assert.rejects(search(pg), /permission denied/);
          for (const table of ['operations_order_finance', 'operations_cost_ledger', 'order_email_outbox']) {
            await assert.rejects(pg.exec(`select * from ${table}`), /permission denied/);
          }
          // Existing authenticated customers retain owned fulfillment access;
          // the new RPC must not broaden that policy or expose other owners.
          if (role === 'authenticated') assert.equal((await pg.query('select * from print_fulfillments')).rows.length, 0);
          else await assert.rejects(pg.exec('select * from print_fulfillments'), /permission denied/);
        } finally { await pg.exec('reset role'); }
      }
      const rls = (await pg.query("select relname,relrowsecurity from pg_class where relname in ('operations_cost_ledger','order_email_outbox','print_fulfillments')")).rows;
      assert.equal(rls.length, 3); assert.ok(rls.every(x => x.relrowsecurity));
      await pg.exec('set role service_role');
      try { assert.equal((await search(pg, { live: true })).list[0].order_id, production); }
      finally { await pg.exec('reset role'); }
    });
    await t.test('HTTP chain: verified admin/role/rate limit, env cannot be overridden, validation, legacy compatibility and sanitized errors', async () => {
      const actor = randomUUID();
      const env = { APP_ENV: 'test', OPERATIONS_ADMIN_USER_IDS: actor };
      const request = { method: 'GET', headers: { authorization: 'Bearer fixture.token' } };
      const headers = {}; const response = { setHeader: (k, v) => { headers[k] = v; } };
      let output, limits = 0;
      const invoke = (path, options = {}, environment = env, limiter = async () => { limits++; }) => {
        const client = httpClient(pg, actor, options);
        return { client, run: () => handleOperationsAdmin(request, response, new URL('https://fixture.test/api/admin/operations' + path),
          { client, env: environment, limit: limiter, sendJson: (_r, code, value) => { assert.equal(code, 200); output = value; } }) };
      };
      const a = invoke('/orders/search?q=alice&payment=paid&style=oil&size=12x16&bundle=duo&start=2026-12-05&end=2026-12-05&livemode=true');
      assert.equal(await a.run(), true); assert.equal(output.list[0].order_id, order);
      assert.equal(a.client.calls.at(-1).args.live, false); assert.equal(limits, 1);
      assert.equal(headers['Cache-Control'], 'private, no-store');
      assert.equal(a.client.calls.at(-1).args.end_at, '2026-12-06T00:00:00.000Z');
      await invoke('/orders?search_text=alice').run(); assert.equal(output.count, 1);
      const legacy = invoke('/orders'); await legacy.run(); assert.equal(output.truncatedAt, 100);
      assert.ok(!legacy.client.calls.some(x => x.name));
      await invoke('/orders/search', {}, { ...env, APP_ENV: 'production' }).run(); assert.equal(output.count, 1);
      for (const query of ['offset=-1', 'offset=1.5', 'offset=100001', 'offset=1e2', 'q=' + 'x'.repeat(201), 'q=%00',
        'style=' + 'x'.repeat(81), 'start=2026-02-30', 'start=2026-12-06&end=2026-12-04', 'start_at=infinity']) {
        const invalid = invoke('/orders/search?' + query);
        await assert.rejects(invalid.run(), e => e.statusCode === 400); assert.ok(!invalid.client.calls.some(x => x.name));
      }
      for (const options of [{ user: randomUUID() }, { role: 'owner' }]) {
        const denied = invoke('/orders/search', options);
        await assert.rejects(denied.run(), /required/); assert.ok(!denied.client.calls.some(x => x.name));
      }
      const limited = invoke('/orders/search', {}, env, async () => { throw new Error('rate limited'); });
      await assert.rejects(limited.run(), /rate limited/); assert.ok(!limited.client.calls.some(x => x.name));
      await assert.rejects(invoke('/orders/search', { fail: true }).run(), e => e.statusCode === 503 && e.message === 'Order search unavailable.');
    });
  } finally { await pg.close(); }
});