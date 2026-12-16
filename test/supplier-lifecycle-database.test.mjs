import test from 'node:test';import assert from 'node:assert/strict';
import { readFile,readdir } from 'node:fs/promises';import {randomUUID,createHash} from 'node:crypto';import {PGlite} from '@electric-sql/pglite';
const directory=new URL('../supabase/migrations/',import.meta.url);
test('supplier migration: durable hints, leases, tracking, history, isolation and delivery replay protection',async()=>{
  const pg=new PGlite();
  try{
    await pg.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,updated_at timestamptz,unique(bucket_id,name));`);
    for(const name of (await readdir(directory)).filter(n=>n.endsWith('.sql')).sort())await pg.exec((await readFile(new URL(name,directory),'utf8')).replace('create extension if not exists pgcrypto;',''));
    const one=async(sql,args=[]) => (await pg.query(sql,args)).rows[0];
    const session=(await one('insert into guest_sessions(token_hash) values($1) returning id',[randomUUID()])).id;
    const order=(await one("insert into gallery_orders(session_id,items,status,subtotal_cents,discount_cents,total_cents,shipping_cents) values($1,'[]','paid',1000,0,1000,0) returning id",[session])).id;
    const supplier=randomUUID();await pg.query("insert into print_fulfillments(order_id,livemode,supplier_order_id,supplier_integration,status) values($1,false,$2,'fixture','submitted')",[order,supplier]);
    const receive=(id,hash='a'.repeat(64))=>pg.query("select supplier_receive_event('fixture',false,$1,$2,'Shipped',$3)",[id,supplier,hash]);
    await receive('event');await receive('event');assert.equal((await one('select count(*)::int n from webhook_events')).n,1);
    await assert.rejects(receive('event','b'.repeat(64)),/hash_conflict/);
    await assert.rejects(pg.query("select supplier_receive_event('other',false,'x',$1,'Shipped',$2)",[supplier,'a'.repeat(64)]),/binding_not_found/);
    const claim=async()=> (await one("select supplier_claim_status('fixture',false,1) data")).data;
    const [job]=await claim();assert.equal((await claim()).length,0);
    const key=createHash('sha256').update('fixture-package').digest('hex');
    const secondKey=createHash('sha256').update('fixture-second-package').digest('hex');
    const snapshot={status:'Shipped',productionStatus:'Production Complete',shippingStatus:'In Transit',shipments:[
      {key,carrier:'USPS',trackingNumber:'fixture',trackingUrl:'https://tools.usps.com/fixture'},
      {key:secondKey,carrier:'UPS',trackingNumber:'fixture-second',trackingUrl:'https://www.ups.com/fixture'},
    ]};
    const finish=(token,value)=>pg.query("select supplier_finish_status($1,$2,'fixture',false,clock_timestamp(),$3,false)",[order,token,JSON.stringify(value)]);
    await assert.rejects(finish(randomUUID(),snapshot),/lease_lost/);
    await receive('event-during-poll');await finish(job.token,snapshot);
    assert.equal((await one('select status from shipments')).status,'shipped');assert.equal((await one('select supplier_status from print_fulfillments')).supplier_status,'Shipped');
    assert.equal((await one('select count(*)::int n from shipments')).n,2,'Both packages persist independently');
    assert.equal((await one('select count(*)::int n from supplier_status_history')).n,1);
    const [again]=await claim();assert.ok(again,'Webhook arriving during poll schedules another read');await finish(again.token,{...snapshot,status:'Delivered',shippingStatus:'Delivered',shipments:[]});
    assert.equal((await one('select status from shipments')).status,'delivered');
    await pg.exec('update supplier_order_progress set next_poll_at=now()');const [late]=await claim();await finish(late.token,snapshot);
    assert.equal((await one('select supplier_status from print_fulfillments')).supplier_status,'Delivered');assert.equal((await one('select count(*)::int n from shipments')).n,2);
    assert.equal((await one("select count(*)::int n from shipments where status='delivered'")).n,2,'Omitted packages retain delivery and are not duplicated on replay');
    await pg.exec('update supplier_order_progress set next_poll_at=now()');const [rebound]=await claim();
    await pg.query('update print_fulfillments set supplier_order_id=$1 where order_id=$2',[randomUUID(),order]);
    await assert.rejects(finish(rebound.token,snapshot),/binding_mismatch/);
    await assert.rejects(pg.exec('delete from supplier_status_history'),/immutable/);
    await pg.exec('set role anon');await assert.rejects(pg.exec('select * from supplier_order_progress'),/permission denied/);await pg.exec('reset role');
  }finally{await pg.close();}
});