import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { runCommunicationsWorkerOnce } from '../operations-worker.mjs';

const env = { APP_ENV: 'test', COMMUNICATIONS_MODE: 'sandbox', RESEND_API_KEY: 'fixture',
  RESEND_FROM_EMAIL: 'orders@sandbox.test', RESEND_DOMAIN_VERIFIED: 'true',
  RESEND_SANDBOX_ALLOWLIST_VERIFIED: 'true', RESEND_TEST_RECIPIENT: 'buyer@example.test',
  RESEND_SANDBOX_RECIPIENTS: 'buyer@example.test', RESEND_NONPRODUCTION_DOMAINS: 'sandbox.test',
  RESEND_PRODUCTION_DOMAIN: 'production.test' };
const job = (version = 4) => ({ id: randomUUID(), order_id: randomUUID(), kind: 'confirmation',
  template_version: version, status: 'running', lease_token: randomUUID(),
  recipient: env.RESEND_TEST_RECIPIENT, livemode: false, email_data: { items: [] } });
function fixture(j, prepared = { ...j, email_data: { ...j.email_data, readyDigitalVersionIds: [randomUUID()] } }) {
  const calls = [];
  const payload = { subject: 'Fixture', text: 'fixture' };
  return { calls, prepared, payload, client: { async rpc(name, params) {
    calls.push({ name, params });
    if (name === 'communications_claim') return { data: [j] };
    if (name === 'communications_prepare_transactional') return { data: prepared ? [prepared] : [] };
    if (name === 'communications_begin_send') return { data: [{ ...prepared, request_payload: params.payload }] };
    if (name === 'communications_digital_ready') return { data: true };
    if (name === 'communications_finish') return { data: true };
    assert.fail(`Unexpected RPC ${name}`);
  } } };
}
test('v4 worker renders only prepared snapshot then sends begin_send persisted payload', async () => {
  const j = job(), f = fixture(j);
  let built = 0, sent = 0;
  const result = await runCommunicationsWorkerOnce({ client: f.client, env, maxJobs: 1,
    build: async prepared => { built++; assert.deepEqual(prepared, f.prepared); return f.payload; },
    send: async persisted => { sent++; assert.deepEqual(persisted.request_payload, f.payload); return { outcome: 'accepted', providerId: randomUUID() }; },
    fetch: () => assert.fail('No provider calls') });
  assert.equal(result.processed, 1);
  assert.equal(built, 1); assert.equal(sent, 1);
  assert.deepEqual(f.calls.map(c => c.name), ['communications_claim', 'communications_prepare_transactional', 'communications_begin_send', 'communications_finish']);
  assert.deepEqual(f.calls[1].params, { job_uuid: j.id, fence: j.lease_token });
});
test('v4 stale fence or SQL-held empty digital never renders/sends/finishes stale job', async () => {
  for (const held of [false, true]) {
    const j = job(), f = fixture(j, held ? { ...j, status: 'review', lease_token: null } : null);
    await runCommunicationsWorkerOnce({ client: f.client, env, maxJobs: 1,
      build: () => assert.fail('Must not render'), send: () => assert.fail('Must not send') });
    assert.deepEqual(f.calls.map(c => c.name), ['communications_claim', 'communications_prepare_transactional']);
  }
});
test('v4 frozen retries never rebuild; digital does not use legacy all-ready RPC', async () => {
  const j = { ...job(), kind: 'digital', request_payload: { subject: 'Frozen' } }, f = fixture(j);
  await runCommunicationsWorkerOnce({ client: f.client, env, maxJobs: 1,
    build: () => assert.fail('Frozen request must not rebuild'),
    send: async persisted => { assert.deepEqual(persisted.request_payload, j.request_payload); return { outcome: 'retry' }; } });
  assert.ok(!f.calls.some(c => c.name === 'communications_digital_ready'));
});
test('legacy v1-v3 never call v4 preparation; v3 digital retains readiness check', async () => {
  for (const version of [1, 2, 3]) {
    const j = { ...job(version), ...(version === 3 ? { kind: 'digital' } : {}) }, f = fixture(j, j);
    await runCommunicationsWorkerOnce({ client: f.client, env, maxJobs: 1,
      build: async () => f.payload, send: async () => ({ outcome: 'accepted', providerId: randomUUID() }) });
    assert.ok(!f.calls.some(c => c.name === 'communications_prepare_transactional'));
    assert.equal(f.calls.some(c => c.name === 'communications_digital_ready'), version === 3);
  }
});