import test from 'node:test';
import assert from 'node:assert/strict';
import { createArteloTestOrderClient, arteloDesign } from '../artelo.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { integrationAllowed } from '../environment.mjs';

const env = { APP_ENV: 'development', ARTELO_API_KEY: 'fixture-only', ARTELO_TEST_ORDER_ENABLED: 'true' };
const imageId = '11111111-1111-4111-8111-111111111111';
const approval = { scope: 'one-ignored-noncustomer-boop-api-test', liveProductionApproved: false, physicalQaApproved: false,
  isTestOrder: true, dangerouslySkipDPICheck: false, filename: 'GOODCOMPANY-TEST-BOOP-12x16.pdf', pdfHash: 'a'.repeat(64),
  orderId: 'GC-TEST-BOOP-aaaaaaaaaaaaaaaa', expiresAt: new Date(Date.now()+3600_000).toISOString(),
  sourceOrigin: 'https://fixture.supabase.co', storagePath: 'goodcompany-api-tests/test/GOODCOMPANY-TEST-BOOP-12x16.pdf' };
const url = `${approval.sourceOrigin}/storage/v1/object/sign/artworks/${approval.storagePath}?token=fixture-only`;
const order = { orderId: approval.orderId, createdAt: new Date().toISOString(), currency: 'USD', total: 0,
  isTestOrder: true, dangerouslySkipDPICheck: false, items: [{ quantity: 1, unitPrice: 0,
    productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(imageId,{canvasWidth:3675,canvasHeight:4875})]) }] };

test('test order permission never enables production and rejects unsafe environments/scopes before calls', async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json({ success:true }); };
  for (const settings of [{}, {...env,ARTELO_TEST_ORDER_ENABLED:'false'},...['production','test','preview'].map(APP_ENV=>({...env,APP_ENV})),{...env,VERCEL_ENV:'development'}]) {
    assert.throws(()=>createArteloTestOrderClient(settings,approval,request).authenticate());
  }
  for (const change of [{isTestOrder:false},{dangerouslySkipDPICheck:true},{liveProductionApproved:true},{physicalQaApproved:true},
    {scope:'live'},{revoked:true},{pdfHash:'bad'},{filename:'other.pdf'},{expiresAt:'invalid'},{expiresAt:'2000-01-01'}]) {
    assert.throws(()=>createArteloTestOrderClient(env,{...approval,...change},request).authenticate());
  }
  assert.equal(calls,0); assert.equal(integrationAllowed('fulfillment',env),false);
});

test('only exact PDF upload and one exact ignored test-order request are permitted, never retry writes', async () => {
  const calls=[];
  const client=createArteloTestOrderClient(env,approval,async (url,init)=>{
    calls.push({url,body:init.body?JSON.parse(init.body):null});return Response.json({id:imageId,status:'Success',fileType:'PDF',success:true,width:3675,height:4875});
  });
  await assert.rejects(client.upload(url,'b'.repeat(64)));
  await assert.rejects(client.upload('http://fixture.supabase.co/'+approval.storagePath,approval.pdfHash));
  await assert.rejects(client.upload('https://other.example/'+approval.storagePath,approval.pdfHash));
  assert.equal(calls.length,0);
  await client.upload(url,approval.pdfHash);
  assert.deepEqual(calls[0].body,{imageUrl:url,name:approval.filename});
  await assert.rejects(client.upload(url,approval.pdfHash));
  await assert.rejects(client.submit(order));
  await client.uploadStatus(imageId);
  for (const change of [{isTestOrder:false},{dangerouslySkipDPICheck:true},{total:1},{orderId:'other'},
    {items:[{...order.items[0],quantity:2}]},{items:[{...order.items[0],productInfo:{...order.items[0].productInfo,includeMats:true}}]}]) {
    await assert.rejects(async()=>client.submit({...order,...change}));
  }
  await client.submit(order);
  await assert.rejects(client.submit(order));
  assert.equal(calls.length,3);
  assert.equal(calls[2].body.isTestOrder,true);assert.equal(calls[2].body.dangerouslySkipDPICheck,false);
  assert.equal(calls[2].body.items[0].productInfo.includeMats,false);
});

test('permission is rechecked and ambiguous uploads cannot be blindly repeated', async () => {
  let calls=0;const settings={...env};
  const client=createArteloTestOrderClient(settings,approval,async()=>{calls++;throw new Error('network timeout');});
  await assert.rejects(client.upload(url,approval.pdfHash));
  await assert.rejects(client.upload(url,approval.pdfHash));assert.equal(calls,1);
  settings.ARTELO_TEST_ORDER_ENABLED='false';assert.throws(()=>client.authenticate());
});

test('processed PDF dimensions exceeding tolerance block quote and order even when Artelo reports Success', async () => {
  const calls=[];
  const client=createArteloTestOrderClient(env,approval,async (url,init)=>{
    calls.push(url); return Response.json({id:imageId,status:'Success',fileType:'PDF',width:3677,height:4876});
  });
  await client.upload(url,approval.pdfHash);
  await assert.rejects(client.uploadStatus(imageId), /supplier_processed_dimensions_failed/);
  assert.throws(()=>client.priceCheck(order));
  await assert.rejects(client.submit(order));
  assert.equal(calls.length,2);
});