import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalSql, readinessReport, main } from '../scripts/check-launch-readiness.mjs';

const env = { SUPABASE_URL: 'https://developmentref.supabase.co', SUPABASE_PRODUCTION_PROJECT_REF: 'productionref',
  STRIPE_SECRET_KEY: 'sk_test_synthetic', STRIPE_ALLOW_LIVE_PAYMENTS: 'false' };
const row = { variants: 24, supplier_mappings: 0, production_approvals: 0, shipping_approvals: 0, complete_cost_assumptions: 0 };

test('launch inspection distinguishes healthy runtime from missing business approvals', () => {
  const r = readinessReport(env, row);
  assert.equal(r.readyForPaidLaunch, false); assert.equal(r.localLiveGatesClosed, true);
  assert.ok(r.blockers.includes('shipping_approval_missing'));
  assert.ok(r.blockers.includes('runtime_not_on_declared_production_database'));
  assert.equal(r.hostedWrites, 0);
  assert.doesNotMatch(approvalSql, /\b(insert|update|delete|alter|grant|request_payload|decrypted_secrets)\b/i);
  assert.doesNotMatch(JSON.stringify(r), /sk_test_synthetic/);
});
test('SQL approval counts and environment declarations cannot fabricate physical or operational certification', () => {
  const r = readinessReport({ ...env, SUPABASE_URL: 'https://productionref.supabase.co', ARTELO_PHYSICAL_QA_APPROVED: 'true' },
    { ...row, supplier_mappings: 24, production_approvals: 1, shipping_approvals: 1, complete_cost_assumptions: 1 });
  assert.equal(r.readyForPaidLaunch, false);
  assert.ok(r.blockers.includes('physical_samples_and_master_quality_unverified'));
  assert.ok(r.blockers.includes('worker_heartbeats_and_alert_delivery_unverified'));
});
test('launch inspection reports unsafe live gates and rejects incomplete evidence', () => {
  for (const values of [{ STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }, { STRIPE_SECRET_KEY: 'rk_live_synthetic' },
    { PRODUCTION_FULFILLMENT_ENABLED: 'true' }, { FULFILLMENT_MODE: 'live' }, { ARTELO_MODE: 'live' }])
    assert.equal(readinessReport({ ...env, ...values }, row).localLiveGatesClosed, false);
  for (const value of [null, {}, { ...row, variants: -1 }, { ...row, variants: '24' }])
    assert.throws(() => readinessReport(env, value));
});
test('launch inspection refuses implicit/production/write targets before executing', async () => {
  for (const args of [[], ['--production'], ['--development', '--approve']])
    await assert.rejects(main(args, {}, () => assert.fail('No query expected')));
});