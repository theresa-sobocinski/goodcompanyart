import { readFile } from 'node:fs/promises';
import dotenv from 'dotenv';
import { verifyEnvironment, isDirectExecution, SetupError } from './setup-supabase.mjs';
import { queryCli } from './setup-supabase-cli.mjs';

// Aggregate read-only evidence, never customer data, provider credentials or approval writes.
export const approvalSql = `select
  (select count(*)::int from product_variants) variants,
  (select count(*)::int from artelo_variant_mappings) supplier_mappings,
  (select count(*)::int from commerce_settings where
    production_approved_at<=now() and nullif(btrim(production_approved_by),'') is not null) production_approvals,
  (select count(*)::int from commerce_settings where
    shipping_approved_at<=now() and nullif(btrim(shipping_approved_by),'') is not null
    and jsonb_array_length(shipping_brackets)>0) shipping_approvals,
  (select count(*)::int from commerce_settings where minimum_margin_cents is not null
    and minimum_margin_bps is not null and processor_fee_bps is not null
    and processor_fee_fixed_cents is not null and fraud_reserve_cents is not null
    and generation_cost_per_version_cents is not null and print_preparation_per_unit_cents is not null
    and refund_reserve_cents is not null) complete_cost_assumptions`;

export function readinessReport(env, row) {
  const keys = ['variants', 'supplier_mappings', 'production_approvals', 'shipping_approvals', 'complete_cost_assumptions'];
  if (!row || keys.some(key => !Number.isSafeInteger(row[key]) || row[key] < 0))
    throw new SetupError('Unsupported launch approval response.');
  const gatesClosed = env.STRIPE_ALLOW_LIVE_PAYMENTS !== 'true'
    && env.PRODUCTION_FULFILLMENT_ENABLED !== 'true' && env.FULFILLMENT_MODE !== 'live'
    && env.ARTELO_MODE !== 'live' && !/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY || '');
  let actualRef;
  try { actualRef = /^([a-z0-9]+)\.supabase\.(co|in)$/.exec(new URL(env.SUPABASE_URL).hostname)?.[1]; } catch {}
  const blockers = [];
  if (!gatesClosed) blockers.push('live_gates_not_closed');
  if (!row.variants || row.supplier_mappings < row.variants) blockers.push('supplier_mapping_approval_incomplete');
  if (row.production_approvals !== 1) blockers.push('production_cost_approval_missing');
  if (row.shipping_approvals !== 1) blockers.push('shipping_approval_missing');
  if (row.complete_cost_assumptions !== 1) blockers.push('cost_assumptions_incomplete');
  if (!actualRef || actualRef !== env.SUPABASE_PRODUCTION_PROJECT_REF)
    blockers.push('runtime_not_on_declared_production_database');
  // Neither environment booleans nor empty queues prove these operational approvals.
  blockers.push('physical_samples_and_master_quality_unverified', 'complete_offsite_restore_unverified',
    'worker_heartbeats_and_alert_delivery_unverified', 'live_payment_and_customer_delivery_unverified');
  return { readyForPaidLaunch: false, inspectedEnvironment: 'development', localLiveGatesClosed: gatesClosed,
    approvals: Object.fromEntries(keys.map(key => [key, row[key]])), blockers,
    mappingGeometryAndExpiryValidated: false, hostedProductionSettingsVerified: false, hostedWrites: 0 };
}

export async function main(args = process.argv.slice(2), env, execute = queryCli) {
  if (args.length !== 1 || args[0] !== '--development')
    throw new SetupError('Explicit --development target required; approval writes are not supported.');
  env ||= dotenv.parse(await readFile('.env.local'));
  const ref = verifyEnvironment({ environment: 'development' }, env);
  const result = execute(approvalSql, ref, { readOnly: true });
  if (!Array.isArray(result.rows) || result.rows.length !== 1) throw new SetupError('Unsupported launch approval response.');
  const report = readinessReport(env, result.rows[0]);
  console.log(JSON.stringify(report));
  return report;
}

if (isDirectExecution(import.meta.url)) main().then(() => { process.exitCode = 2; }).catch(() => {
  console.error('Launch readiness inspection failed; private details suppressed.'); process.exitCode = 1;
});