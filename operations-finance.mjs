import { createHash } from 'node:crypto';
import { assertStripeReady, appEnvironment, integrationAllowed } from './environment.mjs';

// Inject existing database/SDK/supplier clients. This module never constructs a
// provider client, submits fulfillment, settles payments, or requests refunds.
export async function operationsRpc(client, name, args) {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new Error(/operations_(lease_lost|idempotency_conflict|forbidden)/.exec(error.message || '')?.[0] || 'operations_database_unavailable');
  return data;
}
const result = ({ data, error }) => { if (error) throw new Error('operations_database_unavailable'); return data; };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identity = object => typeof object === 'string' ? object : object?.id;
const amount = value => {
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n) || Math.abs(n) > 100000000) throw new Error('financial_amount_invalid');
  return n;
};
export function operationsMode(env) { return appEnvironment(env) === 'production'; }

export function costRevision(payment, category, value, basis, evidence) {
  const entry = { cost_key: `${category}:${payment.order_id}`, order_id: payment.order_id, category,
    amount_cents: amount(value).toFixed(6), currency: payment.currency, livemode: payment.livemode,
    basis, occurred_at: payment.created_at, evidence };
  return { entry, event_key: `${category}:${hash(entry)}` };
}

function referencePath(object, path) {
  if (typeof path !== 'string' || !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/.test(path) || path.length > 200) throw new Error('artelo_mapping_unverified');
  return path.split('.').reduce((o, key) => Object.hasOwn(o || {}, key) ? o[key] : undefined, object);
}
export function verifiedArteloMapping(raw) {
  let mapping;
  try { mapping = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { throw new Error('artelo_mapping_unverified'); }
  if (!mapping || !/^[a-f0-9]{64}$/.test(mapping.evidenceSha256 || '') ||
    typeof mapping.verifiedBy !== 'string' || !mapping.verifiedBy.trim() || mapping.verifiedBy.length > 120 ||
    !/^https:\/\//.test(mapping.documentationUrl || '') || mapping.disjointExpenses !== true ||
    mapping.excludesTax !== true || mapping.actualNotRetailPrice !== true) throw new Error('artelo_mapping_unverified');
  for (const key of ['orderIdPath', 'testOrderPath', 'currencyPath']) referencePath({}, mapping[key]);
  for (const key of ['production', 'shipping']) {
    if (!['cents', 'usd'].includes(mapping[key]?.unit)) throw new Error('artelo_mapping_unverified');
    referencePath({}, mapping[key].path);
  }
  return mapping;
}
export function parseArteloFinance(object, mapping, supplierId, live) {
  mapping = verifiedArteloMapping(mapping);
  // Every semantic field is explicitly mapped, including the test flag. Unknown
  // values fail closed. No guesses about total/price/shippingAmount field names.
  if (object?.mock || referencePath(object, mapping.orderIdPath) !== supplierId ||
    referencePath(object, mapping.testOrderPath) !== !live || referencePath(object, mapping.currencyPath) !== 'usd') {
    throw new Error('artelo_finance_binding_mismatch');
  }
  const read = spec => {
    const n = amount(referencePath(object, spec.path)) * (spec.unit === 'usd' ? 100 : 1);
    if (n < 0 || n > 100000000) throw new Error('artelo_finance_amount_invalid');
    return n;
  };
  return { productionCents: read(mapping.production), shippingCents: read(mapping.shipping),
    evidence: { supplierOrderId: supplierId, mappingEvidenceSha256: mapping.evidenceSha256,
      documentationUrl: mapping.documentationUrl, verifiedBy: mapping.verifiedBy } };
}

export async function retrieveStripeFees(stripe, payment, refunds, env) {
  assertStripeReady(env);
  const live = /^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || '');
  if (payment.livemode !== live || payment.livemode !== operationsMode(env) ||
    payment.integration_key !== (env.STRIPE_INTEGRATION_KEY || 'goodcompany') || payment.currency !== 'usd') {
    throw new Error('stripe_finance_environment_mismatch');
  }
  const intent = await stripe.paymentIntents.retrieve(payment.payment_intent_id, { expand: ['latest_charge.balance_transaction'] });
  if (intent?.id !== payment.payment_intent_id || intent.livemode !== live || intent.currency !== payment.currency ||
    intent.status !== 'succeeded' || intent.amount_received !== payment.settled_cents) throw new Error('stripe_payment_binding_mismatch');
  let charge = intent.latest_charge;
  if (typeof charge === 'string') charge = await stripe.charges.retrieve(charge, { expand: ['balance_transaction'] });
  if (!/^ch_[A-Za-z0-9_]+$/.test(charge?.id || '') || identity(charge.payment_intent) !== intent.id ||
    charge.livemode !== live || charge.currency !== payment.currency || !charge.paid || !charge.captured ||
    charge.amount !== payment.settled_cents) throw new Error('stripe_charge_binding_mismatch');
  const transactions = new Map();
  async function readTransaction(reference, source, type) {
    if (!/^txn_[A-Za-z0-9_]+$/.test(identity(reference) || '')) throw new Error('stripe_balance_transaction_pending');
    const transaction = await stripe.balanceTransactions.retrieve(identity(reference));
    if (transaction.id !== identity(reference) || identity(transaction.source) !== source || transaction.type !== type ||
      transaction.currency !== payment.currency || !Number.isSafeInteger(transaction.fee) ||
      (Object.hasOwn(transaction, 'livemode') && transaction.livemode !== live)) throw new Error('stripe_balance_transaction_mismatch');
    if (transactions.has(transaction.id)) throw new Error('stripe_balance_transaction_duplicate');
    transactions.set(transaction.id, { id: transaction.id, feeCents: transaction.fee, source, type });
  }
  await readTransaction(charge.balance_transaction, charge.id, 'charge');
  const successful = refunds.filter(row => row.status === 'succeeded');
  if (successful.reduce((sum, r) => sum + r.amount_cents, 0) !== payment.refunded_cents) throw new Error('stripe_refund_cache_incomplete');
  for (const row of successful) {
    if (!/^re_[A-Za-z0-9_]+$/.test(row.external_id || '')) throw new Error('stripe_refund_cache_incomplete');
    const refund = await stripe.refunds.retrieve(row.external_id);
    if (refund.id !== row.external_id || refund.livemode !== live || refund.currency !== payment.currency ||
      identity(refund.payment_intent) !== intent.id || identity(refund.charge) !== charge.id || refund.status !== 'succeeded' ||
      refund.amount !== row.amount_cents) throw new Error('stripe_refund_binding_mismatch');
    // A successful refund can have no balance transaction yet. Keep the prior
    // estimate/actual and alert, rather than inventing a free processor reversal.
    await readTransaction(refund.balance_transaction, refund.id, 'refund');
  }
  const refs = [...transactions.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { feeCents: refs.reduce((sum, t) => sum + t.feeCents, 0),
    evidence: { integration: payment.integration_key, balanceTransactions: refs } };
}

// One bounded sweep page; scheduler calls again. Empty final page resets the
// durable cursor for a fresh cycle (settled orders/refunds change over time).
export async function reconcileOperations({ client, stripe, artelo, env = process.env, limit = 20 }) {
  if (!client) throw new Error('operations_client_required');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('operations_batch_invalid');
  const live = operationsMode(env);
  const batch = await operationsRpc(client, 'operations_claim_batch', { live, batch_limit: limit });
  if (!batch) return { busy: true, processed: 0 };
  if (!Array.isArray(batch.payments) || batch.payments.length > limit) throw new Error('operations_batch_invalid');
  const entries = [], alerts = [];
  const alert = (payment, code, active) => alerts.push({ key: `${code}:${payment.order_id}`,
    order_id: payment.order_id, code, active });
  for (const payment of batch.payments) {
    const [checkout, fulfillment, jobs, refunds] = await Promise.all([
      client.from('checkout_sessions').select('commerce_cost_snapshot').eq('order_id', payment.order_id).maybeSingle().then(result),
      client.from('print_fulfillments').select('supplier_order_id,supplier_integration,livemode').eq('order_id', payment.order_id).maybeSingle().then(result),
      client.from('print_preparation_jobs').select('id,status,processing_cost,processing_cost_cents,cost_currency,reused_print').eq('order_id', payment.order_id).limit(101).then(result),
      client.from('refunds').select('external_id,status,amount_cents').eq('order_id', payment.order_id).limit(101).then(result),
    ]);
    const snapshot = checkout?.commerce_cost_snapshot;
    if (snapshot?.currency === 'usd') {
      for (const [category, field] of [['supplier_production', 'productionCostCents'], ['supplier_shipping', 'supplierShippingCostCents'],
        ['stripe_fee', 'processorFeeCents'], ['print_processing', 'printPreparationCostCents']]) {
        if (snapshot[field] != null) entries.push(costRevision(payment, category, snapshot[field], 'estimate', { source: 'checkout_snapshot', field }));
      }
    }
    alert(payment, 'checkout-costs-missing', !snapshot || snapshot.currency !== 'usd');
    // Legacy runtime processing_cost is an estimate in dollars, not a supplier
    // bill. NULL must not become zero; reused_print=true is genuinely no new render.
    const finiteJobs = jobs.length > 0 && jobs.length <= 100 && jobs.every(j => j.reused_print === true ||
      (j.processing_cost != null && Number.isFinite(Number(j.processing_cost))));
    if (finiteJobs) entries.push(costRevision(payment, 'print_processing', jobs.reduce((sum, j) => sum +
      (j.reused_print ? 0 : Number(j.processing_cost) * 100), 0), 'estimate', { source: 'print_preparation_jobs_runtime', jobs: jobs.map(j => j.id).sort() }));
    alert(payment, 'print-processing-costs-incomplete', !finiteJobs);
    try {
      if (refunds.length > 100) throw new Error('stripe_refund_batch_unbounded');
      const fees = await retrieveStripeFees(stripe, payment, refunds, env);
      entries.push(costRevision(payment, 'stripe_fee', fees.feeCents, 'actual', fees.evidence));
      alert(payment, 'stripe-fees-unresolved', false);
    } catch { alert(payment, 'stripe-fees-unresolved', true); }
    try {
      const mapping = verifiedArteloMapping(env.OPERATIONS_ARTELO_FINANCE_MAPPING);
      if (!integrationAllowed('artelo', env) || !artelo || artelo.mock || !fulfillment?.supplier_order_id ||
        fulfillment.livemode !== live || fulfillment.supplier_integration !== env.ARTELO_INTEGRATION_ID || !env.ARTELO_INTEGRATION_ID) {
        throw new Error('artelo_finance_environment_mismatch');
      }
      const financial = parseArteloFinance(await artelo.orderStatus(fulfillment.supplier_order_id), mapping, fulfillment.supplier_order_id, live);
      entries.push(costRevision(payment, 'supplier_production', financial.productionCents, 'actual', financial.evidence),
        costRevision(payment, 'supplier_shipping', financial.shippingCents, 'actual', financial.evidence));
      alert(payment, 'artelo-finance-unverified', false);
    } catch { alert(payment, 'artelo-finance-unverified', true); }
  }
  await operationsRpc(client, 'operations_commit_batch', { live, token: batch.token,
    next_cursor: batch.payments.at(-1)?.order_id || null, entries, alerts, complete: batch.payments.length === 0 });
  return { busy: false, processed: batch.payments.length, complete: batch.payments.length === 0 };
}

export function operationsDateRange(searchParams, now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const parse = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('invalid_date_range');
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) throw new Error('invalid_date_range');
    return date;
  };
  const start = searchParams.has('start') ? parse(searchParams.get('start')) : new Date(+today - 29 * 86400000);
  const last = searchParams.has('end') ? parse(searchParams.get('end')) : today;
  const end = new Date(+last + 86400000);
  if (end <= start || end - start > 93 * 86400000 || last > today || start.getUTCFullYear() < 2000) throw new Error('invalid_date_range');
  return { start_at: start.toISOString(), end_at: end.toISOString() };
}