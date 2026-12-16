import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { buildCommunication, buildTransactionalCommunication, communicationsPolicy, sendCommunication, verifyResendWebhook, handleCommunicationsWebhook } from '../customer-communications.mjs';
import { verifyConfirmationToken } from '../order-confirmation.mjs';
import { emailDigitalDownloadUrl } from '../email-assets.mjs';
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
  const production = { ...env, COMMUNICATIONS_MODE: 'production', APP_ENV: 'production', RESEND_ALLOW_PRODUCTION_SEND: 'true',
    RESEND_FROM_EMAIL: 'orders@thecompanionpiece.com', RESEND_REPLY_TO_EMAIL: 'hello@thecompanionpiece.com',
    RESEND_REPLY_TO_VERIFIED: 'true', APP_ORIGIN: 'https://thecompanionpiece.com',
    COMMUNICATIONS_PRODUCTION_NOT_BEFORE: '2026-12-13T00:00:00.000Z' };
  assert.equal(communicationsPolicy(production, 'customer@example.test', true), true);
  assert.equal(communicationsPolicy({ ...production, VERCEL_ENV: 'preview' }, 'customer@example.test', true), false);
  assert.equal(communicationsPolicy({ ...production, RESEND_ALLOW_PRODUCTION_SEND: 'false' }, 'customer@example.test', true), false);
});
test('legacy v1 templates retain their authenticated route and do not expose images or access secrets', () => {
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

const transactionalEnv = { ...env, RESEND_REPLY_TO_EMAIL: 'hello@mail.sandbox.test',
  SESSION_HMAC_SECRET: 'locally-generated-fixture-secret-not-a-real-key' };
function transactionalJob(kind = 'confirmation', version = 4) {
  const purchased = { artworkVersionId: randomUUID(), designName: 'Ready digital design', petName: 'Ready pet',
    size: '12 × 16', frame: 'oak', quantity: 1, digitalAddon: true, digitalAddonPriceCents: 1500 };
  const outstanding = { ...purchased, artworkVersionId: randomUUID(), designName: 'Outstanding digital design' };
  const physical = { ...purchased, artworkVersionId: randomUUID(), designName: 'Physical-only design', digitalAddon: false, digitalAddonPriceCents: 0 };
  const created = new Date().toISOString();
  return { ...job(), kind, template_version: version, created_at: created,
    email_data: { createdAt: created, orderNumber: 'FIXTURE-004', items: [purchased, outstanding, physical],
      readyDigitalVersionIds: [purchased.artworkVersionId], subtotalCents: 30000, shippingCents: 1000,
      discountCents: 0, taxCents: 2000, totalCents: 33000, shippingAddress: { name: 'Synthetic Buyer', line1: '123 Test St' },
      shipments: [{ carrier: 'USPS', trackingNumber: 'FIXTURE-TRACK', trackingUrl: 'https://tools.usps.com/TrackConfirmAction?tLabels=FIXTURE' }] } };
}

test('v4 builder brands all four kinds and confirmation exposes only purchased ready secure links', async () => {
  for (const [kind, subject] of Object.entries({ confirmation: 'Your order with The Companion Piece is confirmed!',
    shipping: 'Your artwork is on its way!', delivery: 'Your artwork has arrived!', digital: 'Your digital artwork is ready!' })) {
    const j = transactionalJob(kind);
    const payload = await buildTransactionalCommunication(j, transactionalEnv);
    assert.equal(payload.from, `The Companion Piece <${transactionalEnv.RESEND_FROM_EMAIL}>`);
    assert.equal(payload.subject, subject);
    assert.equal(payload.reply_to, transactionalEnv.RESEND_REPLY_TO_EMAIL);
    for (const body of [payload.html, payload.text]) {
      assert.ok(body.includes('The Companion Piece'));
      assert.doesNotMatch(body, /Goodcompany|storage\/v1|supabase|Bearer |master_storage_path/);
      assert.ok(body.toLowerCase().includes(subject.toLowerCase()));
    }
    if (['confirmation', 'digital'].includes(kind)) {
      const [ready, outstanding, physical] = j.email_data.items;
      const url = new URL(emailDigitalDownloadUrl(j, ready, transactionalEnv));
      const fragment = new URLSearchParams(url.hash.slice(1));
      assert.equal(url.origin, transactionalEnv.APP_ORIGIN);
      assert.deepEqual([...url.searchParams], [['order', j.order_id]]);
      assert.equal(fragment.get('digitalVersion'), ready.artworkVersionId);
      assert.equal(verifyConfirmationToken(fragment.get('confirmation'), j.order_id, transactionalEnv), true);
      assert.ok(payload.text.includes(url.href));
      assert.ok(payload.html.replaceAll('&amp;', '&').includes(url.href));
      for (const item of [outstanding, physical]) {
        assert.ok(!payload.text.includes(`digitalVersion=${item.artworkVersionId}`));
        assert.ok(!payload.html.includes(`digitalVersion=${item.artworkVersionId}`));
        assert.throws(() => emailDigitalDownloadUrl(j, item, transactionalEnv), /assets_identity_invalid/);
      }
      if (kind === 'digital') {
        for (const item of [outstanding, physical]) {
          assert.ok(!payload.text.includes(item.designName));
          assert.ok(!payload.html.includes(`/api/email-artwork/${j.id}/${item.artworkVersionId}`));
        }
      }
    }
    if (kind === 'shipping') assert.ok(payload.text.includes('Track your order'));
    if (kind === 'delivery') {
      assert.ok(payload.text.toLowerCase().includes('reply to this email'));
      assert.ok(payload.text.includes('View delivery details'));
      assert.ok(payload.text.includes(j.email_data.shipments[0].trackingUrl));
    }
  }
});

test('physical-only confirmation has no download links; empty and unpurchased v4 readiness fails closed', async () => {
  const physical = transactionalJob();
  physical.email_data.items = [physical.email_data.items[2]];
  physical.email_data.readyDigitalVersionIds = [];
  const payload = await buildTransactionalCommunication(physical, transactionalEnv);
  for (const body of [payload.html, payload.text]) assert.doesNotMatch(body, /Download your artwork|digitalVersion=|View your order|Your private order link/i);
  const j = transactionalJob('digital');
  for (const readyDigitalVersionIds of [undefined, null, ['not-a-uuid']]) {
    await assert.rejects(buildTransactionalCommunication({ ...j, email_data: { ...j.email_data, readyDigitalVersionIds } }, transactionalEnv), /communications_prepare_required/);
  }
  for (const readyDigitalVersionIds of [[], [j.email_data.items[2].artworkVersionId], [randomUUID()]]) {
    await assert.rejects(buildTransactionalCommunication({ ...j, email_data: { ...j.email_data, readyDigitalVersionIds } }, transactionalEnv), /communications_digital_not_purchased/);
  }
  for (const digitalAddonPriceCents of [0, -1, '1500', 1.5]) {
    const invalid = transactionalJob('digital');
    invalid.email_data.items[0].digitalAddonPriceCents = digitalAddonPriceCents;
    await assert.rejects(buildTransactionalCommunication(invalid, transactionalEnv), /communications_digital_not_purchased/);
  }
});

test('legacy v3 builder retains subject and sender while current rendered confirmation uses the new brand', async () => {
  const j = transactionalJob('confirmation', 3);
  const payload = await buildTransactionalCommunication(j, transactionalEnv);
  assert.equal(payload.subject, 'Your Goodcompany order is confirmed!');
  assert.equal(payload.from, `Goodcompany <${transactionalEnv.RESEND_FROM_EMAIL}>`);
  assert.ok(payload.html.includes('Your order with The Companion Piece is confirmed!'));
  assert.ok(payload.text.toLowerCase().includes('your order with the companion piece is confirmed!'));
  assert.doesNotMatch(payload.text, /digitalVersion=/);
  const requests = [];
  const providerId = randomUUID();
  const sendingEnv = { ...transactionalEnv, RESEND_TEST_RECIPIENT: j.recipient };
  const persisted = { ...j, request_payload: payload };
  for (let i = 0; i < 2; i++) assert.deepEqual(await sendCommunication(persisted, { env: sendingEnv,
    fetch: async (_, options) => { requests.push(options); return { ok: true, json: async () => ({ id: providerId }) }; } }),
  { outcome: 'accepted', providerId });
  assert.equal(requests[0].body, requests[1].body);
  assert.equal(requests[0].headers['idempotency-key'], requests[1].headers['idempotency-key']);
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