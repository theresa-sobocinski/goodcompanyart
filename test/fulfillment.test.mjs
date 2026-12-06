import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { renderPrintFile } from '../fulfillment.mjs';
const requirements = { approved: true, mime_type: 'image/jpeg', color_space: 'srgb', ppi: 300,
  max_file_bytes: 100_000_000, max_width_px: 10000, max_height_px: 10000 };
test('print preparation fails closed without verified supplier requirements or sufficient resolution', async () => {
  const bytes = await sharp({ create: { width: 600, height: 800, channels: 3, background: 'white' } }).png().toBuffer();
  await assert.rejects(renderPrintFile(bytes, '9 × 12', {}), /Verified Artelo/);
  await assert.rejects(renderPrintFile(bytes, '9 × 12', requirements), /high-resolution/);
});
test('approved high-resolution artwork becomes a separate 300 PPI sRGB file', async () => {
  const bytes = await sharp({ create: { width: 2700, height: 3600, channels: 3, background: 'white' } }).png().toBuffer();
  const result = await renderPrintFile(bytes, '9 × 12', requirements);
  assert.deepEqual([result.width, result.height], [2700, 3600]);
  assert.equal((await sharp(result.bytes).metadata()).density, 300);
  assert.equal((await sharp(result.bytes).metadata()).space, 'srgb');
});