import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { enhancementInput, enhancedMaster, ENHANCEMENT_METHOD } from './print-enhancement.mjs';

// Print-time upscaling. Generated artwork is about 1152 x 1536 pixels, which is below the
// supplier's 150-PPI minimum at every offered size. Real-ESRGAN enlarges the exact purchased
// image 4x (no regeneration, no face restoration), then a fidelity check confirms the result
// still matches what the customer approved before it can be used for printing.

export const UPSCALE_SCALE = 4;
export const UPSCALE_METHOD = `${ENHANCEMENT_METHOD}+fidelity-v1`;

// Calibrated on eight real Real-ESRGAN x4plus runs (.local/print-enhancement, 2026-12-15):
// normal results stayed at or under 12.4 (worst 32-px block average color shift, 0-255 scale)
// and 7.2 (whole-image mean difference). A modest recolor of a 120-px patch scored 25+.
export const FIDELITY_LIMITS = Object.freeze({ block: 32, maxBlockColorShift: 16, maxMeanDifference: 10 });

export class UpscaleFidelityError extends Error {
  constructor(metrics) { super('Upscaled artwork no longer matches the approved image.'); this.metrics = metrics; }
}

export function upscalerConfig(env = process.env) {
  const binary = env.PRINT_UPSCALER_BIN || '';
  return {
    enabled: env.PRINT_UPSCALE === '1',
    binary,
    models: env.PRINT_UPSCALER_MODELS || (binary ? join(dirname(binary), 'models') : ''),
    timeoutMs: Number(env.PRINT_UPSCALER_TIMEOUT_MS) > 0 ? Number(env.PRINT_UPSCALER_TIMEOUT_MS) : 15 * 60_000,
    // Share of the AI result mixed with a plain 4x resample (1 = pure AI). Mixing keeps most of the
    // sharpness while toning down the AI's plastic stroke texture and invented specks.
    blend: blendAmount(env.PRINT_UPSCALE_BLEND),
  };
}

function blendAmount(value) {
  if (value === undefined || value === '') return 0.5;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 && amount <= 1 ? amount : 0.5;
}

// Recorded with each print file, and part of the print cache key.
export const upscaleMethodFor = config => `${UPSCALE_METHOD}+blend-${config.blend}`;

// Mix the AI enlargement with a plain Lanczos enlargement of the same sRGB input.
export async function blendWithResample(upscaled, inputBytes, width, height, amount) {
  if (amount >= 1) return upscaled;
  const [ai, plain] = await Promise.all([
    sharp(upscaled, { limitInputPixels: 64_000_000 }).removeAlpha().toColourspace('srgb').raw().toBuffer(),
    sharp(inputBytes).removeAlpha().toColourspace('srgb').resize(width, height, { kernel: sharp.kernel.lanczos3, fit: 'fill' }).raw().toBuffer(),
  ]);
  if (ai.length !== plain.length) throw new Error('Blend inputs do not match.');
  const out = Buffer.allocUnsafe(ai.length);
  for (let i = 0; i < ai.length; i++) out[i] = Math.round(amount * ai[i] + (1 - amount) * plain[i]);
  return sharp(out, { raw: { width, height, channels: 3 } }).withIccProfile('srgb').png().toBuffer();
}

function runRealEsrgan(config, inputPath, outputPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.binary, ['-i', inputPath, '-o', outputPath, '-m', config.models,
      '-n', 'realesrgan-x4plus', '-s', String(UPSCALE_SCALE), '-t', '128', '-j', '1:1:1', '-f', 'png'], {
      cwd: dirname(config.binary), stdio: ['ignore', 'ignore', 'pipe'],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), config.timeoutMs);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`Upscaler exited with ${code}: ${stderr.slice(-500)}`));
    });
  });
}

const rgb = (bytes, width, height) => sharp(bytes, { limitInputPixels: 64_000_000 })
  .removeAlpha().toColourspace('srgb')
  .resize(width, height, { kernel: sharp.kernel.lanczos3, fit: 'fill' }).raw().toBuffer();

// Shrink the upscaled image back to the original size and compare. Fine texture may differ;
// colors and shapes over any 32-pixel area must not.
export async function fidelityCheck(original, enhanced, width, height, limits = FIDELITY_LIMITS) {
  const [a, e] = await Promise.all([rgb(original, width, height), rgb(enhanced, width, height)]);
  const B = limits.block, cols = Math.floor(width / B), rows = Math.floor(height / B);
  const sums = new Float64Array(cols * rows * 3);
  let total = 0;
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / B);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const dr = a[i] - e[i], dg = a[i + 1] - e[i + 1], db = a[i + 2] - e[i + 2];
      total += (Math.abs(dr) + Math.abs(dg) + Math.abs(db)) / 3;
      const col = Math.floor(x / B);
      if (row < rows && col < cols) {
        const k = (row * cols + col) * 3;
        sums[k] += dr; sums[k + 1] += dg; sums[k + 2] += db;
      }
    }
  }
  let maxBlockColorShift = 0;
  for (let k = 0; k < sums.length; k++) maxBlockColorShift = Math.max(maxBlockColorShift, Math.abs(sums[k]) / (B * B));
  const meanDifference = total / (width * height);
  const metrics = { meanDifference: +meanDifference.toFixed(3), maxBlockColorShift: +maxBlockColorShift.toFixed(3), limits };
  return { ...metrics, passed: meanDifference <= limits.maxMeanDifference && maxBlockColorShift <= limits.maxBlockColorShift };
}

export async function upscaleMaster(master, config = upscalerConfig(), run = runRealEsrgan) {
  if (!config.binary || !config.models) throw new Error('Print upscaler is not configured.');
  await access(config.binary);
  const input = await enhancementInput(master);
  const dir = await mkdtemp(join(tmpdir(), 'gc-upscale-'));
  try {
    const inputPath = join(dir, 'input.png'), outputPath = join(dir, 'output.png');
    await writeFile(inputPath, input.bytes, { flag: 'wx', mode: 0o600 });
    await run(config, inputPath, outputPath);
    const aiOnly = await enhancedMaster(await readFile(outputPath), input);
    const width = input.width * UPSCALE_SCALE, height = input.height * UPSCALE_SCALE;
    // Check the pure AI result: mixing would dilute any change it made and hide it from the check.
    const fidelity = await fidelityCheck(input.bytes, aiOnly, input.width, input.height);
    if (!fidelity.passed) throw new UpscaleFidelityError(fidelity);
    const upscaled = await blendWithResample(aiOnly, input.bytes, width, height, config.blend ?? 1);
    return { master: upscaled, aiOnly, width, height, blend: config.blend ?? 1,
      nativeWidth: input.width, nativeHeight: input.height, method: upscaleMethodFor({ blend: config.blend ?? 1 }), fidelity };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
