import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { normalizeArteloStatus, orderLifecycle, supplierTrackingConfiguration, verifyArteloWebhook, handleArteloWebhook } from '../supplier-lifecycle.mjs';
import { runSupplierStatusWorkerOnce } from '../supplier-status-worker.mjs';
import { createArteloStatusClient } from '../artelo.mjs';
const orderId='11111111-1111-4111-8111-111111111111',supplierOrderId='22222222-2222-4222-8222-222222222222';
const env={APP_ENV:'production',SUPABASE_ENV:'production',ARTELO_MODE:'live',ARTELO_STATUS_SYNC_ENABLED:'true',ARTELO_API_KEY:'fixture-only',ARTELO_INTEGRATION_ID:'fixture'};
const raw={id:supplierOrderId,orderId,status:'Shipped',productionStatus:'Production Complete',shippingStatus:'In Transit',shipments:[{carrierCode:'USPS',trackingNumber:'fixture-tracking',trackingUrl:'https://tools.usps.com/track?x=fixture'}],customerAddress:{name:'PRIVATE'},details:{secret:'PRIVATE'}};
test('supplier snapshots bind both identities and retain only safe status/tracking fields',()=>{
  const snapshot=normalizeArteloStatus(raw,{orderId,supplierOrderId,integration:'fixture'});
  assert.equal(snapshot.shippingStatus,'In Transit');assert.equal(snapshot.shipments.length,1);assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE|customerAddress|details/);
  assert.throws(()=>normalizeArteloStatus({...raw,orderId:supplierOrderId},{orderId,supplierOrderId,integration:'fixture'}),/identity/);
  assert.equal(normalizeArteloStatus({...raw,shipments:[{trackingNumber:'x',trackingUrl:'javascript:alert(1)'}]},{orderId,supplierOrderId,integration:'fixture'}).shipments[0].trackingUrl,null);
});
test('lifecycle distinguishes unconnected, artwork review, production, shipping, delivery and exceptions',()=>{
  const tracking=supplierTrackingConfiguration({});
  const base={order:{status:'paid'},payment:{status:'paid'},tracking};
  const waiting=orderLifecycle({...base,jobs:[{status:'review'}]});
  assert.equal(waiting.steps[0].state,'complete');assert.equal(waiting.steps[1].state,'current');assert.equal(waiting.steps[6].state,'pending');assert.match(waiting.warnings.join(' '),/setup is incomplete/);
  const shipped=orderLifecycle({...base,fulfillment:{supplier_order_id:supplierOrderId},progress:{snapshot:raw,last_checked_at:new Date().toISOString()}});
  assert.equal(shipped.steps[5].state,'complete');assert.equal(shipped.steps[6].state,'current');
  const delivered=orderLifecycle({...base,fulfillment:{supplier_order_id:supplierOrderId},progress:{snapshot:{...raw,status:'Delivered'}}});assert.equal(delivered.steps[6].state,'complete');
  const issue=orderLifecycle({...base,progress:{snapshot:{status:'PendingFulfillmentAction',productionStatus:'QC Issue'}}});assert.match(issue.warnings.join(' '),/QC Issue/);
  const ignored=orderLifecycle({...base,fulfillment:{supplier_order_id:supplierOrderId},progress:{snapshot:{status:'Ignored'}}});assert.equal(ignored.steps[4].state,'pending');assert.match(ignored.warnings.join(' '),/will not be manufactured/);
  const unknown=orderLifecycle({...base,fulfillment:{supplier_order_id:supplierOrderId},progress:{snapshot:{status:'FutureStatus'}}});assert.equal(unknown.steps[3].state,'pending');assert.match(unknown.warnings.join(' '),/Unrecognized/);
  const label=orderLifecycle({...base,fulfillment:{supplier_order_id:supplierOrderId},progress:{snapshot:{status:'InProduction',shippingStatus:'Shipping Purchased'}}});assert.notEqual(label.steps[5].state,'complete');
});
test('Artelo verifies exact raw bytes and unique event ID; webhook ID refers to supplier order',async()=>{
  const body=Buffer.from(JSON.stringify({orderId:supplierOrderId,status:'Shipped',customerAddress:'PRIVATE'})),secret='fixture-signing-secret';
  const headers={'x-artelo-signature':createHmac('sha256',secret).update(body).digest('hex'),'x-artelo-webhook-id':'fixture-event'};
  assert.equal(verifyArteloWebhook(body,headers,secret).supplierOrderId,supplierOrderId);
  assert.throws(()=>verifyArteloWebhook(Buffer.concat([body,Buffer.from(' ')]),headers,secret),/signature/);
  assert.throws(()=>verifyArteloWebhook(body,{...headers,'x-artelo-webhook-id':''},secret),/event ID/);
  let queued;
  await handleArteloWebhook({method:'POST',headers},{},new URL('https://fixture.test/api/artelo/webhook'),{env:{...env,ARTELO_WEBHOOK_SECRET:secret},client:{rpc:async(name,args)=>{queued={name,args};return{data:null};}},readBody:async()=>body,sendJson:()=>{}});
  assert.equal(queued.name,'supplier_receive_event');assert.equal(queued.args.supplier_id,supplierOrderId);assert.doesNotMatch(JSON.stringify(queued),/PRIVATE|fixture-signing-secret/);
});
test('tracking defaults off and preview/dev cannot make real Artelo calls',async()=>{
  for(const config of [{},{...env,APP_ENV:'development'},{...env,VERCEL_ENV:'preview'},{...env,ARTELO_STATUS_SYNC_ENABLED:'false'}]){
    assert.equal(supplierTrackingConfiguration(config).enabled,false);
    assert.deepEqual(await runSupplierStatusWorkerOnce({env:config,client:new Proxy({}, {get(){throw Error('must not query');}})}),{enabled:false,checked:0,failed:0});
  }
  const calls=[];const client=createArteloStatusClient(env,async(url,init)=>{calls.push({url,init});return Response.json(raw);});
  assert.deepEqual(Object.keys(client),['orderStatus']);await client.orderStatus(supplierOrderId);assert.equal(calls[0].init.method,'GET');assert.equal(calls[0].init.body,undefined);
});
test('worker makes only GET status calls, records curated results and honors Retry-After',async()=>{
  const calls=[];let claims=0;
  const client={rpc:async(name,args)=>{calls.push({name,args});return{data:name==='supplier_claim_status'?(claims++===0?[{orderId,supplierOrderId,token:orderId}]:[]):null};}};
  const supplier={orderStatus:async()=>raw};
  assert.deepEqual(await runSupplierStatusWorkerOnce({client,env,supplier}),{enabled:true,checked:1,failed:0});
  assert.equal(calls[1].args.result.status,'Shipped');assert.doesNotMatch(JSON.stringify(calls),/PRIVATE/);
  claims=0;calls.length=0;
  await runSupplierStatusWorkerOnce({client,env,supplier:{orderStatus:async()=>{throw Object.assign(Error('PRIVATE'),{retryAfter:42});}}});
  assert.equal(calls[1].args.failed,true);assert.equal(calls[1].args.retry_after_seconds,42);assert.doesNotMatch(JSON.stringify(calls),/PRIVATE/);
});