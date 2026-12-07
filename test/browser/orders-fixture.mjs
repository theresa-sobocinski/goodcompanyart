import { installOperationsFixture } from './operations-fixture.mjs';
import { orderLifecycle } from '../../supplier-lifecycle.mjs';
export const fixtureOrderId = '22222222-2222-4222-8222-222222222222';
export async function installOrdersFixture(page,{empty=false,failFirst=false,refundFailure=false,supplierStatus=null}={}) {
  await installOperationsFixture(page); // Fake session only; every admin request is intercepted.
  const mutations = []; let failed = false, refundFailed = false;
  const row = {id:fixtureOrderId,customerName:'Fixture Customer',created_at:'2026-12-05T12:00:00Z',status:'paid',total_cents:12500,settled_amount_cents:12500,payment:{status:'paid'},checkout:{payment_status:'paid',fulfillment_status:'held',shipping_review:true},fulfillment:{status:'held',manual_hold:true}};
  const detail = {order:{...row,items:[{petName:'Milo',size:'12 × 16',frame:'Walnut',quantity:1,linePayableCents:12500,previewUrl:null}],procurement_snapshot:{}},payment:{status:'paid',livemode:false,settled_cents:12500,refunded_cents:0},checkout:{...row.checkout},fulfillment:{...row.fulfillment,shipping_address:{name:'Fixture Customer',street1:'123 Fixture Lane',city:'Test City',state:'CA',zipcode:'90210',country:'US'}},refunds:[],audit:[],reconciliation:'Purchase-time costs are estimates. Verified provider updates settle refunds.'};
  const tracking={configured:false,enabled:false,message:'Artelo is not connected. Orders will not be sent to the supplier.'};
  if(supplierStatus){
    row.checkout.shipping_review=false;row.checkout.fulfillment_status=supplierStatus.toLowerCase();row.fulfillment={status:'submitted',supplier_order_id:'33333333-3333-4333-8333-333333333333',supplier_status:supplierStatus,manual_hold:false};
    detail.checkout={...row.checkout};detail.fulfillment={...detail.fulfillment,...row.fulfillment};
    const snapshot={status:supplierStatus,productionStatus:supplierStatus==='InProduction'?'Printing':'Production Complete',shippingStatus:supplierStatus==='InProduction'?'Shipping Pending':supplierStatus==='Delivered'?'Delivered':'In Transit',shipments:[]};
    tracking.configured=true;tracking.enabled=true;tracking.message='Supplier updates are read in the background.';
    detail.supplierHistory=[{observed_at:'2026-12-05T12:00:00Z',snapshot}];
    detail.shipments=[{carrier:'USPS',tracking_number:'FIXTURE-TRACKING',tracking_url:'https://tools.usps.com/fixture',status:supplierStatus==='Delivered'?'delivered':'shipped'}];
    if(supplierStatus==='InProduction') detail.shipments=[];
    row.lifecycle=orderLifecycle({order:row,payment:row.payment,fulfillment:row.fulfillment,tracking,progress:{snapshot,last_checked_at:new Date().toISOString()}});
  } else row.lifecycle=orderLifecycle({order:row,payment:row.payment,fulfillment:row.fulfillment,tracking,jobs:[{status:'review'}]});
  detail.lifecycle=row.lifecycle;detail.tracking=tracking;
  await page.route('**/api/admin/orders**',async route => {
    const request=route.request(),path=new URL(request.url()).pathname;
    let body;
    if(request.method()==='POST') {
      const input=request.postDataJSON();mutations.push(input);
      if(input.action==='refund' && refundFailure && !refundFailed){refundFailed=true;await route.fulfill({status:503,json:{error:'Refund service unavailable. Reservation retained; retry with the same request ID, amount and reason.'}});return;}
      body=input.action==='refund'?{refundId:'re_fixture',status:'requested',message:'Verified provider update pending.'}:{ok:true};
    } else if(path.endsWith('/webhooks')) body={list:[]};
    else if(path.endsWith(fixtureOrderId)) body=detail;
    else {
      if(failFirst && !failed){failed=true;await route.fulfill({status:503,json:{error:'Orders temporarily unavailable. Please try again.'}});return;}
      body={list:empty?[]:[row],tracking};
    }
    await route.fulfill({status:200,json:body});
  });
  return mutations;
}