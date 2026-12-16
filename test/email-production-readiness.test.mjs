import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { communicationsPolicy, sendCommunication } from '../customer-communications.mjs';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';

// Synthetic configuration only. Production-mode calls below use inert RPC/send
// mocks: no provider network, deployed database, environment file or real key.
const production = { APP_ENV: 'production', VERCEL_ENV: 'production', COMMUNICATIONS_MODE: 'production',
  RESEND_API_KEY: 'fixture-not-a-provider-key', RESEND_DOMAIN_VERIFIED: 'true', RESEND_ALLOW_PRODUCTION_SEND: 'true',
  RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com', RESEND_REPLY_TO_EMAIL: 'hello@thecompanionpiece.com',
  RESEND_REPLY_TO_VERIFIED: 'true', RESEND_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 9).toString('base64')}`,
  APP_ORIGIN: 'https://thecompanionpiece.com', COMMUNICATIONS_PRODUCTION_NOT_BEFORE: '2026-12-13T00:00:00.000Z' };
const recipient = 'synthetic-buyer@example.test';
const guards = [
  { COMMUNICATIONS_MODE: 'off' }, { APP_ENV: 'test' }, { VERCEL_ENV: 'preview' },
  { RESEND_API_KEY: '' }, { RESEND_DOMAIN_VERIFIED: 'false' }, { RESEND_ALLOW_PRODUCTION_SEND: 'false' },
  { RESEND_FROM_EMAIL: 'hello@thecompanionpiece.com' }, { RESEND_FROM_EMAIL: 'orders@mail.thecompanionpiece.com' },
  { RESEND_FROM_EMAIL: 'Orders@thecompanionpiece.com' }, { RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com.attacker.test' },
  { RESEND_REPLY_TO_EMAIL: '' }, { RESEND_REPLY_TO_EMAIL: 'support@thecompanionpiece.com' },
  { RESEND_REPLY_TO_EMAIL: 'Hello@thecompanionpiece.com' }, { RESEND_REPLY_TO_VERIFIED: 'false' },
  { RESEND_REPLY_TO_VERIFIED: undefined }, { RESEND_WEBHOOK_SECRET: '' }, { RESEND_WEBHOOK_SECRET: 'fixture-not-whsec' },
  { APP_ORIGIN: 'http://thecompanionpiece.com' }, { APP_ORIGIN: 'https://www.thecompanionpiece.com' },
  { APP_ORIGIN: 'https://thecompanionpiece.com/' }, { APP_ORIGIN: 'https://thecompanionpiece.com/?token=fixture' },
  { APP_ORIGIN: 'https://thecompanionpiece.com.attacker.test' },
  { COMMUNICATIONS_PRODUCTION_NOT_BEFORE: '' }, { COMMUNICATIONS_PRODUCTION_NOT_BEFORE: 'not-a-timestamp' },
];

test('each missing or inexact production approval disables claims and provider calls', async () => {
  assert.equal(communicationsPolicy(production, recipient, true), true);
  assert.equal(communicationsPolicy({ ...production, VERCEL_ENV: undefined }, recipient, true), true);
  assert.equal(communicationsPolicy(production, recipient, false), false);
  for (const changes of guards) {
    const env = { ...production, ...changes };
    assert.equal(communicationsPolicy(env, recipient, true), false, JSON.stringify(changes));
    assert.deepEqual(await runCommunicationsWorkerOnce({ env, maxJobs: 1,
      client: { rpc: async () => assert.fail('Unapproved deployment must not claim or write') },
      fetch: async () => assert.fail('Unapproved deployment must not contact a provider') }), { disabled: true, processed: 0 });
    assert.deepEqual(await sendCommunication({ recipient, livemode: true }, { env,
      fetch: async () => assert.fail('Unapproved sender must not contact a provider') }),
    { outcome: 'review', failure: 'sending_not_approved' });
  }
  for (const address of ['', 'invalid', 'buyer@example.test\r\nBcc: other@example.test']) {
    assert.equal(communicationsPolicy(production, address, true), false);
  }
});

test('production worker exclusively uses the activation-bound claim RPC', async () => {
  const calls = [];
  assert.deepEqual(await runCommunicationsWorkerOnce({ env: production, maxJobs: 1,
    client: { rpc: async (name, params) => { calls.push({ name, params }); return { data: [], error: null }; } },
    fetch: async () => assert.fail('An empty local claim must not send') }), { disabled: false, processed: 0 });
  assert.deepEqual(calls, [{ name: 'communications_claim_production', params: { not_before: production.COMMUNICATIONS_PRODUCTION_NOT_BEFORE } }]);
});

test('live jobs reject legacy versions, invalid creation times and pre-activation snapshots before network', async () => {
  const j = { id: randomUUID(), order_id: randomUUID(), recipient, livemode: true, kind: 'confirmation',
    template_version: 4, created_at: production.COMMUNICATIONS_PRODUCTION_NOT_BEFORE,
    first_attempt_at: new Date().toISOString(), provider_request_key: 'fixture-persisted-key',
    request_payload: { from: 'The Companion Piece <orders@thecompanionpiece.com>', to: [recipient],
      reply_to: production.RESEND_REPLY_TO_EMAIL, subject: 'Your order with The Companion Piece is confirmed!',
      html: '<p>Synthetic frozen payload</p>', text: 'Synthetic frozen payload' } };
  for (const changes of [{ template_version: 1 }, { template_version: 3 }, { created_at: undefined },
    { created_at: 'invalid' }, { created_at: '2026-12-12T23:59:59.999Z' }]) {
    assert.deepEqual(await sendCommunication({ ...j, ...changes }, { env: production,
      fetch: async () => assert.fail('Ineligible job must not send') }), { outcome: 'review', failure: 'production_job_not_eligible' });
  }
  for (const payload of [{ ...j.request_payload, to: ['other@example.test'] },
    { ...j.request_payload, from: 'Goodcompany <orders@thecompanionpiece.com>' },
    { ...j.request_payload, reply_to: 'other@example.test' },
    { ...j.request_payload, subject: 'Your Goodcompany order is confirmed!' }]) {
    assert.deepEqual(await sendCommunication({ ...j, request_payload: payload }, { env: production,
      fetch: async () => assert.fail('Changed frozen identity must not send') }),
    { outcome: 'review', failure: 'request_configuration_changed' });
  }
  const calls = [];
  const providerId = randomUUID();
  assert.deepEqual(await sendCommunication(j, { env: production, fetch: async (url, options) => {
    calls.push({ url, options }); return { ok: true, json: async () => ({ id: providerId }) };
  } }), { outcome: 'accepted', providerId });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.body, JSON.stringify(j.request_payload));
  assert.equal(calls[0].options.headers['idempotency-key'], j.provider_request_key);
});

const gmail = 'goodcompanyorders@gmail.com';
const rootSandbox = { ...production, APP_ENV: 'test', VERCEL_ENV: undefined, COMMUNICATIONS_MODE: 'sandbox',
  RESEND_ALLOW_PRODUCTION_SEND: 'false', RESEND_ROOT_DOMAIN_TEST_APPROVED: 'true',
  RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_SANDBOX_RECIPIENTS: gmail, RESEND_TEST_RECIPIENT: gmail,
  RESEND_NONPRODUCTION_DOMAINS: '', RESEND_PRODUCTION_DOMAIN: 'thecompanionpiece.com' };

test('root sender sandbox exception is opt-in, exact fixed Gmail-only, allowlisted and never live', async () => {
  assert.equal(communicationsPolicy(rootSandbox, gmail, false), true);
  assert.equal(communicationsPolicy(rootSandbox, gmail.toUpperCase(), false), true);
  assert.equal(communicationsPolicy(rootSandbox, gmail, true), false);
  for (const changes of [{ RESEND_ROOT_DOMAIN_TEST_APPROVED: 'false' }, { RESEND_ROOT_DOMAIN_TEST_APPROVED: undefined },
    { RESEND_FROM_EMAIL: 'hello@thecompanionpiece.com' }, { RESEND_FROM_EMAIL: 'orders@mail.thecompanionpiece.com' },
    { RESEND_FROM_EMAIL: 'Orders@thecompanionpiece.com' }, { RESEND_TEST_RECIPIENT: gmail.toUpperCase() },
    { RESEND_TEST_RECIPIENT: '' }, { RESEND_SANDBOX_RECIPIENTS: '' }, { RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'false' },
    { RESEND_DOMAIN_VERIFIED: 'false' }, { APP_ENV: 'production' }, { VERCEL_ENV: 'production' }]) {
    const env = { ...rootSandbox, ...changes };
    assert.equal(communicationsPolicy(env, gmail, false), false, JSON.stringify(changes));
    assert.deepEqual(await runCommunicationsWorkerOnce({ env, maxJobs: 1,
      client: { rpc: async () => assert.fail('Invalid root exception must not claim') },
      fetch: async () => assert.fail('Invalid root exception must not send') }), { disabled: true, processed: 0 });
  }
  for (const outsider of ['other@gmail.com', 'goodcompanyorders+test@gmail.com', 'goodcompanyorders@googlemail.com',
    'goodcompanyorders@example.test', 'goodcompanyorders@gmail.com.attacker.test']) {
    assert.equal(communicationsPolicy({ ...rootSandbox, RESEND_TEST_RECIPIENT: outsider,
      RESEND_SANDBOX_RECIPIENTS: `${gmail},${outsider}` }, outsider, false), false, outsider);
    assert.equal(communicationsPolicy({ ...rootSandbox, RESEND_SANDBOX_RECIPIENTS: `${gmail},${outsider}` }, outsider, false), false);
  }
  assert.equal(communicationsPolicy({ ...rootSandbox, COMMUNICATIONS_MODE: 'production' }, gmail, true), false);
});

test('root-sender test approval cannot release unbranded legacy sandbox jobs', async () => {
  for (const template_version of [1, 2, 3]) {
    assert.deepEqual(await sendCommunication({ recipient: gmail, livemode: false, template_version }, {
      env: rootSandbox, fetch: async () => assert.fail('Legacy test jobs must not send'),
    }), { outcome: 'review', failure: 'branded_test_template_required' });
  }
});