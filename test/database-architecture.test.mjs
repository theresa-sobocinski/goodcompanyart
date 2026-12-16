import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { readMigrations } from '../scripts/setup-supabase.mjs';

const one = async (pg, sql, args = []) => (await pg.query(sql, args)).rows[0];
async function asRole(pg, role, uid, fn) {
  assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [uid || '']);
  await pg.exec(`set role ${role}`);
  try { return await fn(); } finally { await pg.exec('reset role'); }
}
async function boot() {
  const pg = new PGlite();
  try {
    // Model permissive hosted default grants: migrations, not empty defaults,
    // must remove browser writes and private-table/function access.
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      grant usage,create on schema public to anon,authenticated,service_role;
      alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
      alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,
        updated_at timestamptz,unique(bucket_id,name));
      alter table storage.objects enable row level security;
      grant usage on schema storage to anon,authenticated,service_role;
      grant all on storage.objects to anon,authenticated,service_role;`);
    const migrations = await readMigrations();
    for (const migration of migrations) await pg.exec(migration.sql.replace(/create extension if not exists pgcrypto;/gi, ''));
    return { pg, migrations };
  } catch (error) { await pg.close(); throw error; }
}
async function fixture(pg, customer = null) {
  if (customer) {
    await pg.query('insert into auth.users values($1)', [customer]);
    await pg.query('insert into customer_profiles(id,display_name) values($1,$2)', [customer, `Customer ${customer}`]);
  }
  const session = (await one(pg, 'insert into guest_sessions(token_hash,customer_id) values($1,$2) returning id', [randomUUID(), customer])).id;
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600,
    mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const photo = await one(pg, 'select * from reserve_photo($1,$2,$3,$4,0.02,1000)', [session, randomUUID(), 'Test pet', JSON.stringify(info)]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const artwork = randomUUID();
  const master = `${session}/${artwork}/master.png`, preview = `${session}/${artwork}/preview.webp`;
  await pg.query(`insert into artworks(id,pet_id,pet_photo_id,session_id,design_id,prompt_version,generation_model,
    generation_status,master_storage_path,preview_storage_path,width_px,height_px)
    values($1,$2,$3,$4,'oil-0','audit','fixture','ready',$5,$6,1200,1600)`,
  [artwork, photo.pet_id, photo.id, session, master, preview]);
  const version = (await one(pg, `insert into artwork_versions(artwork_id,pet_id,photo_id,session_id,product_id,prompt_version,
    master_storage_path,preview_storage_path,width_px,height_px) values($1,$2,$3,$4,'oil-0','audit',$5,$6,1200,1600) returning id`,
  [artwork, photo.pet_id, photo.id, session, master, preview])).id;
  await pg.query('insert into artwork_version_availability(artwork_version_id) values($1)', [version]);
  const cart = (await one(pg, 'select get_cart($1) data', [session])).data;
  await pg.query('select mutate_cart($1,$2)', [session, JSON.stringify({ mutationId: randomUUID(), revision: cart.revision,
    type: 'add', item: { artworkVersionId: version, size: '12 × 16', frame: 'oak', quantity: 1 } })]);
  const order = (await one(pg, 'insert into gallery_orders(session_id,customer_id,items) values($1,$2,$3) returning id',
    [session, customer, JSON.stringify([{ designId: 'oil-0', quantity: 1, digitalAddon: false }])])).id;
  await pg.query(`insert into print_fulfillments(order_id,livemode,status,lease_token,lease_until,error_message)
    values($1,false,'held',gen_random_uuid(),now()+interval '20 minutes','private-provider-error')`, [order]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", [master, preview]);
  return { customer, session, pet: photo.pet_id, photo: photo.id, artwork, version, cart: cart.id, order, master, preview };
}

test('complete database architecture: final ACLs, customer isolation, storage and crash recovery', async t => {
  const { pg, migrations } = await boot();
  try {
    await t.test('all migrations replay with unique checksums; tables and views fail closed under hosted defaults', async () => {
      assert.equal(new Set(migrations.map(m => m.version)).size, migrations.length);
      assert.ok(migrations.every(m => /^[a-f0-9]{64}$/.test(m.sha256)));
      assert.ok(migrations.some(m => m.filename === '202612150001_database_hardening.sql'));
      assert.equal(migrations.at(-1).filename, '202612150002_email_shipping_notification.sql');
      const tables = (await pg.query("select oid,relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r'")).rows;
      assert.ok(tables.length >= 65);
      for (const table of tables) {
        assert.equal(table.relrowsecurity, true, table.relname);
        for (const role of ['anon', 'authenticated']) {
          assert.equal((await one(pg, "select has_table_privilege($1,$2::oid,'INSERT,UPDATE,DELETE,TRUNCATE') allowed", [role, table.oid])).allowed,
            false, `${role}: ${table.relname}`);
        }
      }
      for (const role of ['anon', 'authenticated']) {
        assert.equal((await one(pg, "select has_schema_privilege($1,'public','CREATE') allowed", [role])).allowed, false);
        const views = (await pg.query(`select relname from pg_class where relnamespace='public'::regnamespace and relkind='v'
          and has_table_privilege($1,oid,'SELECT') and not coalesce(reloptions @> array['security_invoker=true'],false)`, [role])).rows;
        assert.deepEqual(views, []);
      }
      assert.deepEqual((await pg.query('select id,public from storage.buckets order by id')).rows,
        [{ id: 'artworks', public: false }, { id: 'pet-photos', public: false }]);
    });
    await t.test('only ownership predicate and pure helpers are callable by authenticated users; no anonymous RPCs', async () => {
      const functions = (await pg.query(`select oid,proname,prosecdef,proconfig from pg_proc where pronamespace='public'::regnamespace`)).rows;
      const permitted = new Set(['cart_version_owned', 'foundation_order_item_uuid', 'foundation_legacy_integer']);
      for (const f of functions) {
        assert.equal((await one(pg, "select has_function_privilege('anon',$1::oid,'EXECUTE') allowed", [f.oid])).allowed, false, f.proname);
        assert.equal((await one(pg, "select has_function_privilege('authenticated',$1::oid,'EXECUTE') allowed", [f.oid])).allowed,
          permitted.has(f.proname), f.proname);
        if (f.prosecdef) assert.ok(f.proconfig?.some(c => /^search_path=public, ?pg_temp$/.test(c)), f.proname);
      }
      for (const name of ['recover_expired_photo_uploads', 'get_cart', 'claim_cart', 'commerce_process_webhook']) {
        assert.equal((await one(pg, "select has_function_privilege('service_role',oid,'EXECUTE') allowed from pg_proc where proname=$1", [name])).allowed, true);
      }
    });
    const a = await fixture(pg, randomUUID()), b = await fixture(pg, randomUUID()), guest = await fixture(pg);
    await t.test('two customers and a guest cannot read or mutate each other through SQL, views or storage', async () => {
      const reads = [
        ['pets', 'id', 'pet'], ['pet_photos', 'id', 'photo'], ['artworks', 'id', 'artwork'],
        ['artwork_versions', 'id', 'version'], ['carts', 'id', 'cart'], ['cart_items', 'cart_id', 'cart'],
        ['gallery_orders', 'id', 'order'], ['print_fulfillments', 'order_id', 'order'],
        ['customer_profiles', 'id', 'customer'], ['customers', 'id', 'customer'],
      ];
      for (const [own, foreign] of [[a, b], [b, a]]) await asRole(pg, 'authenticated', own.customer, async () => {
        for (const [table, column, field] of reads) {
          assert.deepEqual((await pg.query(`select ${column} from ${table}`)).rows, [{ [column]: own[field] }], table);
          assert.deepEqual((await pg.query(`select ${column} from ${table} where ${column}=$1`, [foreign[field]])).rows, [], table);
        }
        assert.equal((await one(pg, 'select cart_version_owned($1) owned', [foreign.version])).owned, false);
        assert.equal((await one(pg, 'select cart_version_owned($1) owned', [guest.version])).owned, false);
        for (const query of ['select lease_token from print_fulfillments', 'select lease_until from print_fulfillments',
          'select error_message from print_fulfillments', 'select supplier_order_id from print_fulfillments',
          'select procurement_snapshot from gallery_orders', 'select items from gallery_orders', 'select generation_parameters from artworks']) {
          await assert.rejects(pg.query(query), /permission denied/);
        }
        for (const table of ['payments', 'refunds', 'guest_sessions', 'photo_upload_receipts', 'print_files',
          'customer_communication_jobs', 'webhook_events', 'analytics_delivery_jobs']) await assert.rejects(pg.query(`select * from ${table}`), /permission denied/);
        await assert.rejects(pg.query('select claim_cart($1,$2)', [foreign.session, own.customer]), /permission denied/);
        await assert.rejects(pg.query("update pets set name='stolen' where id=$1", [foreign.pet]), /permission denied/);
        assert.deepEqual((await pg.query('select * from storage.objects')).rows, []);
        assert.equal((await pg.query('delete from storage.objects returning id')).rows.length, 0);
      });
      await asRole(pg, 'anon', null, async () => {
        for (const [table, column] of reads) await assert.rejects(pg.query(`select ${column} from ${table}`), /permission denied/);
        await assert.rejects(pg.query('select reserve_photo($1,$2,$3,$4,0.02,1000)', [a.session, 'forged', 'pet', '{}']), /permission denied/);
        assert.deepEqual((await pg.query('select * from storage.objects')).rows, []);
      });
      await asRole(pg, 'service_role', null, async () => {
        await assert.rejects(pg.query('select claim_cart($1,$2)', [a.session, b.customer]), /already_claimed/);
        await assert.rejects(pg.query('select mutate_cart($1,$2)', [guest.session, JSON.stringify({ mutationId: randomUUID(), revision: 1,
          type: 'add', item: { artworkVersionId: a.version, size: '12 × 16', frame: 'oak', quantity: 1 } })]), /artwork_not_found/);
      });
    });
    await t.test('definer ownership predicate ignores attacker temporary tables', async () => {
      await pg.exec('create temporary table artwork_versions (id uuid,session_id uuid); create temporary table guest_sessions (id uuid,customer_id uuid)');
      await pg.query('insert into pg_temp.artwork_versions values($1,$2)', [b.version, b.session]);
      await pg.query('insert into pg_temp.guest_sessions values($1,$2)', [b.session, a.customer]);
      await asRole(pg, 'authenticated', a.customer, async () => {
        assert.equal((await one(pg, 'select public.cart_version_owned($1) owned', [b.version])).owned, false);
        assert.equal((await one(pg, 'select public.cart_version_owned($1) owned', [a.version])).owned, true);
      });
      await pg.exec('drop table pg_temp.artwork_versions; drop table pg_temp.guest_sessions');
    });
    await t.test('expired processors are fenced, bounded and retryable without touching purchased photos', async () => {
      const insert = (status, expired, leaseExpired, photo = null) => pg.query(`insert into photo_upload_receipts
        (id,session_id,path,status,declared_size,mime_type,expires_at,lease_until,photo_id)
        select id,$1::uuid,'quarantine/'||($1::uuid)::text||'/'||id::text||'/source',$2,1000,'image/jpeg',
          now()+make_interval(secs=>$3),case when $2='processing' then now()+make_interval(secs=>$4) end,$5
        from (select gen_random_uuid() id) x returning id,lease_until`,
      [guest.session, status, expired ? -60 : 3600, leaseExpired ? -60 : 3600, photo]);
      const dead = (await insert('processing', true, true, guest.photo)).rows[0];
      const active = (await insert('processing', true, false)).rows[0];
      const capability = (await insert('processing', false, true)).rows[0];
      const complete = (await insert('completed', true, true, guest.photo)).rows[0];
      await asRole(pg, 'service_role', null, async () => {
        assert.equal((await one(pg, 'select recover_expired_photo_uploads() n')).n, 1);
        assert.equal((await one(pg, 'select recover_expired_photo_uploads() n')).n, 0);
        assert.deepEqual(await one(pg, 'select status,lease_until,photo_id from photo_upload_receipts where id=$1', [dead.id]),
          { status: 'failed', lease_until: null, photo_id: guest.photo });
        assert.equal((await pg.query(`update photo_upload_receipts set status='completed',lease_until=null
          where id=$1 and status='processing' and lease_until=$2 returning id`, [dead.id, dead.lease_until])).rows.length, 0);
        assert.equal((await one(pg, 'select status from photo_upload_receipts where id=$1', [active.id])).status, 'processing');
        assert.equal((await one(pg, 'select status from photo_upload_receipts where id=$1', [capability.id])).status, 'processing');
        assert.equal((await one(pg, 'select status from photo_upload_receipts where id=$1', [complete.id])).status, 'completed');
      });
      for (let i = 0; i < 101; i++) await insert('processing', true, true);
      assert.equal((await one(pg, 'select recover_expired_photo_uploads() n')).n, 100);
      assert.equal((await one(pg, 'select recover_expired_photo_uploads() n')).n, 1);
      assert.equal((await one(pg, 'select id from pet_photos where id=$1', [guest.photo])).id, guest.photo);
    });
    await t.test('index additions support actual predicates and hardening does not validate legacy data silently', async () => {
      const indexes = (await pg.query("select indexname from pg_indexes where schemaname='public'")).rows.map(r => r.indexname);
      for (const name of ['guest_sessions_customer', 'guest_sessions_abandoned', 'artworks_session_created',
        'artwork_versions_session', 'gallery_orders_session_created', 'gallery_orders_customer_created', 'refunds_order',
        'photo_upload_receipts_stranded']) assert.ok(indexes.includes(name), name);
      assert.equal((await one(pg, "select count(*)::int n from pg_constraint where connamespace='public'::regnamespace and not convalidated")).n, 5);
      // Ordinary writes still enforce NOT VALID CHECKs; existing rows need a separately approved validation.
      await assert.rejects(pg.query("update pet_photos set original_storage_path='https://foreign.invalid/photo' where id=$1", [a.photo]), /photo_object_keys/);
      await assert.rejects(pg.query('insert into guest_sessions(token_hash) select token_hash from guest_sessions where id=$1', [a.session]), /unique constraint/);
      await assert.rejects(pg.query('update pets set customer_id=$1 where id=$2', [b.customer, a.pet]), /pet_customer_mismatch/);
      await assert.rejects(pg.query('delete from auth.users where id=$1', [a.customer]), /foreign key constraint/);
      assert.equal((await one(pg, 'select id from customer_profiles where id=$1', [a.customer])).id, a.customer);
    });
  } finally { await pg.close(); }
});