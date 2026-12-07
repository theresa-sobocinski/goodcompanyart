import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const seed = new URL('../supabase/seed.sql', import.meta.url);
const foundation = '202612060007_technical_foundation.sql';

async function boot() {
  const pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));
    grant usage on schema storage to service_role; grant all on storage.objects to service_role;`);
  return pg;
}
async function migrate(pg, names) {
  for (const name of names) {
    // PGlite has core gen_random_uuid(), but not the pgcrypto extension bundle.
    await pg.exec((await readFile(new URL(name, directory), 'utf8')).replace('create extension if not exists pgcrypto;', ''));
  }
}
async function one(pg, sql, args = []) { return (await pg.query(sql, args)).rows[0]; }
async function role(pg, name, uid, fn) {
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [uid || '']);
  await pg.exec(`set role ${name}`);
  try { return await fn(); } finally { await pg.exec('reset role'); }
}
async function art(pg, session) {
  const info = { width: 1200, height: 1600, processedWidth: 1200, processedHeight: 1600, mimeType: 'image/jpeg', fileSize: 1000, warnings: [] };
  const photo = await one(pg, 'select (reserve_photo($1,$2,$3,$4,0.02,1000)).*', [session,randomUUID(),'Miso',JSON.stringify(info)]);
  await pg.query("update pet_photos set validation_status='valid' where id=$1", [photo.id]);
  const artwork = await one(pg, "select (queue_artwork($1,$2,'oil-0','v1','local-test',1,1000,1000,1000)).*", [session,photo.id]);
  const paths = [`${session}/${artwork.id}/master.png`,`${session}/${artwork.id}/preview.webp`];
  await pg.query("update artworks set generation_status='ready',master_storage_path=$2,preview_storage_path=$3,width_px=3600,height_px=4800 where id=$1", [artwork.id,...paths]);
  await pg.query("insert into storage.objects(bucket_id,name) values('artworks',$1),('artworks',$2)", paths);
  return { ...artwork,photo,paths };
}
const rpc = async (pg, name, session, body) => (await one(pg, `select ${name}($1,$2) data`, [session,JSON.stringify(body)])).data;

test('Phase 1 foundation: all seven migrations, ownership, immutable projections and verified checkout', async t => {
  const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= foundation).sort();
  assert.equal(names.length, 7);
  const pg = await boot();
  try {
    await migrate(pg, names.filter(n => n !== foundation));
    const customer = randomUUID();
    const foreignCustomer = randomUUID();
    await pg.query('insert into auth.users(id) values($1),($2)', [customer,foreignCustomer]);
    const session = (await one(pg, 'insert into guest_sessions(token_hash,customer_id,active_pet_id) values($1,$2,$3) returning id', [randomUUID(),customer,randomUUID()])).id;
    const a = await art(pg, session);
    await pg.query('select attach_guest($1,$2)', [session,customer]);
    const validSession = (await one(pg, 'insert into guest_sessions(token_hash,active_pet_id) values($1,$2) returning id', [randomUUID(),a.pet_id])).id;
    const dup = randomUUID();
    const legacy = await one(pg, 'insert into gallery_orders(session_id,customer_id,items,amount_cents) values($1,$2,$3,8900) returning *',
      [session,customer,JSON.stringify([{ quantity: 1 },{ id: dup, quantity: 'unknown' },{ id: dup },{ id: 'not-a-uuid', unitPriceCents: '9999999999' }])]);
    const legacyVariants = 'select id,size,frame,price_cents,paper_type,mat_configuration,supplier_product_id,sku from product_variants order by size,frame';
    const before = (await pg.query(legacyVariants)).rows;
    await migrate(pg, [foundation]);
    const identities = async () => (await pg.query(`select 'style' kind,id,uuid_id from art_styles
      union all select 'design',id,uuid_id from designs union all select 'size',id,uuid_id from product_sizes
      union all select 'frame',id,uuid_id from frame_options union all select 'paper',id,uuid_id from paper_options
      order by kind,id`)).rows;
    const catalogIdentities = await identities();
    await pg.exec(await readFile(seed, 'utf8'));
    await pg.exec(await readFile(seed, 'utf8'));
    assert.deepEqual(await identities(), catalogIdentities);

    await t.test('catalog backfill preserves approved pricing, legacy specs, private buckets and existing references', async () => {
      assert.deepEqual((await pg.query(legacyVariants)).rows, before);
      const sizes = (await pg.query('select * from product_sizes order by width_inches')).rows;
      assert.equal(sizes.length, 3);
      assert.deepEqual(sizes.map(s => [Number(s.width_inches),Number(s.height_inches),s.target_ppi,s.trim_width_px,s.trim_height_px]),
        [[9,12,300,2700,3600],[12,16,300,3600,4800],[18,24,300,5400,7200]]);
      assert.equal(sizes.filter(s => s.is_default)[0].id, '12x16');
      assert.ok(sizes.every(s => s.aspect_ratio==='3:4' && s.orientation==='portrait'));
      assert.deepEqual(sizes.map(s => [s.display_name,s.display_order,s.available,Number(s.bleed_inches),Number(s.safe_margin_inches),
        s.canvas_width_px,s.canvas_height_px,s.safe_width_px,s.safe_height_px]),
        [['9 × 12',1,true,0.125,0.25,2775,3675,2550,3450],
          ['12 × 16',2,true,0.125,0.25,3675,4875,3450,4650],
          ['18 × 24',3,true,0.125,0.25,5475,7275,5250,7050]]);
      const frames = (await pg.query('select * from frame_options')).rows;
      assert.equal(frames.length, 8);
      assert.deepEqual(frames.map(f => f.id).sort(), ['black','dark','metal-black','metal-gold','metal-silver','metal-white','oak','white']);
      assert.ok(frames.every(f => f.tier==='standard' && !f.supplier_spec_verified));
      assert.ok(frames.every(f => f.display_name && f.available && f.profile_width_inches===null
        && f.profile_depth_inches===null && f.glazing_material===null && f.supplier_identifier===null
        && f.production_cost_cents===null && f.currency===null));
      assert.equal(frames.find(f => f.id==='oak').finish, 'natural');
      assert.deepEqual(await one(pg, 'select legacy_paper_type,legacy_mat_configuration,specification_status,physical_mat_included from paper_options'),
        { legacy_paper_type:'230 gsm archival matte',legacy_mat_configuration:'generous white mat',specification_status:'unverified_legacy',physical_mat_included:null });
      const paper = await one(pg, 'select * from paper_options');
      assert.equal(paper.display_name, '230 gsm archival matte');
      assert.equal(paper.weight_gsm, 230);
      assert.equal(paper.available, true);
      for (const field of ['supplier_identifier','production_cost_cents','currency','mat_outer_width_inches',
        'mat_outer_height_inches','mat_opening_width_inches','mat_opening_height_inches','mat_thickness_inches','verified_at'])
        assert.equal(paper[field], null);
      assert.ok([...sizes,...frames,paper].every(row => row.created_at && row.updated_at));
      const skuCodes = { oak:'OAK-NAT',black:'OAK-BLK',white:'OAK-WHT',dark:'OAK-DRK',
        'metal-black':'MET-BLK','metal-white':'MET-WHT','metal-silver':'MET-SLV','metal-gold':'MET-GLD' };
      const variants = (await pg.query('select * from product_variants')).rows;
      assert.equal(new Set(variants.map(v => v.internal_sku)).size, 24);
      for (const v of variants)
        assert.equal(v.internal_sku, `GC-${v.print_width_inches}${v.print_height_inches}-${skuCodes[v.frame]}-STD`);
      assert.equal(variants.find(v => v.frame==='oak' && Number(v.print_width_inches)===12).internal_sku, 'GC-1216-OAK-NAT-STD');
      assert.equal((await one(pg, 'select count(*)::int n from designs')).n, 18);
      assert.equal((await one(pg, 'select count(*)::int n from design_themes')).n, 0);
      assert.deepEqual((await pg.query('select * from bundle_rules order by quantity')).rows,
        [{id:'single',quantity:1,product_size_id:'12x16',price_cents:null,currency:'usd',discount_cents:0},
          {id:'gallery3',quantity:3,product_size_id:'12x16',price_cents:21900,currency:'usd',discount_cents:null}]);
      await pg.exec('update cart_settings set duo_two_price_cents=16000');
      assert.equal((await one(pg, "select price_cents from bundle_rules where id='duo'")).price_cents, 16000);
      await pg.exec('update cart_settings set duo_two_price_cents=null');
      assert.deepEqual((await pg.query('select id,public from storage.buckets order by id')).rows,
        [{id:'artworks',public:false},{id:'pet-photos',public:false}]);
      assert.equal((await one(pg, 'select active_pet_id from guest_sessions where id=$1', [session])).active_pet_id, null);
      assert.equal((await one(pg, 'select active_pet_id from guest_sessions where id=$1', [validSession])).active_pet_id, a.pet_id);
      await assert.rejects(pg.query('update guest_sessions set active_pet_id=$2 where id=$1', [session,randomUUID()]), /guest_active_pet_fk/);
      await assert.rejects(pg.query("update product_variants set print_width_inches=13 where size='12 × 16'"), /invalid_variant_change/);
      assert.equal((await one(pg, 'select count(*)::int n from artelo_variant_mappings')).n, 0);
      assert.equal((await one(pg, 'select count(*)::int n from product_variants where production_cost_cents is not null or shipping_estimate_cents is not null')).n, 0);
    });

    await t.test('new entity UUID primary keys retain unique legacy links, generated metadata and compatibility aliases', async () => {
      for (const table of ['art_styles','designs','themes','product_sizes','frame_options','paper_options','design_themes']) {
        const pk = (await pg.query(`select a.attname,format_type(a.atttypid,a.atttypmod) type,
          pg_get_expr(d.adbin,d.adrelid) default_expression
          from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=any(c.conkey)
          left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
          where c.conrelid=$1::regclass and c.contype='p'`, [table])).rows;
        assert.deepEqual(pk, [{attname:'uuid_id',type:'uuid',default_expression:'gen_random_uuid()'}]);
        if (table!=='design_themes') {
          const key = await one(pg, `select is_nullable,data_type from information_schema.columns
            where table_schema='public' and table_name=$1 and column_name='id'`, [table]);
          assert.deepEqual(key, {is_nullable:'NO',data_type:'text'});
          assert.equal((await one(pg, `select count(*)::int n from pg_constraint c join pg_attribute a
            on a.attrelid=c.conrelid and a.attnum=c.conkey[1]
            where c.conrelid=$1::regclass and c.contype='u' and cardinality(c.conkey)=1 and a.attname='id'`, [table])).n, 1);
          const rows = (await pg.query(`select uuid_id from ${table}`)).rows;
          assert.ok(rows.every(r => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(r.uuid_id)));
          assert.equal(new Set(rows.map(r => r.uuid_id)).size, rows.length);
        }
      }
      await pg.exec("insert into themes(id,name) values('local-curated-test','Test theme')");
      const junction = await one(pg, "insert into design_themes(design_id,theme_id) values('oil-0','local-curated-test') returning uuid_id");
      assert.match(junction.uuid_id, /^[a-f0-9-]{36}$/);
      await assert.rejects(pg.exec("insert into design_themes(design_id,theme_id) values('oil-0','local-curated-test')"), /duplicate key/);
      await assert.rejects(pg.exec("insert into design_themes(design_id,theme_id) values('missing','local-curated-test')"), /foreign key/);
      await assert.rejects(pg.exec("insert into themes(id,name) values('local-curated-test','Duplicate')"), /duplicate key/);
      for (const [alias,base] of [['art_designs','designs'],['art_themes','themes'],['customers','customer_profiles']])
        assert.deepEqual((await pg.query(`select * from ${alias} order by id`)).rows, (await pg.query(`select * from ${base} order by id`)).rows);
      const generated = (await pg.query(`select table_name,column_name,is_generated from information_schema.columns
        where table_schema='public' and (table_name='product_sizes' and column_name in
          ('trim_width_px','trim_height_px','canvas_width_px','canvas_height_px','safe_width_px','safe_height_px')
          or table_name='product_variants' and column_name in ('sku','internal_sku'))`)).rows;
      assert.equal(generated.length, 8);
      assert.ok(generated.every(c => c.is_generated==='ALWAYS'));
      const internalSku = await one(pg, `select is_nullable from information_schema.columns
        where table_schema='public' and table_name='product_variants' and column_name='internal_sku'`);
      assert.equal(internalSku.is_nullable, 'YES');
      assert.equal((await one(pg, `select count(*)::int n from pg_constraint c join pg_attribute a
        on a.attrelid=c.conrelid and a.attnum=c.conkey[1] where c.conrelid='product_variants'::regclass
        and c.contype='u' and cardinality(c.conkey)=1 and a.attname='internal_sku'`)).n, 1);
      await assert.rejects(pg.exec("update product_variants set internal_sku='manual'"), /only be updated to DEFAULT/);
      for (const table of ['product_sizes','frame_options','paper_options']) {
        await pg.exec(`update ${table} set updated_at='2000-01-01'`);
        assert.ok((await pg.query(`select updated_at from ${table}`)).rows.every(r => new Date(r.updated_at).getUTCFullYear()>2000));
      }
    });

    await t.test('legacy projection IDs are deterministic, unique, read-only and tolerate absent/malformed fields', async () => {
      const query = 'select * from order_items where order_id=$1 order by line_number';
      const lines = (await pg.query(query, [legacy.id])).rows;
      assert.equal(new Set(lines.map(l => l.id)).size, 4);
      assert.ok(lines.every(l => /^[a-f0-9-]{36}$/.test(l.id)));
      assert.equal(lines[1].quantity, null);
      assert.equal(lines[3].unit_price_cents, null);
      assert.deepEqual((await pg.query(query, [legacy.id])).rows, lines);
      await assert.rejects(pg.query("update gallery_orders set items='[]' where id=$1", [legacy.id]), /order_snapshot_immutable/);
      await assert.rejects(pg.query('delete from order_items where order_id=$1', [legacy.id]), /cannot delete from view/);
      const views = (await pg.query("select relname,reloptions from pg_class where relnamespace='public'::regnamespace and relkind='v'")).rows;
      assert.equal(views.length, 10);
      assert.ok(views.every(v => v.reloptions.includes('security_invoker=true')));
      const archived = await one(pg, 'insert into gallery_orders(session_id,items) values($1,$2) returning id',
        [session,JSON.stringify([{id:dup,artworkId:a.id,size:'12 × 16',frame:'oak',quantity:1}])]);
      assert.equal((await one(pg, 'select id from order_items where order_id=$1', [archived.id])).id, dup);
      await pg.query("select record_print_payment($1,'cs_legacy_local',9650,8900,'usd','{}',false)", [archived.id]);
      assert.equal((await one(pg, 'select status from print_fulfillments where order_id=$1', [archived.id])).status, 'held');
      assert.equal((await one(pg, 'select count(*)::int n from print_preparation_jobs where order_id=$1', [archived.id])).n, 0);
    });

    await t.test('integer cents do not fabricate legacy costs; currency pairs and positive dimensions are enforced', async () => {
      const ledger = await one(pg, 'select * from cost_events limit 1');
      assert.equal(ledger.reserved_cost_cents, null);
      assert.equal(ledger.currency, null);
      assert.ok(Number(ledger.legacy_reserved_cost)>0);
      const types = (await pg.query(`select data_type from information_schema.columns where table_schema='public'
        and column_name like '%cost_cents' and table_name in ('product_variants','artelo_variant_mappings','cost_reservations','shipments','print_files','print_preparation_jobs')`)).rows;
      assert.ok(types.length>=7 && types.every(c => c.data_type==='integer'));
      await assert.rejects(pg.exec("update product_variants set production_cost_cents=-1,production_cost_currency='usd'"), /check constraint/);
      await assert.rejects(pg.exec("update product_variants set production_cost_cents=100"), /variant_cost_pair/);
      await assert.rejects(pg.exec("update product_variants set production_cost_cents='1.5',production_cost_currency='usd'"), /invalid input syntax for type integer/);
      await assert.rejects(pg.exec("insert into product_sizes(id,legacy_size,display_name,width_inches,height_inches) values('bad','bad','Bad',12,17)"), /check constraint/);
      await assert.rejects(pg.exec("update frame_options set production_cost_cents=100"), /check constraint/);
      await assert.rejects(pg.exec("update paper_options set production_cost_cents=-1,currency='usd'"), /check constraint/);
      await assert.rejects(pg.exec("update frame_options set profile_width_inches=0"), /check constraint/);
      await assert.rejects(pg.exec("update paper_options set mat_outer_width_inches=10,mat_opening_width_inches=12"), /check constraint/);
      await assert.rejects(pg.query("update artworks set preview_storage_path='data:image/png;base64,AAAA' where id=$1", [a.id]), /artwork_object_keys/);
      await assert.rejects(pg.query("update pet_photos set original_storage_path='https://example.com/photo.jpg' where id=$1", [a.photo.id]), /photo_object_keys/);
    });

    let order;
    let variant;
    let checkoutBody;
    await t.test('checkout transaction fails closed for unknown, unverified, stale and revoked mappings; verified snapshot succeeds', async () => {
      let cart = (await one(pg, 'select get_cart($1) data', [session])).data;
      cart = await rpc(pg, 'mutate_cart', session, { type:'add',revision:cart.revision,mutationId:randomUUID(),item:{artworkId:a.id,size:'12 × 16',frame:'oak',quantity:1} });
      checkoutBody = { revision:cart.revision,mutationId:randomUUID() };
      await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /supplier_mapping_unverified/);
      assert.equal((await one(pg, 'select count(*)::int n from gallery_orders where cart_id=$1', [cart.id])).n, 0);
      assert.equal((await one(pg, "select count(*)::int n from cart_mutations where kind='checkout'")).n, 0);
      await assert.rejects(pg.query('insert into gallery_orders(session_id,items) values($1,$2)', [session,JSON.stringify([{variantId:randomUUID(),supplierProductId:'unknown'}])]), /supplier_mapping_unverified/);
      variant = await one(pg, "select * from product_variants where size='12 × 16' and frame='oak'");
      // Explicit LOCAL TEST FIXTURE, not an Artelo catalog identifier or seed.
      const supplier = 'local-test-only-not-a-real-artelo-id';
      await pg.query('update product_variants set supplier_product_id=$2 where id=$1', [variant.id,supplier]);
      const info = { catalogProductId:supplier,size:'12x16',orientation:'portrait',frameColor:'natural',paperType:'test-only',includeMats:true };
      await pg.query(`insert into artelo_variant_mappings(product_variant_id,supplier_product_id,product_info,
        print_canvas_width_inches,print_canvas_height_inches,frame_outer_width_inches,frame_outer_height_inches,
        frame_lip_inches,mat_opening_width_inches,mat_opening_height_inches,verified_at)
        values($1,$2,$3,12,16,14,18,0.25,10,14,now())`, [variant.id,supplier,JSON.stringify(info)]);
      // Cart snapshot still has its original NULL supplier ID: fail until a new
      // selection snapshots the currently configured supplier, as existing code requires.
      await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /supplier_mapping_unverified/);
      cart = await rpc(pg, 'mutate_cart', session, { type:'replace',revision:cart.revision,mutationId:randomUUID(),items:[{artworkId:a.id,size:'12 × 16',frame:'oak',quantity:1}] });
      checkoutBody = { revision:cart.revision,mutationId:randomUUID() };
      await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /supplier_mapping_unverified/);
      await assert.rejects(pg.query("update artelo_variant_mappings set verification_status='verified' where product_variant_id=$1", [variant.id]), /mapping_verified_evidence/);
      await pg.query(`update artelo_variant_mappings set verification_status='verified',verified_by='local test verifier',
        verification_evidence_sha256=$2,last_verified_at=now(),verified_until=now()+interval '1 day',
        production_cost_cents=2345,production_cost_currency='usd',shipping_estimate_cents=600,shipping_estimate_currency='usd'
        where product_variant_id=$1`, [variant.id,'a'.repeat(64)]);
      order = await role(pg, 'service_role', null, () => rpc(pg, 'snapshot_checkout', session, checkoutBody));
      assert.equal(order.total_cents, 8900);
      assert.equal(order.amount_cents, 9650);
      assert.equal(order.procurement_snapshot[0].productionCostCents, 2345);
      assert.equal(order.procurement_snapshot[0].shippingEstimateCents, 600);
      assert.equal(order.shipping_cents, 750); // approved checkout shipping != supplier estimate
      assert.equal((await one(pg, 'select id from order_items where order_id=$1', [order.id])).id, order.items[0].id);
      await assert.rejects(pg.query("update gallery_orders set procurement_snapshot='[]' where id=$1", [order.id]), /order_snapshot_immutable/);
      await assert.rejects(pg.query('update gallery_orders set total_cents=1 where id=$1', [order.id]), /order_snapshot_immutable/);
      await pg.query("update artelo_variant_mappings set last_verified_at=verified_at,verified_until=now()-interval '1 second',verification_status='unverified' where product_variant_id=$1", [variant.id]);
      // Valid evidence can be stale: set a logically valid historic interval.
      await pg.query("update artelo_variant_mappings set last_verified_at=verified_at,verified_until=verified_at+interval '1 microsecond',verification_status='verified' where product_variant_id=$1", [variant.id]);
      await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /supplier_mapping_unverified/);
      await assert.rejects(pg.query("update gallery_orders set stripe_session_id='cs_local_test' where id=$1", [order.id]), /supplier_mapping_unverified/);
      await pg.query("update artelo_variant_mappings set verification_status='revoked' where product_variant_id=$1", [variant.id]);
      await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /supplier_mapping_unverified/);
      await pg.query("update artelo_variant_mappings set verification_status='verified',last_verified_at=now(),verified_until=now()+interval '1 day',production_cost_cents=2500 where product_variant_id=$1", [variant.id]);
      assert.equal((await rpc(pg, 'snapshot_checkout', session, checkoutBody)).procurement_snapshot[0].productionCostCents, 2345);
      await pg.query("update gallery_orders set stripe_session_id='cs_local_test' where id=$1", [order.id]);
      await pg.query("select record_print_payment($1,'cs_local_test',9650,8900,'usd',$2,false)", [order.id,JSON.stringify({country:'US'})]);
      assert.equal((await one(pg, 'select status from gallery_orders where id=$1', [order.id])).status, 'paid');
      assert.equal((await one(pg, 'select count(*)::int n from fulfillment_jobs where order_id=$1', [order.id])).n, 1);
      await assert.rejects(pg.query('update gallery_orders set settled_amount_cents=1 where id=$1', [order.id]), /order_immutable/);
      await assert.rejects(pg.query('delete from storage.objects where name=$1', [a.paths[0]]), /artwork_storage_retained/);
      await assert.rejects(pg.query("update artelo_variant_mappings set frame_lip_inches=0 where product_variant_id=$1", [variant.id]), /artelo_mapping_immutable/);
    });

    await t.test('durable verified webhook envelopes are deduplicated, immutable, retriable and linked to shipments', async () => {
      const envelope = [order.id,'b'.repeat(64)];
      const insert = `insert into webhook_events(provider,integration_key,external_event_id,event_type,livemode,payload,payload_sha256,
        signature_verified_at,signature_verifier,order_id) values('artelo','local-test','event-1','shipment',false,'{}',$2,now(),'local-test-verifier',$1) returning *`;
      const event = await role(pg, 'service_role', null, () => one(pg, insert, envelope));
      await assert.rejects(pg.query(insert, envelope), /duplicate key/);
      await assert.rejects(pg.query("update webhook_events set payload='{" + '"changed":true' + "}' where id=$1", [event.id]), /webhook_event_immutable/);
      await assert.rejects(pg.exec("insert into webhook_events(provider,integration_key,external_event_id,event_type,livemode,payload,payload_sha256,signature_verifier) values('stripe','local','unsigned','payment',false,'{}',repeat('a',64),'test')"), /signature_verified_at/);
      await pg.query("update webhook_events set status='failed',attempts=1,last_error='retry' where id=$1", [event.id]);
      await pg.query("update webhook_events set status='processed',processed_at=now() where id=$1", [event.id]);
      await assert.rejects(pg.query("update webhook_events set status='received' where id=$1", [event.id]), /webhook_event_immutable/);
      await assert.rejects(pg.query('delete from webhook_events where id=$1', [event.id]), /webhook_event_immutable/);
      await pg.query("insert into shipments(order_id,integration_key,external_shipment_id,source_event_id) values($1,'local-test','shipment-1',$2)", [order.id,event.id]);
      await pg.query('insert into customer_profiles(id,display_name) values($1,$2),($3,$4)', [customer,'Owner',foreignCustomer,'Other']);
    });

    await t.test('real non-bypass roles enforce owner SELECT, invoker views, no anonymous writes or hidden RPC bypass', async () => {
      await role(pg, 'authenticated', customer, async () => {
        assert.equal((await one(pg, 'select count(*)::int n from customer_profiles')).n, 1);
        assert.deepEqual((await pg.query('select id,display_name from customers')).rows, [{id:customer,display_name:'Owner'}]);
        assert.equal((await one(pg, 'select count(*)::int n from orders')).n, 2);
        assert.equal((await one(pg, 'select count(*)::int n from order_items')).n, 5);
        assert.equal((await one(pg, 'select count(*)::int n from shipments')).n, 1);
        assert.equal((await one(pg, 'select count(*)::int n from generation_jobs')).n, 1);
        for (const table of ['webhook_events','cost_events','audit_logs','fulfillment_jobs','art_designs','art_themes'])
          await assert.rejects(pg.exec(`select * from ${table}`), /permission denied/);
        await assert.rejects(pg.query('update customer_profiles set display_name=$1', ['Changed']), /permission denied/);
        await assert.rejects(pg.query('update customers set display_name=$1', ['Changed']), /permission denied/);
      });
      await role(pg, 'authenticated', foreignCustomer, async () => {
        assert.deepEqual((await pg.query('select id,display_name from customers')).rows, [{id:foreignCustomer,display_name:'Other'}]);
        for (const table of ['orders','order_items','shipments','generation_jobs','print_fulfillments'])
          assert.equal((await one(pg, `select count(*)::int n from ${table}`)).n, 0);
      });
      await role(pg, 'anon', null, async () => {
        for (const table of ['customers','art_designs','art_themes','customer_profiles','guest_sessions','pets','pet_photos','artworks','product_variants','carts','cart_items','orders','order_items','shipments','webhook_events'])
          await assert.rejects(pg.exec(`select * from ${table}`), /permission denied/);
        await assert.rejects(pg.exec("insert into themes(id,name) values('anon','Anon')"), /permission denied/);
        await assert.rejects(pg.exec("insert into art_themes(id,name) values('anon','Anon')"), /permission denied/);
        await assert.rejects(rpc(pg, 'snapshot_checkout', session, checkoutBody), /permission denied/);
      });
      await role(pg, 'service_role', null, async () => {
        assert.equal((await one(pg, 'select count(*)::int n from customers')).n, 2);
        assert.equal((await one(pg, 'select count(*)::int n from art_designs')).n, 18);
        assert.equal((await one(pg, 'select count(*)::int n from art_themes')).n, 1);
        await assert.rejects(rpc(pg, 'foundation_snapshot_checkout_internal', session, checkoutBody), /permission denied/);
      });
      // Grant SELECT in a rolled-back transaction to demonstrate the aliases
      // still cannot bypass underlying RLS even if visibility is later widened.
      await pg.exec('begin; grant select on art_designs,art_themes,designs,themes to authenticated');
      try {
        await role(pg, 'authenticated', customer, async () => {
          assert.equal((await one(pg, 'select count(*)::int n from art_designs')).n, 0);
          assert.equal((await one(pg, 'select count(*)::int n from art_themes')).n, 0);
        });
      } finally { await pg.exec('rollback'); }
      const insecure = (await pg.query(`select c.relname from pg_class c where c.relnamespace='public'::regnamespace
        and c.relkind='r' and not c.relrowsecurity`)).rows;
      assert.deepEqual(insecure, []);
      const writes = (await pg.query(`select table_name,privilege_type from information_schema.role_table_grants
        where table_schema='public' and grantee in ('anon','authenticated') and privilege_type<>'SELECT'`)).rows;
      assert.deepEqual(writes, []);
    });
  } finally { await pg.close(); }

  await t.test('clean full-chain migration and repeatable seed reproduce catalog', async () => {
    const clean = await boot();
    try {
      await migrate(clean, names);
      await clean.exec(await readFile(seed, 'utf8'));
      await clean.exec(await readFile(seed, 'utf8'));
      assert.equal((await one(clean, 'select count(*)::int n from product_variants')).n, 24);
      assert.equal((await one(clean, 'select count(*)::int n from designs')).n, 18);
      assert.equal((await one(clean, 'select count(distinct internal_sku)::int n from product_variants')).n, 24);
      assert.equal((await one(clean, 'select count(*)::int n from art_designs')).n, 18);
      assert.equal((await one(clean, "select discount_cents from bundle_rules where id='single'")).discount_cents, 0);
      assert.equal((await one(clean, 'select gallery_three_price_cents from cart_settings')).gallery_three_price_cents, 21900);
      assert.equal((await one(clean, 'select duo_two_price_cents from cart_settings')).duo_two_price_cents, null);
    } finally { await clean.close(); }
  });
});