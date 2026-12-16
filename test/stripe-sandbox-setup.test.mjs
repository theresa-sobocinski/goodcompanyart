import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSandbox, rateMatches, webhookEvents } from '../scripts/setup-stripe-sandbox.mjs';

test('sandbox provisioning rejects live keys and unsafe environments', () => {
  const env = { APP_ENV: 'development', STRIPE_SECRET_KEY: 'rk_test_fixture_only', STRIPE_ALLOW_LIVE_PAYMENTS: 'false' };
  assert.doesNotThrow(() => assertSandbox(env));
  for (const patch of [{ STRIPE_SECRET_KEY: 'rk_live_fixture_only' }, { APP_ENV: 'production' },
    { STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }, { STRIPE_SECRET_KEY: '' }, { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: 'pk_live_fixture_only' }]) {
    assert.throws(() => assertSandbox({ ...env, ...patch }));
  }
});
test('rates require exact approved cents, currency, activity and test mode', () => {
  const rate = { livemode: false, active: true, type: 'fixed_amount', fixed_amount: { currency: 'usd', amount: 695 } };
  assert.equal(rateMatches(rate, 695), true);
  for (const patch of [{ livemode: true }, { livemode: undefined }, { active: false },
    { fixed_amount: { amount: 750, currency: 'usd' } }, { fixed_amount: { amount: 695, currency: 'eur' } }]) {
    assert.equal(rateMatches({ ...rate, ...patch }, 695), false);
  }
});
test('registered endpoint covers checkout, refunds and disputes plus non-payment readiness', () => {
  assert.equal(new Set(webhookEvents).size, webhookEvents.length);
  for (const event of ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
    'checkout.session.expired', 'charge.refunded', 'refund.failed', 'charge.dispute.closed', 'customer.created']) {
    assert.ok(webhookEvents.includes(event));
  }
});