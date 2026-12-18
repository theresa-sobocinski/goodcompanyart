import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { fidelityCheck, upscaleMaster, UpscaleFidelityError, upscalerConfig } from '../print-upscale.mjs';

// A small 3:4 "painting" with distinct colored regions.
const painting = () => sharp({ create: { width: 300, height: 400, channels: 3, background: '#6b2a1f' } })
  .composite([{ input: { create: { width: 140, height: 160, channels: 3, background: '#3a2a20' } }, left: 80, top: 150 },
    { input: { create: { width: 300, height: 90, channels: 3, background: '#d8c7a0' } }, left: 0, top: 310 }])
  .png().toBuffer();
const config = { ...upscalerConfig({ PRINT_UPSCALE: '1', PRINT_UPSCALER_BIN: process.execPath }), timeoutMs: 1000 };

test('a faithful 4x enlargement passes and keeps exact geometry', async () => {
  const master = await painting();
  const result = await upscaleMaster(master, config, async (_c, input, output) =>
    writeFile(output, await sharp(input).resize(1200, 1600, { kernel: 'lanczos3' }).png().toBuffer()));
  assert.equal(result.width, 1200); assert.equal(result.height, 1600);
  assert.equal(result.fidelity.passed, true);
});

test('an enlargement that changes the pet coloring is held', async () => {
  const master = await painting();
  await assert.rejects(upscaleMaster(master, config, async (_c, input, output) => {
    const big = await sharp(input).resize(1200, 1600).png().toBuffer();
    const recolor = await sharp(big).extract({ left: 320, top: 600, width: 560, height: 640 }).linear([1.4, 1.2, 0.7], [0, 0, 0]).png().toBuffer();
    await writeFile(output, await sharp(big).composite([{ input: recolor, left: 320, top: 600 }]).png().toBuffer());
  }), UpscaleFidelityError);
});

test('identical images have zero difference', async () => {
  const master = await painting();
  const result = await fidelityCheck(master, master, 300, 400);
  assert.equal(result.meanDifference, 0); assert.equal(result.maxBlockColorShift, 0); assert.equal(result.passed, true);
});

test('upscaling is off unless explicitly enabled', () => {
  assert.equal(upscalerConfig({}).enabled, false);
  assert.equal(upscalerConfig({ PRINT_UPSCALE: '1', PRINT_UPSCALER_BIN: '/x/realesrgan' }).models, '/x/models');
});
