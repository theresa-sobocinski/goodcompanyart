import test from 'node:test';
import assert from 'node:assert/strict';
import { prelaunchDecision } from '../prelaunch.mjs';

const env = { PRELAUNCH_MODE: 'true', PRELAUNCH_PASSWORD: 'synthetic-test-password-32-characters', APP_ENV: 'development', GENERATION_ENABLED: 'false', STRIPE_SECRET_KEY: 'rk_test_fixture' };
const auth = `Basic ${Buffer.from(`preview:${env.PRELAUNCH_PASSWORD}`).toString('base64')}`;
test('prelaunch protects storefront, static assets and every unauthorized mutation', () => {
  for (const path of ['/', '/gallery-client.js', '/api/gallery/generate', '/api/create-checkout-session', '/api/orders/fixture']) {
    for (const method of ['GET', 'POST']) assert.equal(prelaunchDecision(path, method, undefined, env).status, 401);
    assert.equal(prelaunchDecision(path, 'GET', auth, env).status, 0);
  }
  assert.equal(prelaunchDecision('/', 'GET', auth, { ...env, PRELAUNCH_PASSWORD: '' }).status, 503);
  assert.equal(prelaunchDecision('/', 'GET', 'Basic invalid', env).status, 401);
  assert.equal(prelaunchDecision('/', 'GET', undefined, {}), null);
});
test('noindex and exact cryptographically authenticated machine exceptions', () => {
  assert.match(prelaunchDecision('/robots.txt', 'GET', undefined, env).body, /Disallow: \//);
  for (const path of ['/api/resend/webhook','/api/stripe/webhook','/api/artelo/webhook']) {
    assert.equal(prelaunchDecision(path, 'POST', undefined, env).status, 0);
    assert.equal(prelaunchDecision(path, 'GET', undefined, env).status, 401);
  }
  assert.equal(prelaunchDecision('/api/internal/email-worker', 'GET', undefined, env).status, 0);
  assert.equal(prelaunchDecision('/api/resend/webhook/other', 'POST', undefined, env).status, 401);
  assert.match(prelaunchDecision('/', 'GET', auth, env).headers['x-robots-tag'], /noindex/);
});
test('prelaunch fails closed for live services and enabled paid generation', () => {
  for (const change of [{ APP_ENV: 'production' }, { GENERATION_ENABLED: 'true' }, { GENERATION_ENABLED: undefined }, { STRIPE_SECRET_KEY: 'sk_live_fixture' }, { COMMUNICATIONS_MODE: 'production' }, { STRIPE_ALLOW_LIVE_PAYMENTS: 'true' }, { RESEND_ALLOW_PRODUCTION_SEND: 'true' }, { PRODUCTION_FULFILLMENT_ENABLED: 'true' }, { ARTELO_MODE: 'live' }, { FULFILLMENT_MODE: 'live' }])
    assert.equal(prelaunchDecision('/', 'GET', auth, { ...env, ...change }).status, 503);
});