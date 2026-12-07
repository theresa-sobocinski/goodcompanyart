import { db, UUID, rateLimit, checked } from './gallery.mjs';
import { printAdminUser } from './print-admin.mjs';
import { PhotoError } from './photo-processing.mjs';
import { operationsRpc, operationsMode, operationsDateRange } from './operations-finance.mjs';

const BASE = '/api/admin/operations';
function orderSearchParams(params) {
  const text = (names, max) => {
    const value = names.map(name => params.get(name)).find(value => value !== null) || '';
    if (value.length > max || /[\x00-\x1f\x7f]/.test(value)) throw new PhotoError('Invalid order search filters.', 400);
    return value.trim();
  };
  const offset = text(['offset', 'page_offset'], 6) || '0';
  if (!/^\d+$/.test(offset) || Number(offset) > 100000) throw new PhotoError('Invalid order search offset.', 400);
  const date = (name, boundary) => {
    const value = text([name + '_at', name], 40);
    if (!value) return null;
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value)) throw new PhotoError('Invalid order search dates.', 400);
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value.slice(0, 10)) throw new PhotoError('Invalid order search dates.', 400);
    if (value.length === 10 && boundary === 'end') parsed.setUTCDate(parsed.getUTCDate() + 1);
    return parsed.toISOString();
  };
  const start_at = date('start', 'start'), end_at = date('end', 'end');
  if (start_at && end_at && start_at >= end_at) throw new PhotoError('Invalid order search dates.', 400);
  return { search_text: text(['q', 'search', 'search_text'], 200),
    payment_filter: text(['payment', 'payment_filter'], 80), fulfillment_filter: text(['fulfillment', 'fulfillment_filter'], 80),
    style_filter: text(['style', 'style_filter'], 80), size_filter: text(['size', 'size_filter'], 80),
    bundle_filter: text(['bundle', 'bundle_filter'], 80), start_at, end_at, page_offset: Number(offset) };
}
export async function handleOperationsAdmin(request, response, url, {
  readBody, sendJson, stripe, client = db, env = process.env, limit = rateLimit,
}) {
  if (url.pathname !== BASE && !url.pathname.startsWith(BASE + '/')) return false;
  // stripe is deliberately unused here: dashboard and resync actions make no
  // live calls. A trusted background scheduler owns reconcileOperations().
  void stripe;
  const actor = await printAdminUser(client, request.headers.authorization,
    env.OPERATIONS_ADMIN_USER_IDS || env.COMMERCE_ADMIN_USER_IDS || env.PRINT_ADMIN_USER_IDS);
  const roleResult = await client.from('operations_admin_roles').select('role').eq('user_id', actor).maybeSingle();
  if (roleResult.error && ['PGRST205', '42P01'].includes(roleResult.error.code)) {
    throw new PhotoError('The operations database setup is incomplete. Verify and apply the reviewed development database migrations first.', 503);
  }
  const role = checked(roleResult)?.role;
  if (!['reader', 'operator', 'finance'].includes(role)) throw new PhotoError('Operations role required.', 403);
  await limit(`operations-admin:${actor}`, 30, 60);
  response.setHeader('Cache-Control', 'private, no-store');
  const live = operationsMode(env);
  if (request.method === 'GET') {
    if (url.pathname === BASE || url.pathname === BASE + '/overview') {
      let range;
      try { range = operationsDateRange(url.searchParams); } catch { throw new PhotoError('Choose a valid UTC date range of at most 93 days.', 400); }
      sendJson(response, 200, { ...await operationsRpc(client, 'operations_dashboard', { ...range, live }), role, range });
    } else if (url.pathname === BASE + '/orders/search' || (url.pathname === BASE + '/orders' && url.search)) {
      const filters = orderSearchParams(url.searchParams);
      try { sendJson(response, 200, await operationsRpc(client, 'operations_search_orders', { ...filters, live })); }
      catch { throw new PhotoError('Order search unavailable.', 503); }
    } else if (url.pathname === BASE + '/orders') {
      const list = checked(await client.from('operations_order_finance').select('*').eq('livemode', live)
        .order('created_at', { ascending: false }).limit(100));
      sendJson(response, 200, { list, truncatedAt: 100 });
    } else if (url.pathname === BASE + '/costs') {
      const list = checked(await client.from('operations_cost_ledger').select('id,cost_key,order_id,category,amount_cents,currency,basis,occurred_at,evidence,revision')
        .eq('livemode', live).order('occurred_at', { ascending: false }).limit(100));
      sendJson(response, 200, { list, truncatedAt: 100, ai: 'AI costs are aggregated directly from cost_reservations, never duplicated here.' });
    } else if (url.pathname.startsWith(BASE + '/orders/')) {
      const id = url.pathname.slice((BASE + '/orders/').length);
      if (!UUID.test(id)) throw new PhotoError('Order not found.', 404);
      const order = checked(await client.from('operations_order_finance').select('*').eq('order_id', id).eq('livemode', live).maybeSingle());
      if (!order) throw new PhotoError('Order not found in this environment.', 404);
      const [costs, notes] = await Promise.all([
        client.from('operations_cost_ledger').select('id,category,amount_cents,currency,basis,evidence,revision,updated_at').eq('order_id', id).eq('livemode', live).limit(100).then(checked),
        client.from('operations_audit').select('actor,request_id,payload,created_at').eq('action', 'note').eq('payload->>orderId', id).order('created_at', { ascending: false }).limit(100).then(checked),
      ]);
      sendJson(response, 200, { order, costs, notes, orderDesk: '/admin/orders', cancellationSupported: false });
    } else throw new PhotoError('Operations route not found.', 404);
    return true;
  }
  if (request.method !== 'POST') throw new PhotoError('Method not allowed.', 405);
  let origin;
  try { const app = new URL(env.APP_URL); if (!['http:', 'https:'].includes(app.protocol) || app.username || app.password) throw new Error(); origin = app.origin; }
  catch { throw new PhotoError('Application origin is not configured.', 503); }
  if (!request.headers.origin || request.headers.origin !== origin) throw new PhotoError('Same-origin administration request required.', 403);
  if (role === 'reader') throw new PhotoError('Operations mutation permission required.', 403);
  let input;
  try { input = JSON.parse(await readBody(request)); } catch { throw new PhotoError('Invalid operations action.', 400); }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !UUID.test(input.requestId || '')) throw new PhotoError('A UUID request ID is required.', 400);
  const action = url.pathname.slice(BASE.length + 1);
  let payload;
  if (action === 'advertising') {
    if (role !== 'finance') throw new PhotoError('Finance role required.', 403);
    if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 1 || input.amountCents > 100000000 || input.currency !== 'usd' ||
      typeof input.campaign !== 'string' || !input.campaign.trim() || input.campaign.length > 120 || /[\x00-\x1f\x7f]/.test(input.campaign) ||
      typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 1000) throw new PhotoError('Enter integer cents (1–100,000,000), USD, campaign and justification.', 400);
    try { operationsDateRange(new URLSearchParams({ start: input.date, end: input.date })); } catch { throw new PhotoError('Choose a valid past or current UTC date.', 400); }
    payload = { amountCents: input.amountCents, currency: 'usd', campaign: input.campaign.trim(), reason: input.reason.trim(), date: input.date, livemode: live };
  } else if (action === 'note') {
    if (!UUID.test(input.orderId || '') || typeof input.note !== 'string' || !input.note.trim() || input.note.length > 1000) throw new PhotoError('An order ID and note (up to 1,000 characters) are required.', 400);
    const payment = checked(await client.from('payments').select('livemode').eq('order_id', input.orderId).maybeSingle());
    if (!payment || payment.livemode !== live) throw new PhotoError('Order not found in this environment.', 404);
    payload = { orderId: input.orderId, note: input.note.trim() };
  } else if (action === 'resync') payload = { livemode: live };
  else throw new PhotoError('Operations action not found.', 404);
  try {
    sendJson(response, 200, await operationsRpc(client, 'operations_admin_action', { admin_actor: actor,
      request_uuid: input.requestId, action_name: action, input: payload }));
  } catch (error) {
    throw new PhotoError(error.message === 'operations_idempotency_conflict' ? 'Request ID conflicts with the original action.' : 'Operations action unavailable.',
      error.message === 'operations_idempotency_conflict' ? 409 : 503);
  }
  return true;
}