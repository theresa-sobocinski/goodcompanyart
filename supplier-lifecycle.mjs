import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { appEnvironment, assertSupabaseEnvironment } from './environment.mjs';
import { PhotoError } from './photo-processing.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statuses = new Set(['Received','ImagesProcessing','PendingFulfillmentAction','InProduction','Shipped','Delivered','Canceled','Ignored']);
const text = (value,max=100) => typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value : null;
export function trackingUrl(value) {
  try { const url = new URL(text(value,2048)); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
export function supplierTrackingConfiguration(env=process.env) {
  const configured = Boolean(env.ARTELO_API_KEY && env.ARTELO_INTEGRATION_ID);
  // Read-only tracking is independently enabled, never permission to manufacture.
  const enabled = configured && env.ARTELO_STATUS_SYNC_ENABLED === 'true' && env.APP_ENV === 'production' &&
    appEnvironment(env) === 'production' && env.SUPABASE_ENV === 'production' && env.ARTELO_MODE === 'live';
  return {provider:'Artelo',configured,enabled,live:appEnvironment(env)==='production',
    message:!configured ? 'Artelo is not connected. Orders will not be sent to the supplier.' : !enabled ? 'Supplier status sync is disabled. No live supplier updates are being read.' : 'Supplier updates are read in the background. Manufacturing has separate approval gates.'};
}
export function normalizeArteloStatus(raw,{orderId,supplierOrderId,integration}) {
  if (!uuid.test(orderId) || !uuid.test(supplierOrderId) || raw?.id !== supplierOrderId || raw?.orderId !== orderId || !text(integration,200)) throw new Error('supplier_identity_mismatch');
  if (!text(raw.status) || !Array.isArray(raw.shipments) || raw.shipments.length > 100) throw new Error('supplier_status_invalid');
  const shipments = raw.shipments.map(shipment => {
    const carrier = text(shipment.carrierCode), trackingNumber = text(shipment.trackingNumber,255);
    if (!trackingNumber) throw new Error('supplier_tracking_invalid');
    return {key:createHash('sha256').update(JSON.stringify([supplierOrderId,carrier,trackingNumber])).digest('hex'),carrier,trackingNumber,trackingUrl:trackingUrl(shipment.trackingUrl)};
  });
  return {status:raw.status,productionStatus:text(raw.productionStatus),shippingStatus:text(raw.shippingStatus),unknownStatus:!statuses.has(raw.status),shipments};
}
export function orderLifecycle({payment,order,fulfillment,jobs=[],progress=null,tracking}) {
  const paid = ['paid','partially_refunded','disputed','refunded'].includes(payment?.status) || (!payment && order?.status === 'paid');
  const snapshot = progress?.snapshot || {}, status = snapshot.status || fulfillment?.supplier_status;
  const sent = Boolean(fulfillment?.supplier_order_id);
  const received = sent && ['Received','ImagesProcessing','PendingFulfillmentAction','InProduction','Shipped','Delivered'].includes(status);
  const production = status === 'InProduction' || ['Shipped','Delivered'].includes(status);
  const shipped = ['Shipped','Delivered'].includes(status), delivered = status === 'Delivered';
  const ready = jobs.length > 0 && jobs.every(job => job.status === 'ready');
  const completed = [paid,ready || received,sent,received,production,shipped,delivered];
  const labels = ['Payment confirmed','Artwork approved','Sent to Artelo','Supplier accepted','In production','Shipped','Delivered'];
  const firstPending = completed.findIndex(value => !value);
  const steps = labels.map((label,index) => ({label,state:completed[index] ? 'complete' : index === firstPending ? 'current' : 'pending'}));
  const warnings = [];
  if (!tracking?.configured) warnings.push('Supplier setup is incomplete. No automatic manufacturing is enabled.');
  if (fulfillment?.manual_hold || fulfillment?.status === 'held') warnings.push('Order is on hold. Review the reason before release.');
  if (jobs.some(job => ['review','held','failed'].includes(job.status))) warnings.push('Artwork requires review before it can be sent to the printer.');
  if (status === 'PendingFulfillmentAction') warnings.push('Artelo needs an action before production can proceed.');
  if (['QC Issue','Frame Production Delay','Needs Address Review','Missing Designs','Pending Approval','Customer Unpaid'].includes(snapshot.productionStatus)) warnings.push('Supplier issue: '+snapshot.productionStatus+'.');
  if (['Delivery Issue','Shipment Error'].includes(snapshot.shippingStatus)) warnings.push('Shipping issue: '+snapshot.shippingStatus+'.');
  if (status && !statuses.has(status)) warnings.push('Unrecognized supplier status: '+status+'. Review it rather than assuming production or delivery.');
  if (tracking?.configured && !tracking.enabled) warnings.push('Supplier status sync is disabled. Displayed supplier updates may be out of date.');
  if (['Canceled','Ignored'].includes(status)) warnings.push(status === 'Ignored' ? 'Artelo is ignoring this order; it will not be manufactured (including test orders).' : 'Artelo canceled this order. A customer refund is a separate action.');
  if (progress?.last_error) warnings.push('The last supplier check failed. The status below may be out of date.');
  if (payment?.status === 'refunded') warnings.push('Payment was refunded. Supplier cancellation and customer refunds are separate operations.');
  if (payment?.status === 'disputed') warnings.push('Payment is disputed. Review it before any new supplier submission.');
  return {steps,warnings,status:status || (paid ? 'Awaiting artwork / supplier setup' : 'Awaiting payment'),productionStatus:snapshot.productionStatus || null,shippingStatus:snapshot.shippingStatus || null,
    lastCheckedAt:progress?.last_checked_at || null,stale:Boolean(sent && (!progress?.last_checked_at || !Number.isFinite(Date.parse(progress.last_checked_at)) || Date.now()-Date.parse(progress.last_checked_at)>(['Delivered','Canceled','Ignored'].includes(status)?26:1)*3600_000)),
    note:'Steps reflect recorded evidence; earlier steps may be inferred from a later supplier state. History times show when we observed an update, not the exact production or delivery time.'};
}
export function verifyArteloWebhook(raw,headers,secret) {
  if (!secret) throw new PhotoError('Supplier webhooks are not configured.',503);
  const signature = headers['x-artelo-signature'];
  if (typeof signature !== 'string' || !/^[a-fA-F0-9]{64}$/.test(signature)) throw new PhotoError('Invalid supplier signature.',400);
  const expected = createHmac('sha256',secret).update(raw).digest(), received = Buffer.from(signature,'hex');
  if (!timingSafeEqual(expected,received)) throw new PhotoError('Invalid supplier signature.',400);
  const eventId = text(headers['x-artelo-webhook-id'],255);
  if (!eventId) throw new PhotoError('Supplier event ID is required.',400);
  let event; try { event = JSON.parse(raw.toString('utf8')); } catch { throw new PhotoError('Invalid supplier event.',400); }
  if (!uuid.test(event?.orderId) || !statuses.has(event?.status)) throw new PhotoError('Invalid supplier event.',400);
  // The webhook's orderId is Artelo's ID, NOT companion piece's order reference.
  return {eventId,supplierOrderId:event.orderId,status:event.status,hash:createHash('sha256').update(raw).digest('hex')};
}
export async function handleArteloWebhook(request,response,url,{client,env=process.env,readBody,sendJson}) {
  if (url.pathname !== '/api/artelo/webhook') return false;
  if (request.method !== 'POST') throw new PhotoError('Method not allowed.',405);
  const config = supplierTrackingConfiguration(env);
  if (!config.enabled || !client || !env.ARTELO_WEBHOOK_SECRET) throw new PhotoError('Supplier webhooks are disabled.',503);
  assertSupabaseEnvironment(env);
  const event = verifyArteloWebhook(Buffer.from(await readBody(request,64*1024)),request.headers,env.ARTELO_WEBHOOK_SECRET);
  const result = await client.rpc('supplier_receive_event',{integration:env.ARTELO_INTEGRATION_ID,live:config.live,event_id:event.eventId,supplier_id:event.supplierOrderId,event_status:event.status,body_hash:event.hash});
  if (result.error) throw new PhotoError('Supplier event could not be queued. Retry the same event.',503);
  sendJson(response,200,{received:true}); return true;
}