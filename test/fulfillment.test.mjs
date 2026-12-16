import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { PRINT_SPEC, printGeometry, visibleArea } from '../print-spec.mjs';
import { loadPrintProfile, renderPrintFile, validatePrintFile } from '../print-renderer.mjs';
import { ArteloError, createArteloClient } from '../artelo.mjs';
import { printAdminUser } from '../print-admin.mjs';

const flat = (width, height) => sharp({ create: { width, height, channels: 3, background: '#be832a' } });

test('all three PDFs contain exact trim, bleed, ICC, and a 300 PPI raster', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'goodcompany-icc-'));
  try {
    // Test actual LittleCMS conversion with sharp's shipped, redistributable P3 profile.
    // Production refuses it through loadPrintProfile and requires Adobe RGB (1998).
    const tagged = await flat(3, 4).withIccProfile('p3').png().toBuffer();
    const path = join(dir, 'test.icc');
    const bytes = (await sharp(tagged).metadata()).icc;
    await writeFile(path, bytes);
    await assert.rejects(loadPrintProfile(path), /must be Adobe RGB/);
    const profile = { path, bytes };
    const source = await flat(750, 1000).withIccProfile('srgb').png().toBuffer();
    const expectations = [
      ['9 × 12', [2700, 3600], [2775, 3675]],
      ['12 × 16', [3600, 4800], [3675, 4875]],
      ['18 × 24', [5400, 7200], [5475, 7275]],
    ];
    for (const [size, trim, canvas] of expectations) {
      const g = printGeometry(size);
      assert.deepEqual([g.trimWidth, g.trimHeight], trim);
      assert.deepEqual([g.canvasWidth, g.canvasHeight], canvas);
      assert.equal(g.trimWidth * 4, g.trimHeight * 3);
      assert.deepEqual([g.left, g.top, g.right, g.bottom], [37, 37, 38, 38]);
      const result = await renderPrintFile(source, size, profile);
      assert.equal(result.effectivePpi, 300);
      assert.deepEqual(result.qualityFlags, ['low_native_detail']);
      assert.equal(result.upscaleFactor, g.trimWidth / 750);
      assert.deepEqual([result.width, result.height], canvas);
      assert.equal((await validatePrintFile(result.bytes, size, profile)).hash, result.hash);
      if (size === '9 × 12') {
        const start = result.bytes.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
        const encoded = result.bytes.subarray(start);
        const [input, converted] = await Promise.all([
          sharp(source, { ignoreIcc: true }).raw().toBuffer(),
          sharp(encoded, { ignoreIcc: true }).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer(),
        ]);
        assert.ok(converted.some((channel, index) => Math.abs(channel - input[index]) > 5), 'RGB pixels were converted');
        await assert.rejects(validatePrintFile(result.bytes, '12 × 16', profile), /incorrect image dimensions/);
        await assert.rejects(validatePrintFile(result.bytes, size, profile, 100), /file size/);
        for (const limit of [null, NaN, Infinity, 0, -1, 1.5, '750000000']) {
          await assert.rejects(validatePrintFile(result.bytes, size, profile, limit), /size limit/);
        }
        await assert.rejects(validatePrintFile(result.bytes.subarray(0, -10), size, profile), /flattening validation/);
      }
    }
    await assert.rejects(renderPrintFile(Buffer.from('corrupt'), '9 × 12', profile));
    await assert.rejects(renderPrintFile(await flat(9, 9).png().toBuffer(), '9 × 12', profile), /upright 3:4/);
    const transparent = await sharp({ create: { width: 9, height: 12, channels: 4, background: '#00000000' } }).png().toBuffer();
    await assert.rejects(renderPrintFile(transparent, '9 × 12', profile), /transparent pixels/);
    assert.deepEqual(visibleArea(printGeometry('12 × 16'), { frame_lip_inches: 0.25, mat_opening_width_inches: 10,
      mat_opening_height_inches: 14 }), { width: 10, height: 14, safeWidth: 10, safeHeight: 14 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('installed genuine Adobe RGB conversion preserves landmark composition and validates all PDF sizes',
  { skip: process.platform !== 'darwin' }, async () => {
    const profile = await loadPrintProfile();
    const width = 1152, height = 1536;
    // Synthetic landmarks only: no customer artwork, generative editing or network.
    const source = await sharp(Buffer.from(`<svg width="${width}" height="${height}">
      <rect width="${width}" height="${height}" fill="#be832a"/>
      <rect x="0" y="0" width="576" height="768" fill="#e04f42"/>
      <rect x="576" y="0" width="576" height="768" fill="#3cbe72"/>
      <rect x="0" y="768" width="576" height="768" fill="#4069dc"/>
      </svg>`)).withIccProfile('srgb').png().toBuffer();
    const sourcePixels = await sharp(source).removeAlpha().raw().toBuffer();
    for (const size of Object.keys(globalThis.goodcompanyPrintSizes)) {
      const result = await renderPrintFile(source, size, profile);
      assert.equal(result.effectivePpi, 300);
      assert.equal(result.sourceWidth, width);
      assert.equal(result.sourceHeight, height);
      assert.equal(result.sourcePpi, width / result.geometry.width);
      assert.equal(result.upscaleMethod, 'lanczos3');
      assert.deepEqual(result.qualityFlags, ['low_native_detail']);
      assert.ok(result.fileSize < PRINT_SPEC.maxBytes);
      await validatePrintFile(result.bytes, size, profile);
      const start = result.bytes.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
      const jpeg = result.bytes.subarray(start);
      const meta = await sharp(jpeg).metadata();
      assert.equal(meta.density, 300);
      assert.ok(meta.icc.equals(profile.bytes));
      // Convert back to source sRGB to compare appearance, not raw Adobe RGB numbers.
      const roundtrip = await sharp(jpeg).withIccProfile('srgb').raw().toBuffer();
      for (const [x, y] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
        const input = (Math.floor(height * y) * width + Math.floor(width * x)) * 3;
        const output = ((result.geometry.top + Math.floor(result.geometry.trimHeight * y)) * result.width +
          result.geometry.left + Math.floor(result.geometry.trimWidth * x)) * 3;
        for (let channel = 0; channel < 3; channel++) assert.ok(
          Math.abs(roundtrip[output + channel] - sourcePixels[input + channel]) <= 4, 'landmark appearance/composition retained');
      }
    }
    const g = printGeometry('12 × 16');
    assert.deepEqual(visibleArea(g, { frame_lip_inches: 0.125 }),
      { width: 11.75, height: 15.75, safeWidth: 11.5, safeHeight: 15.5 });
    // The lip here is a test assumption, not manufacturer evidence.
  });

test('Artelo reconciles ambiguous failed creates by exact external order ID', async () => {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/orders/create')) return new Response('{}', { status: 500 });
    return Response.json([{ orderId: 'order-10', id: 'wrong' }, { orderId: 'order-1', id: 'already-created', status: 'Received' }]);
  };
  const artelo = createArteloClient('fake', request);
  const order = { orderId: 'order-1' };
  await assert.rejects(artelo.submit(order, false), { name: 'Error', status: 500 });
  assert.equal((await artelo.submit(order, true)).id, 'already-created');
  assert.equal(calls.filter(call => call.init.method === 'POST').length, 1);
  assert.equal(JSON.parse(calls[0].init.body).orderId, order.orderId);
  assert.equal(calls[0].init.headers.authorization, 'Bearer fake');
  const limited = createArteloClient('fake', async () => new Response('{}', { status: 429, headers: { 'Retry-After': '42' } }));
  await assert.rejects(limited.uploadStatus('id'), error => error instanceof ArteloError && error.retryAfter === 42);
});

test('print admin rejects unauthenticated and non-allowlisted accounts before asset access', async () => {
  const admin = '987370da-7f77-4156-b8ae-c863538d0fdc';
  const shopper = '8e7d1865-0fba-430f-8b9c-dc9da4706037';
  const auth = { getUser: async token => ({ data: { user: token === 'valid.admin' ? { id: admin } : { id: shopper } } }) };
  await assert.rejects(printAdminUser({ auth }, undefined, admin), { statusCode: 403 });
  await assert.rejects(printAdminUser({ auth }, 'Bearer valid.shopper', admin), { statusCode: 403 });
  assert.equal(await printAdminUser({ auth }, 'Bearer valid.admin', admin), admin);
});
