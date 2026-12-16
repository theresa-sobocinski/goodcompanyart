import sharp from 'sharp';
import { PRINT_SPEC, printGeometry } from './print-spec.mjs';
import { renderPrintFile, sha256 } from './print-renderer.mjs';

const image = bytes => sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
export const ENHANCEMENT_METHOD = 'realesrgan-x4plus-ncnn-20220424';

export async function enhancementInput(source) {
  const meta = await image(source).metadata();
  if (meta.width * 4 !== meta.height * 3 || (meta.orientation ?? 1) !== 1 || (meta.pages ?? 1) !== 1 ||
      meta.width * meta.height > 4_000_000) throw new Error('Enhancement requires an upright 3:4 master of at most 4 megapixels.');
  if (meta.hasAlpha && !(await image(source).stats()).isOpaque) throw new Error('Enhancement rejects transparent artwork.');
  // The native executable does not manage ICC profiles. Convert first to known
  // sRGB, then remove metadata from its input. Never assume arbitrary RGB is sRGB.
  const bytes = await image(source).removeAlpha().withIccProfile('srgb').png().toBuffer();
  return { bytes, width: meta.width, height: meta.height, sourceHash: sha256(source) };
}

export async function enhancedMaster(raw, input) {
  const meta = await image(raw).metadata();
  if (meta.format !== 'png' || meta.width !== input.width * 4 || meta.height !== input.height * 4 ||
      (meta.pages ?? 1) !== 1 || meta.hasAlpha && !(await image(raw).stats()).isOpaque) {
    throw new Error('Enhancement output does not match the exact 4x source geometry.');
  }
  // Model output is in the sRGB numeric space of its input. Attach that known
  // profile before the existing renderer converts pixels into Adobe RGB.
  return image(raw).removeAlpha().withIccProfile('srgb').png().toBuffer();
}

export async function renderEnhancedProof(source, enhanced, size, profile) {
  const input = await enhancementInput(source);
  const master = await enhancedMaster(enhanced, input);
  const g = printGeometry(size);
  const result = await renderPrintFile(master, size, profile);
  const nativePpi = Math.min(input.width / g.width, input.height / g.height);
  const enhancedSamplingPpi = nativePpi * 4;
  return { ...result, provenance: {
    originalHash: input.sourceHash, originalPixels: [input.width, input.height],
    enhancedHash: sha256(master), enhancedPixels: [input.width * 4, input.height * 4],
    method: ENHANCEMENT_METHOD, modelScale: 4, nativePpi, enhancedSamplingPpi,
    outputPpi: result.effectivePpi, additionalInterpolation: enhancedSamplingPpi < PRINT_SPEC.targetPpi,
    nativeDetailRecovered: false, productionApproved: false,
    qualityFlags: [
      ...(nativePpi < PRINT_SPEC.supplierMinPpi ? ['low_native_detail'] :
        nativePpi < PRINT_SPEC.targetPpi ? ['below_recommended_native_detail'] : []),
      'ai_inferred_detail_requires_review',
      ...(enhancedSamplingPpi < PRINT_SPEC.targetPpi ? ['post_ai_interpolation'] : []),
    ],
  } };
}