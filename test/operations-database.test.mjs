import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const one = async (pg,sql,args=[]) => (await pg.query(sql,args)).rows[0];
const rpc = async (pg,name,args) => (await one(pg,`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) data`,
  args.map(a => a && typeof a === 'object' ? JSON.stringify(a) : a))).data;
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
  try {
    const names = (await readdir(directory)).filter(n => n.endsWith('.sql') && n <= '202612060016_operations_metrics.sql').sort();
    assert.ok(names.length >= 12); // Includes 012 if the main agent adds it.
    for (const name of names) await pg.exec((await readFile(new URL(name,directory),'utf8')).replace('create extension if not exists pgcrypto;',''));
    return pg;
  } catch (error) { await pg.close(); throw error; }
}
async function payment(pg, live=false, refunded=0, time='2026-12-05T12:00:00Z', items=[{quantity:2},{quantity:1}]) {
  const s = (await one(pg,'insert into guest_sessions(token_hash) values($1) returning id',[randomUUID()])).id;
  const order = (await one(pg,`insert into gallery_orders(session_id,items,status,subtotal_cents,discount_cents,total_cents,shipping_cents)
    values($1,$2::jsonb,'paid',11000,1000,10000,1000) returning id`,[s,JSON.stringify(items)])).id;
  await pg.query(`insert into payments(order_id,payment_intent_id,integration_key,livemode,currency,settled_cents,merchandise_cents,shipping_cents,tax_cents,refunded_cents,created_at)
    values($1,$2,'goodcompany',$3,'usd',12000,10000,1000,1000,$4,$5)`,[order,'pi_test_'+order,live,refunded,time]);
  return order;
}
const entry = (order, value='12.345678', basis='estimate', key='supplier_production') => ({
  cost_key:`${key}:${order}`,order_id:order,category:key,amount_cents:value,currency:'usd',livemode:false,
  basis,occurred_at:'2026-12-05T12:00:00Z',evidence:{ source:'local-fixture' },
});

test('operations finance full migration chain, precision, authorization and durable reconciliation',async t => {
  const pg = await boot();
  try {
    const order = await payment(pg);
    const admin = randomUUID(), reader = randomUUID(), operator = randomUUID();
    await pg.query('insert into auth.users values($1),($2),($3)',[admin,reader,operator]);
    await pg.query("insert into operations_admin_roles values($1,'finance'),($2,'reader'),($3,'operator')",[admin,reader,operator]);
    await t.test('subcent estimate is replaced by actual, replay is idempotent and history immutable',async () => {
      const a = entry(order), b = entry(order,'9.000123','actual');
      const id = await rpc(pg,'operations_write_cost',[a,'fixture-estimate','worker']);
      assert.equal(await rpc(pg,'operations_write_cost',[a,'fixture-estimate','worker']),id);
      await rpc(pg,'operations_write_cost',[b,'fixture-actual','worker']);
      await rpc(pg,'operations_write_cost',[a,'fixture-later-estimate','worker']);
      assert.deepEqual(await one(pg,'select amount_cents::text,revision,basis from operations_cost_ledger where id=$1',[id]),
        {amount_cents:'9.000123',revision:2,basis:'actual'});
      assert.equal((await one(pg,'select count(*)::int n from operations_cost_history')).n,2);
      await assert.rejects(rpc(pg,'operations_write_cost',[entry(order,'100','actual'),'fixture-actual','worker']),/idempotency_conflict/);
      await assert.rejects(pg.exec('delete from operations_cost_history'),/immutable/);
      await assert.rejects(rpc(pg,'operations_write_cost',[entry(order,'-1','actual','other'),'negative','worker']),/check constraint/);
      await assert.rejects(rpc(pg,'operations_write_cost',[entry(order,'1','actual','generation'),'duplicate-ai','worker']),/check constraint/);
    });
    await t.test('durable lease rejects overlapping workers and stale commits; empty page wraps cursor',async () => {
      const claim = await rpc(pg,'operations_claim_batch',[false,1]);
      assert.equal(claim.payments.length,1);
      assert.equal(await rpc(pg,'operations_claim_batch',[false,1]),null);
      await assert.rejects(rpc(pg,'operations_commit_batch',[false,randomUUID(),order,[],[],false]),/lease_lost/);
      await rpc(pg,'operations_commit_batch',[false,claim.token,order,[],[{key:'fixture:'+order,order_id:order,code:'fixture-unresolved',active:true}],false]);
      const end = await rpc(pg,'operations_claim_batch',[false,1]); assert.equal(end.payments.length,0);
      await rpc(pg,'operations_commit_batch',[false,end.token,null,[],[],true]);
      assert.equal((await one(pg,'select cycle from operations_sync where not livemode')).cycle,1);
      const expired = await rpc(pg,'operations_claim_batch',[false,1]);
      await pg.exec("update operations_sync set lease_until=now()-interval '1 second' where not livemode");
      await assert.rejects(rpc(pg,'operations_commit_batch',[false,expired.token,order,[],[],false]),/lease_lost/);
      const newLease = await rpc(pg,'operations_claim_batch',[false,1]); assert.notEqual(newLease.token,expired.token);
      await rpc(pg,'operations_commit_batch',[false,newLease.token,order,[],[{key:'fixture:'+order,order_id:order,code:'fixture-unresolved',active:false}],false]);
      assert.equal((await one(pg,'select count(*)::int n from operations_alerts')).n,1);
      assert.equal((await one(pg,'select active from operations_alerts')).active,false);
    });
    await t.test('manual advertising/note/resync audit and database RBAC/idempotency',async () => {
      const request = randomUUID(), input = {amountCents:500,currency:'usd',campaign:'Local campaign',reason:'Fixture receipt',date:'2026-12-05',livemode:false};
      await rpc(pg,'operations_admin_action',[admin,request,'advertising',input]);
      assert.equal((await rpc(pg,'operations_admin_action',[admin,request,'advertising',input])).replayed,true);
      await assert.rejects(rpc(pg,'operations_admin_action',[admin,request,'advertising',{...input,amountCents:501}]),/idempotency_conflict/);
      for (const actor of [reader,operator]) await assert.rejects(rpc(pg,'operations_admin_action',[actor,randomUUID(),'advertising',input]),/forbidden/);
      for (const invalid of [0,1.5,100000001]) await assert.rejects(rpc(pg,'operations_admin_action',[admin,randomUUID(),'advertising',{...input,amountCents:invalid}]),/invalid_advertising/);
      await rpc(pg,'operations_admin_action',[operator,randomUUID(),'note',{orderId:order,note:'Investigate supplier invoice.'}]);
      await rpc(pg,'operations_admin_action',[operator,randomUUID(),'resync',{livemode:false}]);
      assert.equal((await one(pg,'select count(*)::int n from operations_audit')).n,3);
      await assert.rejects(pg.exec("update operations_audit set action='note'"),/immutable/);
    });
    await t.test('all visitor AI authoritative, retry spend not double counted, scope excludes tests from production',async () => {
      const ids = [randomUUID(),randomUUID(),randomUUID()];
      await pg.query("insert into cost_reservations(id,kind,reserved_cost,actual_cost,spent_cost,created_at) values($1,'generation',1,0.125678,0.125678,'2026-12-05'),($2,'validation',0.02,null,0,'2026-12-05'),($3,'commerce',1,1,1,'2026-12-05')",ids);
      await rpc(pg,'operations_admin_action',[admin,randomUUID(),'ai-scope',{reservationId:ids[0],livemode:false,evidence:'Offline fixture provenance'}]);
      await rpc(pg,'operations_admin_action',[admin,randomUUID(),'ai-scope',{reservationId:ids[1],livemode:true,evidence:'Explicit live provenance fixture'}]);
      const period = await rpc(pg,'operations_period',['2026-12-05','2026-12-07',false]);
      assert.equal(Number(period.aiCostCents),12.5678);
      const prod = await rpc(pg,'operations_period',['2026-12-05','2026-12-07',true]);
      assert.equal(Number(prod.aiCostCents),2);
      assert.equal((await one(pg,'select count(*)::int n from operations_ai_costs')).n,2);
    });
    await t.test('refund allocation, tax uncertainty, meaningful metrics, previous comparisons and actual alerts',async () => {
      await payment(pg,false,3000);
      await payment(pg,true,12000);
      const m = await rpc(pg,'operations_dashboard',['2026-12-05','2026-12-07',false]);
      assert.equal(m.current.orders,2); assert.equal(m.current.netRevenueCents,19000);
      assert.equal(m.current.grossMerchandiseCents,22000); assert.equal(m.current.discountCents,2000);
      assert.equal(m.current.totalRefundCents,3000); assert.equal(m.current.taxAllocationUncertainOrders,1);
      assert.equal(m.current.merchandiseRefundCents,2728);
      assert.equal(m.current.netMerchandiseCents,17272);
      assert.equal(m.current.aovCents,8636); assert.equal(m.current.advertisingCents,500);
      assert.equal(m.current.units,6); assert.equal(m.current.averageUnitsPerOrder,3);
      assert.equal(m.current.unclassifiedUnitOrders,0);
      assert.equal(m.current.supplierProductionCents,9.000123);
      assert.equal(m.current.supplierShippingCents,0); assert.equal(m.current.stripeFeeCents,0);
      assert.equal(m.current.printProcessingCents,0); assert.equal(m.current.storageCents,0); assert.equal(m.current.otherExpenseCents,0);
      assert.equal(m.previous.orders,0); assert.equal(m.previous.aovCents,null); assert.equal(m.previous.marginPercent,null);
      assert.equal(m.previous.units,0); assert.equal(m.previous.averageUnitsPerOrder,null);
      assert.equal(m.daily.length,2); assert.equal(m.current.profitIsComplete,false);
      const full = await rpc(pg,'operations_period',['2026-12-05','2026-12-07',true]);
      assert.equal(full.netRevenueCents,0); assert.equal(full.taxLiabilityCents,0);
      assert.equal(full.aovCents,0); assert.equal(full.units,3); assert.equal(full.averageUnitsPerOrder,3);
      await assert.rejects(rpc(pg,'operations_dashboard',['2026-01-01','2026-12-07',false]),/invalid_date_range/);
    });
    await t.test('category totals are additive without counting ads or AI twice and exclude other modes/dates',async () => {
      for (const [category,value] of [['supplier_shipping','700'],['stripe_fee','-40'],['print_processing','2.123456'],['storage','5'],['other','8']]) {
        await rpc(pg,'operations_write_cost',[entry(order,value,'estimate',category),'category:'+category,'worker']);
      }
      await rpc(pg,'operations_write_cost',[{...entry(null,'900','actual','storage'),cost_key:'outside-period',occurred_at:'2026-11-01'},'outside-period','worker']);
      await rpc(pg,'operations_write_cost',[{...entry(null,'800','actual','storage'),cost_key:'live-storage',livemode:true},'live-storage','worker']);
      const m = await rpc(pg,'operations_period',['2026-12-05','2026-12-07',false]);
      assert.equal(m.supplierShippingCents,700); assert.equal(m.stripeFeeCents,-40);
      assert.equal(m.printProcessingCents,2.123456); assert.equal(m.storageCents,5); assert.equal(m.otherExpenseCents,8);
      assert.ok(Math.abs(m.variableCostCents-(9.000123+700-40+2.123456+5+8+m.aiCostCents))<0.000001);
      assert.equal(m.profitBeforeAdsCents-m.profitAfterAdsCents,500);
    });
    await t.test('new AI without provenance stays unknown, even when reservation id matches a production order',async () => {
      const liveOrder = await payment(pg,true);
      await pg.query("insert into cost_reservations(id,kind,reserved_cost,created_at) values($1,'generation',0.5,'2026-12-05')",[liveOrder]);
      assert.equal((await one(pg,'select count(*)::int n from operations_ai_scope where reservation_id=$1',[liveOrder])).n,0);
      for (const live of [false,true]) {
        const m = await rpc(pg,'operations_period',['2026-12-05','2026-12-07',live]);
        assert.equal(m.unclassifiedAiReservations,1); assert.equal(m.unclassifiedAiCostCents,50);
        assert.equal(m.aiCostCents,live ? 2 : 12.5678);
      }
    });
    await t.test('unknown legacy quantities do not fabricate units or a complete average',async () => {
      await payment(pg,false,0,'2026-12-04T12:00:00Z',[]);
      await payment(pg,false,0,'2026-12-04T12:00:00Z',[{quantity:2}]);
      await payment(pg,false,0,'2026-12-04T12:00:00Z',[{quantity:'3'}]);
      await payment(pg,false,0,'2026-12-04T12:00:00Z',{legacy:'not an array'});
      const m = await rpc(pg,'operations_period',['2026-12-04','2026-12-05',false]);
      assert.equal(m.orders,4); assert.equal(m.units,2); assert.equal(m.unclassifiedUnitOrders,3);
      assert.equal(m.averageUnitsPerOrder,null); assert.equal(m.aovCents,10000);
    });
    await t.test('Stripe fee references are globally unique per integration/environment',async () => {
      const fee = { ...entry(order,'348','actual','stripe_fee'),evidence:{integration:'goodcompany',balanceTransactions:[{id:'txn_fixture',feeCents:348,source:'ch_fixture',type:'charge'}]} };
      await rpc(pg,'operations_write_cost',[fee,'fee-fixture','worker']);
      const other = await payment(pg);
      await assert.rejects(rpc(pg,'operations_write_cost',[{...fee,cost_key:'stripe_fee:'+other,order_id:other},'fee-duplicate','worker']),/stripe_duplicate/);
    });
    await t.test('anonymous/authenticated cannot read private finance or execute mutation RPCs',async () => {
      for (const role of ['anon','authenticated']) {
        await pg.exec(`set role ${role}`);
        try {
          await assert.rejects(pg.exec('select * from operations_cost_ledger'),/permission denied/);
          await assert.rejects(rpc(pg,'operations_claim_batch',[false,1]),/permission denied/);
          await assert.rejects(rpc(pg,'operations_admin_action',[admin,randomUUID(),'resync',{livemode:false}]),/permission denied/);
        } finally { await pg.exec('reset role'); }
      }
      await pg.exec('set role service_role');
      try { assert.ok(await rpc(pg,'operations_dashboard',['2026-12-05','2026-12-07',false])); }
      finally { await pg.exec('reset role'); }
    });
  } finally { await pg.close(); }
});