import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApprovedExistingUploadTestClient, TEST_REFERENCE, UPLOAD_ID, validateApprovedTestPayload } from '../scripts/submit-artelo-approved-test.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { arteloDesign } from '../artelo.mjs';

const env = { APP_ENV: 'development', ARTELO_API_KEY: 'fixture-only', ARTELO_APPROVED_EXISTING_TEST_ENABLED: 'true' };
const approval = { scope: 'one-existing-upload-ignored-test-order', orderId: TEST_REFERENCE, uploadId: UPLOAD_ID,
  pdfHash: '146bf4b351d7a94bdfc25de8904851893753301b50395c8483b4f59530512eb7', isTestOrder: true,
  dangerouslySkipDPICheck: false, liveProductionApproved: false, expiresAt: new Date(Date.now()+3600_000).toISOString() };
const order = { orderId: TEST_REFERENCE, createdAt: new Date().toISOString(), currency: 'USD', total: 0,
  customerAddress: { name: 'Goodcompany API Test Only', street1: '100 Main St', city: 'Miami', state: 'FL', zipcode: '33101', country: 'US' },
  isTestOrder: true, dangerouslySkipDPICheck: false, items: [{ quantity: 1, unitPrice: 0, orderItemId: `${TEST_REFERENCE}-1`,
    productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(UPLOAD_ID, { canvasWidth: 3675, canvasHeight: 4875 })]) }] };

test('wire payload requires explicit true test flag, no DPI bypass, exact reference, existing artwork and approved configuration', () => {
  assert.equal(validateApprovedTestPayload(JSON.stringify(order)).isTestOrder, true);
  for (const changes of [{ isTestOrder: undefined }, { isTestOrder: false }, { isTestOrder: 'true' },
    { dangerouslySkipDPICheck: true }, { orderId: 'other' }, { customerAddress: { ...order.customerAddress, email: 'customer@example.com' } },
    { items: [{ ...order.items[0], quantity: 2 }] }, { items: [{ ...order.items[0], productInfo: { ...order.items[0].productInfo, includeMats: true } }] },
    { instructions: 'unexpected' }]) assert.throws(() => validateApprovedTestPayload(JSON.stringify({ ...order, ...changes })));
});

test('unsafe/revoked/deployed permission performs no calls; no upload or production methods exist', async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json([]); };
  for (const settings of [{}, { ...env, APP_ENV: 'production' }, { ...env, VERCEL_ENV: 'development' }]) {
    await assert.rejects(createApprovedExistingUploadTestClient(settings, approval, async () => {}, request).findReference());
  }
  for (const changes of [{ revoked: true }, { isTestOrder: false }, { dangerouslySkipDPICheck: true }, { expiresAt: 'invalid' }, { orderId: 'other' }]) {
    await assert.rejects(createApprovedExistingUploadTestClient(env, { ...approval, ...changes }, async () => {}, request).findReference());
  }
  const client = createApprovedExistingUploadTestClient(env, approval, async () => {}, request);
  assert.deepEqual(Object.keys(client).sort(), ['findReference', 'orderStatus', 'submit', 'verifyUpload']);
  await assert.rejects(client.submit(order));
  assert.equal(calls, 0);
});

test('existing exact reference blocks creation and durable attempt failure blocks network writes', async () => {
  let writes = 0;
  const client = createApprovedExistingUploadTestClient(env, approval, async () => {}, async (_, init) => {
    if (init.method === 'POST') writes++;
    return Response.json([{ orderId: TEST_REFERENCE, id: 'existing' }]);
  });
  assert.equal((await client.findReference()).length, 1);
  await assert.rejects(client.submit(order));
  assert.equal(writes, 0);
});

test('single serialized write is durably recorded before transport; repeats and ambiguous failures never retry', async t => {
  let pdf;
  try { pdf = await readFile(new URL('../.local/artelo-boop-test/GOODCOMPANY-TEST-BOOP-12x16.pdf', import.meta.url)); }
  catch { t.skip('Exact non-customer local PDF unavailable'); return; }
  for (const mode of ['success', 'timeout', 'durable-failure']) {
    const events = []; let wireWrites = 0;
    const client = createApprovedExistingUploadTestClient(env, approval, async attempt => {
      assert.equal(JSON.parse(attempt.body).isTestOrder, true);
      assert.equal(attempt.dangerouslySkipDPICheck, false);
      events.push('durable');
      if (mode === 'durable-failure') throw Error('file_exists');
    }, async (url, init = {}) => {
      const pathname = new URL(url).pathname;
      if (pathname.endsWith('/orders/get')) return Response.json([]);
      if (pathname.endsWith('/uploads/files/get-by-id')) return Response.json({ status: 'Success', fileType: 'PDF', width: 3676, height: 4876,
        size: pdf.length, url: 'https://fixture.example/original.pdf' });
      if (pathname.endsWith('/original.pdf')) return new Response(pdf);
      if (pathname.endsWith('/orders/create')) {
        events.push('wire'); wireWrites++;
        assert.equal(JSON.parse(init.body).isTestOrder, true);
        if (mode === 'timeout') throw Error('timeout');
        return Response.json({ id: '11111111-1111-4111-8111-111111111111', status: 'Ignored' });
      }
      throw Error('unexpected_endpoint');
    });
    await client.findReference(); await client.verifyUpload(pdf);
    if (mode === 'success') assert.equal((await client.submit(order)).status, 'Ignored');
    else await assert.rejects(client.submit(order));
    await assert.rejects(client.submit(order));
    assert.equal(wireWrites, mode === 'durable-failure' ? 0 : 1);
    assert.deepEqual(events, mode === 'durable-failure' ? ['durable'] : ['durable', 'wire']);
  }
});