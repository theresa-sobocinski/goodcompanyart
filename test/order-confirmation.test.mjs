import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { confirmationToken, verifyConfirmationToken, confirmationCredential, confirmationLink } from '../order-confirmation.mjs';
import { buildCommunication, sendCommunication } from '../customer-communications.mjs';
const env = { SESSION_HMAC_SECRET: 'fixture-confirmation-secret-only-32-characters', APP_ORIGIN: 'https://example.test',
  APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture-only', RESEND_FROM_EMAIL: 'orders@sandbox.test',
  RESEND_DOMAIN_VERIFIED: 'true', RESEND_NONPRODUCTION_DOMAINS: 'sandbox.test', RESEND_PRODUCTION_DOMAIN: 'production.test',
  RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_SANDBOX_RECIPIENTS: 'guest@example.test' };
test('confirmation credentials are deterministic, scoped, expiring, domain separated and header only', () => {
  const order = randomUUID(), job = randomUUID(), created = new Date().toISOString();
  const token = confirmationToken(order, job, created, env);
  assert.equal(token, confirmationToken(order, job, created, env));
  assert.ok(verifyConfirmationToken(token, order, env));
  for (const value of [token + 'x', token.replace('v1', 'v2'), '', 'a'.repeat(300)]) assert.equal(verifyConfirmationToken(value, order, env), false);
  assert.equal(verifyConfirmationToken(token, randomUUID(), env), false);
  assert.equal(verifyConfirmationToken(token, order, { ...env, SESSION_HMAC_SECRET: 'other-secret-with-at-least-32-characters' }), false);
  assert.equal(verifyConfirmationToken(token, order, env, Date.parse(created) + 30 * 86400_000), false);
  assert.equal(verifyConfirmationToken(token, order, {}), false);
  assert.equal(confirmationCredential({ headers: {} }, order, env), null);
  for (const headers of [{ authorization: `Bearer ${token}` }, { 'x-order-confirmation-token': token }]) assert.equal(confirmationCredential({ headers }, order, env), token);
  assert.throws(() => confirmationCredential({ headers: { authorization: 'Bearer bad' } }, order, env), e => e.statusCode === 404);
  assert.throws(() => confirmationCredential({ headers: { authorization: `Bearer ${token}`, 'x-order-confirmation-token': token } }, order, env));
  const link = new URL(confirmationLink(order, job, created, env));
  assert.equal(link.search, `?order=${order}`); assert.equal(link.hash, `#confirmation=${token}`);
});
test('new payload format signs links; persisted v1 stays byte identical and retry requests are stable', async () => {
  const job = { id: randomUUID(), order_id: randomUUID(), created_at: new Date().toISOString(), recipient: 'guest@example.test',
    kind: 'confirmation', template_version: 1, livemode: false, first_attempt_at: new Date().toISOString(), provider_request_key: 'fixture-mail' };
  const legacy = buildCommunication(job, env);
  assert.ok(legacy.text.includes('/api/orders/')); assert.ok(!legacy.text.includes('#confirmation='));
  const secure = buildCommunication(job, env, { secureConfirmation: true });
  assert.ok(secure.text.includes(`/?order=${job.order_id}#confirmation=`));
  assert.deepEqual(secure, buildCommunication({ ...job, lease_token: randomUUID(), first_attempt_at: new Date().toISOString() }, env, { secureConfirmation: true }));
  const calls = [], providerId = randomUUID();
  const fetch = async (_, options) => { calls.push(options); return { ok: true, json: async () => ({ id: providerId }) }; };
  for (const payload of [legacy, secure, secure]) assert.equal((await sendCommunication({ ...job, request_payload: payload }, { env, fetch })).outcome, 'accepted');
  assert.equal(calls[0].body, JSON.stringify(legacy)); assert.equal(calls[1].body, calls[2].body);
  assert.equal(calls[1].headers['idempotency-key'], calls[2].headers['idempotency-key']);
});