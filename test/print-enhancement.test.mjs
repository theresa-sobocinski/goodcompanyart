import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { enhancementInput, enhancedMaster, renderEnhancedProof } from '../print-enhancement.mjs';
import { loadPrintProfile, validatePrintFile, sha256 } from '../print-renderer.mjs';

const flat = (width, height, alpha = false) => sharp({ create: {
  width, height, channels: alpha ? 4 : 3, background: alpha ? '#00000000' : '#b46f31',
} }).png().toBuffer();

test('enhancement input preserves source hash, composition and known color space', async () => {
  const source = await flat(30, 40);
  const input = await enhancementInput(source);
  assert.equal(input.sourceHash, sha256(source));
  assert.deepEqual([input.width, input.height], [30, 40]);
  const meta = await sharp(input.bytes).metadata();
  assert.ok(meta.icc);
  assert.equal(meta.hasAlpha, false);
  await assert.rejects(enhancementInput(await flat(30, 30)), /upright 3:4/);
  await assert.rejects(enhancementInput(await flat(30, 40, true)), /transparent/);
  await assert.rejects(enhancementInput(await flat(1800, 2400)), /4 megapixels/);
});

test('enhanced master rejects wrong dimensions and transparent results', async () => {
  const input = await enhancementInput(await flat(30, 40));
  const master = await enhancedMaster(await flat(120, 160), input);
  assert.ok((await sharp(master).metadata()).icc);
  await assert.rejects(enhancedMaster(await flat(120, 161), input), /4x source geometry/);
  await assert.rejects(enhancedMaster(await flat(120, 160, true), input), /4x source geometry/);
});

test('enhanced proof never promotes AI sampling or output PPI into recovered native detail', async t => {
  let profile;
  try { profile = await loadPrintProfile(); } catch { t.skip('Genuine profile unavailable'); return; }
  // Synthetic upscaled bytes test provenance/geometry only, not model quality.
  const source = await flat(30, 40);
  const enhanced = await flat(120, 160);
  const proof = await renderEnhancedProof(source, enhanced, '9 × 12', profile);
  const p = proof.provenance;
  assert.equal(p.nativePpi, 30 / 9);
  assert.equal(p.enhancedSamplingPpi, 120 / 9);
  assert.equal(p.outputPpi, 300);
  assert.equal(p.nativeDetailRecovered, false);
  assert.equal(p.productionApproved, false);
  assert.equal(p.additionalInterpolation, true);
  assert.deepEqual(p.qualityFlags, ['low_native_detail', 'ai_inferred_detail_requires_review', 'post_ai_interpolation']);
  assert.deepEqual([proof.width, proof.height], [2775, 3675]);
  await validatePrintFile(proof.bytes, '9 × 12', profile);
});