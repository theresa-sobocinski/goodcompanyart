import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { validateArteloProcessedDimensions, createArteloUploadReviewClient, arteloDesign } from '../artelo.mjs';
import { arteloProductInfo } from '../artelo-manufacturing.mjs';
import { loadPrintProfile, renderPrintFile, validatePrintFile } from '../print-renderer.mjs';

const geometry = { canvasWidth: 3675, canvasHeight: 4875 };
const pdfUpload = { status: 'Success', fileType: 'PDF', width: 3675, height: 4875 };

test('Artelo processed PDFs accept exact dimensions and independently bounded plus/minus one pixel', () => {
  for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
    const result = validateArteloProcessedDimensions({ ...pdfUpload, width: 3675 + dx, height: 4875 + dy }, geometry);
    assert.deepEqual(result.delta, { width: dx, height: dy });
    assert.equal(result.tolerance, 1);
    assert.equal(result.exact, dx === 0 && dy === 0);
    assert.deepEqual(result.expected, { width: 3675, height: 4875 });
  }
});

test('Artelo PDF metadata rejects discrepancies over one pixel, invalid dimensions and processing failure', () => {
  for (const dx of [-2, 2, 20]) for (const dy of [0, 1]) {
    assert.throws(() => validateArteloProcessedDimensions({ ...pdfUpload, width: 3675 + dx, height: 4875 + dy }, geometry));
    assert.throws(() => validateArteloProcessedDimensions({ ...pdfUpload, width: 3675 + dy, height: 4875 + dx }, geometry));
  }
  for (const change of [{ status: 'Pending' }, { status: 'Deleted' }, { width: 3675.1 }, { width: '3675' },
    { width: 0 }, { height: NaN }, { fileType: undefined }, { fileType: 'unknown' }]) {
    assert.throws(() => validateArteloProcessedDimensions({ ...pdfUpload, ...change }, geometry));
  }
});

test('non-PDF supplier rasters remain exact; missing type cannot enable PDF tolerance', () => {
  for (const fileType of ['PNG', 'JPG', 'JPEG', 'TIFF']) {
    assert.equal(validateArteloProcessedDimensions({ ...pdfUpload, fileType }, geometry).tolerance, 0);
    for (const delta of [-1, 1]) {
      assert.throws(() => validateArteloProcessedDimensions({ ...pdfUpload, fileType, width: 3675 + delta }, geometry));
      assert.throws(() => validateArteloProcessedDimensions({ ...pdfUpload, fileType, height: 4875 + delta }, geometry));
    }
  }
});

const fixturePdf = Buffer.from('exact-test-pdf-bytes');
const hash = createHash('sha256').update(fixturePdf).digest('hex');
const id = '11111111-1111-4111-8111-111111111111';
const env = { APP_ENV: 'development', ARTELO_API_KEY: 'fixture-only', ARTELO_UPLOAD_REVIEW_ENABLED: 'true' };
const review = { scope: 'existing-noncustomer-boop-upload-review', uploadId: id, pdfHash: hash, fileSize: fixturePdf.length,
  liveProductionApproved: false, orderSubmissionApproved: false, expiresAt: new Date(Date.now() + 3600_000).toISOString() };
const order = { orderId: `GC-TEST-BOOP-${hash.slice(0,16)}`, currency: 'USD', total: 0, isTestOrder: true,
  dangerouslySkipDPICheck: false, items: [{ quantity: 1, unitPrice: 0,
    productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(id, geometry)]) }] };

test('review-only client reuses one existing upload, verifies exact PDF hash, quotes exact placement and has no submit/upload methods', async () => {
  const calls = [];
  const client = createArteloUploadReviewClient(env, review, async (url, init) => {
    calls.push({ url, init });
    return Response.json(init.method === 'GET' ? { ...pdfUpload, width: 3676, height: 4876, size: fixturePdf.length } : { orderCosts: {} });
  });
  assert.deepEqual(Object.keys(client).sort(), ['priceCheck', 'uploadStatus', 'verifyStoredPdf']);
  assert.throws(() => client.priceCheck(order));
  await client.uploadStatus();
  assert.throws(() => client.priceCheck(order));
  assert.throws(() => client.verifyStoredPdf(Buffer.from('wrong')));
  client.verifyStoredPdf(fixturePdf);
  for (const change of [{ isTestOrder: false }, { dangerouslySkipDPICheck: true }, { total: 1 },
    { items: [{ ...order.items[0], productInfo: arteloProductInfo('12 × 16', 'oak', [arteloDesign(id, { canvasWidth: 3676, canvasHeight: 4876 })]) }] }]) {
    assert.throws(() => client.priceCheck({ ...order, ...change }));
  }
  await client.priceCheck(order);
  assert.deepEqual(calls.map(({ url, init }) => [new URL(url).pathname, init.method]), [
    ['/api/open/uploads/files/get-by-id', 'GET'], ['/api/open/orders/price-check', 'POST']]);
  assert.equal(new URL(calls[0].url).searchParams.get('id'), id);
  assert.deepEqual(JSON.parse(calls[1].init.body).items[0].productInfo.designs[0].overrides,
    { x: 0, y: 0, rotation: 0, width: 3675, height: 4875 });
  await client.uploadStatus();
  assert.throws(() => client.priceCheck(order));
  client.verifyStoredPdf(fixturePdf);
  await client.priceCheck(order);
});

test('review-only client rejects revoked/expired/production permission and wrong upload size/type/ID', async () => {
  let calls = 0;
  const request = async () => { calls++; return Response.json({ ...pdfUpload, size: fixturePdf.length }); };
  for (const settings of [{}, { ...env, APP_ENV: 'production' }, { ...env, VERCEL_ENV: 'development' }, { ...env, ARTELO_UPLOAD_REVIEW_ENABLED: 'false' }]) {
    await assert.rejects(createArteloUploadReviewClient(settings, review, request).uploadStatus());
  }
  for (const changes of [{ revoked: true }, { scope: 'live' }, { liveProductionApproved: true }, { orderSubmissionApproved: true }, { expiresAt: 'invalid' }]) {
    await assert.rejects(createArteloUploadReviewClient(env, { ...review, ...changes }, request).uploadStatus());
  }
  assert.equal(calls, 0);
  for (const change of [{ size: fixturePdf.length + 1 }, { fileType: 'PNG' }, { id: 'other' }, { width: 3677 }]) {
    const client = createArteloUploadReviewClient(env, review, async () => Response.json({ ...pdfUpload, size: fixturePdf.length, ...change }));
    await assert.rejects(client.uploadStatus());
    assert.throws(() => client.verifyStoredPdf(fixturePdf));
    assert.throws(() => client.priceCheck(order));
  }
});

test('local print validator has no tolerance: PDF embedded dimensions, boxes, integrity, and ICC remain exact', async t => {
  let profile;
  try { profile = await loadPrintProfile(); } catch { t.skip('Genuine Adobe RGB profile unavailable on this host'); return; }
  const source = await sharp({ create: { width: 30, height: 40, channels: 3, background: '#cda173' } }).png().toBuffer();
  const { bytes: pdf } = await renderPrintFile(source, '12 × 16', profile);
  assert.equal((await validatePrintFile(pdf, '12 × 16', profile)).width, 3675);
  // Mutations are in-memory only. Never alter the customer's inspection PDF.
  for (const [from, to] of [['/Width 3675', '/Width 3676'], ['/Height 4875', '/Height 4874'],
    ['/MediaBox [0 0 882 1170]', '/MediaBox [0 0 883 1170]']]) {
    const changed = Buffer.from(pdf.toString('latin1').replace(from, to), 'latin1');
    await assert.rejects(validatePrintFile(changed, '12 × 16', profile));
  }
  const object = pdf.indexOf('5 0 obj\n');
  const header = pdf.subarray(object).toString('latin1').match(/^5 0 obj\n[^\n]+ \/Length (\d+) >>\nstream\n/);
  const start = object + header[0].length;
  const jpeg = pdf.subarray(start, start + Number(header[1]));
  const meta = await sharp(jpeg).metadata();
  assert.equal(meta.width, 3675); assert.equal(meta.height, 4875); assert.equal(meta.density, 300);
  assert.ok(meta.icc.equals(profile.bytes));
  const badIcc = Buffer.from(pdf);
  const iccOffset = badIcc.indexOf(profile.bytes);
  assert.ok(iccOffset >= 0);
  badIcc[iccOffset + 100] ^= 1;
  await assert.rejects(validatePrintFile(badIcc, '12 × 16', profile));
  await assert.rejects(validatePrintFile(Buffer.concat([pdf, Buffer.from('extra')]), '12 × 16', profile));
});