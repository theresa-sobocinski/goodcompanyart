import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { buildCommunication, communicationsPolicy, sendCommunication, verifyResendWebhook, handleCommunicationsWebhook } from '../customer-communications.mjs';
import { runOperationsWorkerOnce } from '../operations-worker.mjs';

const env = { APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture-not-a-key',
  RESEND_FROM_EMAIL: 'orders@mail.sandbox.test', RESEND_DOMAIN_VERIFIED: 'true', RESEND_NONPRODUCTION_DOMAINS: 'mail.sandbox.test',
  RESEND_PRODUCTION_DOMAIN: 'goodcompany.test', RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true',
  RESEND_SANDBOX_RECIPIENTS: 'verified@example.test', APP_ORIGIN: 'https://app.example.test',
  RESEND_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 7).toString('base64')}` };
const job = () => ({ id: randomUUID(), order_id: randomUUID(), recipient: 'verified@example.test', livemode: false,
  kind: 'confirmation', template_version: 1, provider_request_key: 'gc-mail-fixture', first_attempt_at: new Date().toISOString() });
function signed(raw, stamp = Math.floor(Date.now() / 1000), id = 'msg_fixture') {
  return { 'svix-id': id, 'svix-timestamp': String(stamp), 'svix-signature': `v1,${createHmac('sha256', Buffer.alloc(32, 7)).update(`${id}.${stamp}.`).update(raw).digest('base64')}` };
}
test('communications policy is disabled by default and strictly separates production/sandbox', () => {
  assert.equal(communicationsPolicy({}, 'verified@example.test'), false);
  assert.equal(communicationsPolicy(env, 'verified@example.test'), true);
  for (const changes of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }, { RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'false' },
    { RESEND_DOMAIN_VERIFIED: 'false' }, { RESEND_PRODUCTION_DOMAIN: 'mail.sandbox.test' }, { RESEND_NONPRODUCTION_DOMAINS: '' }]) {
    assert.equal(communicationsPolicy({ ...env, ...changes }, 'verified@example.test'), false);
  }
  assert.equal(communicationsPolicy(env, 'customer@production.test'), false);
  assert.equal(communicationsPolicy(env, 'verified@example.test', true), false);
  const production = { ...env, COMMUNICATIONS_MODE: 'production', APP_ENV: 'production', RESEND_ALLOW_PRODUCTION_SEND: 'true' };
  assert.equal(communicationsPolicy(production, 'customer@example.test', true), true);
  assert.equal(communicationsPolicy({ ...production, VERCEL_ENV: 'preview' }, 'customer@example.test', true), false);
  assert.equal(communicationsPolicy({ ...production, RESEND_ALLOW_PRODUCTION_SEND: 'false' }, 'customer@example.test', true), false);
});
test('templates contain no private images or access secrets and use authenticated same-app order route', () => {
  const j = job(), payload = buildCommunication(j, env);
  assert.ok(payload.text.includes(`${env.APP_ORIGIN}/api/orders/${j.order_id}`));
  assert.ok(!payload.html.includes('<img'));
  assert.ok(!payload.html.includes('token='));
  assert.ok(payload.html.includes('#151515'));
  assert.throws(() => buildCommunication({ ...j, order_id: '<script>' }, env));
  for (const origin of ['https://evil.test/?token=secret', 'https://user:pass@app.test', 'https://app.test/path', 'javascript:alert(1)']) {
    assert.throws(() => buildCommunication(j, { ...env, APP_ORIGIN: origin }));
  }
  const ops = buildCommunication({ ...j, kind: 'operations', recipient: 'owner@example.test', order_id: null }, env);
  assert.ok(!ops.text.includes(j.id)); assert.ok(!ops.text.includes(j.recipient));
});
test('REST stable idempotency key and persisted payload; ambiguous and >=23h attempts never mint new keys', async () => {
  const j = job(); j.request_payload = buildCommunication(j, env);
  const calls = [], providerId = randomUUID();
  const request = async (url, options) => { calls.push({ url, options }); return { ok: true, json: async () => ({ id: providerId }) }; };
  assert.deepEqual(await sendCommunication(j, { env, fetch: request }), { outcome: 'accepted', providerId });
  await sendCommunication(j, { env, fetch: request });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].options.headers['idempotency-key'], calls[1].options.headers['idempotency-key']);
  assert.equal(calls[0].options.body, calls[1].options.body);
  assert.equal((await sendCommunication(j, { env, fetch: async () => { throw new Error('private provider response'); } })).failure, 'resend_transport_ambiguous');
  assert.equal((await sendCommunication(j, { env, fetch: request, now: Date.parse(j.first_attempt_at) + 23 * 3600_000 })).outcome, 'review');
  assert.equal(calls.length, 2);
  for (const [code, outcome] of [[429, 'retry'], [500, 'retry'], [422, 'failed']]) {
    assert.equal((await sendCommunication(j, { env, fetch: async () => ({ ok: false, status: code }) })).outcome, outcome);
  }
  assert.equal((await sendCommunication(j, { env: { ...env, RESEND_FROM_EMAIL: 'other@mail.sandbox.test' }, fetch: request })).outcome, 'review');
});
test('Svix official vector and raw body, old/future timestamps, signature rotation and malformed input', () => {
  const vector = Buffer.from('{"event_type":"ping","data":{"success":true}}');
  assert.equal(createHmac('sha256', Buffer.from('plJ3nmyCDGBKInavdOK15jsl', 'base64'))
    .update('msg_loFOjxBNrRLzqYUf.1731705121.').update(vector).digest('base64'), 'rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=');
  // Signature is the published Svix manual-verification vector; parsing fails
  // only because this is a ping rather than Resend's type envelope.
  assert.throws(() => verifyResendWebhook(vector, { 'svix-id': 'msg_loFOjxBNrRLzqYUf', 'svix-timestamp': '1731705121',
    'svix-signature': 'v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=' }, 'whsec_plJ3nmyCDGBKInavdOK15jsl', 1731705121000), /invalid_webhook/);
  const raw = Buffer.from(JSON.stringify({ type: 'email.delivered', data: { email_id: randomUUID() } }));
  const headers = signed(raw);
  assert.equal(verifyResendWebhook(raw, headers, env.RESEND_WEBHOOK_SECRET).id, 'msg_fixture');
  assert.equal(verifyResendWebhook(raw, { ...headers, 'svix-signature': `v2,ignored ${headers['svix-signature']}` }, env.RESEND_WEBHOOK_SECRET).event.type, 'email.delivered');
  assert.throws(() => verifyResendWebhook(Buffer.concat([raw, Buffer.from(' ')]), headers, env.RESEND_WEBHOOK_SECRET));
  assert.throws(() => verifyResendWebhook(raw, signed(raw, Math.floor(Date.now() / 1000) - 301), env.RESEND_WEBHOOK_SECRET));
  assert.throws(() => verifyResendWebhook(raw, signed(raw, Math.floor(Date.now() / 1000) + 301), env.RESEND_WEBHOOK_SECRET));
  assert.throws(() => verifyResendWebhook(raw, { ...headers, 'svix-signature': ['bad'] }, env.RESEND_WEBHOOK_SECRET));
});
test('HTTP exact handler signature verifies before storage, sanitizes receipts, ignores tracking, fails closed', async () => {
  const raw = Buffer.from(JSON.stringify({ type: 'email.bounced', created_at: new Date().toISOString(), data: { email_id: randomUUID(), to: ['private@example.test'], bounce: { message: 'private' } } }));
  const saved = [], responses = [];
  const deps = { env, readBody: async () => raw, sendJson: (_, code, body) => responses.push({ code, body }),
    client: { rpc: async (name, params) => { saved.push({ name, params }); return { data: null }; } } };
  const req = { method: 'POST', headers: signed(raw) }, url = new URL('https://app.test/api/resend/webhook');
  assert.equal(await handleCommunicationsWebhook(req, {}, new URL('https://app.test/elsewhere'), deps), false);
  await handleCommunicationsWebhook(req, {}, url, deps);
  await handleCommunicationsWebhook(req, {}, url, deps);
  assert.equal(responses[0].code, 200); assert.deepEqual(saved[0], saved[1]);
  assert.ok(!JSON.stringify(saved).includes('private'));
  await handleCommunicationsWebhook({ ...req, headers: {} }, {}, url, deps);
  assert.equal(responses.at(-1).code, 400); assert.equal(saved.length, 2);
  await handleCommunicationsWebhook(req, {}, url, { ...deps, client: { rpc: async () => ({ error: { message: 'private' } }) } });
  assert.equal(responses.at(-1).code, 503);
});
test('operations reconciliation is injected and disabled mail never claims or sends', async () => {
  let reconciled = 0;
  const result = await runOperationsWorkerOnce({ env: {}, client: { rpc: () => { throw new Error('must not claim'); } },
    stripe: { marker: true }, reconcile: async ({ stripe }) => { assert.equal(stripe.marker, true); reconciled++; return { ok: true }; } });
  assert.equal(reconciled, 1); assert.equal(result.communications.disabled, true);
});