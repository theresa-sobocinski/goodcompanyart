// Try the print upscaler on one image, with no order, database or supplier involved.
//   node --env-file=.env.local scripts/test-upscale.mjs [image]
// Default image: the Martini design example. Writes results to .local/upscale-test/.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { performance } from 'node:perf_hooks';
import sharp from 'sharp';
import { upscaleMaster, upscalerConfig, UpscaleFidelityError, blendWithResample } from '../print-upscale.mjs';
import { sizes } from '../print-spec.mjs';

const root = new URL('../', import.meta.url).pathname;
const source = resolve(process.argv[2] || resolve(root, 'public/artwork/martini-example-v1.png'));
const config = upscalerConfig({ ...process.env, PRINT_UPSCALE: '1' });
if (!config.binary) throw new Error('Set PRINT_UPSCALER_BIN in .env.local first.');

const original = await sharp(await readFile(source)).rotate().png().toBuffer();
const { width, height } = await sharp(original).metadata();
console.log(`Upscaling ${basename(source)} (${width} x ${height})…`);
const started = performance.now();
let result;
try { result = await upscaleMaster(original, config); }
catch (error) {
  if (error instanceof UpscaleFidelityError) { console.log('HELD: the upscaled image drifted from the original.', error.metrics); process.exit(1); }
  throw error;
}
const seconds = ((performance.now() - started) / 1000).toFixed(1);
const out = resolve(root, '.local/upscale-test'); await mkdir(out, { recursive: true });
const name = basename(source).replace(/\.[^.]+$/, '');
await writeFile(resolve(out, `${name}-upscaled.png`), result.master);
// Three-way at 18 x 24 print scale (300 PPI): plain stretch | the setting in use | pure AI.
const W = 5400, H = 7200, crop = { left: 2400, top: 3000, width: 900, height: 900 };
const piece = bytes => sharp(bytes).resize(W, H, { kernel: 'lanczos3' }).extract(crop).png().toBuffer();
const half = await blendWithResample(result.aiOnly, original, result.width, result.height, 0.5);
const [before, mixed, ai] = await Promise.all([piece(original), piece(half), piece(result.aiOnly)]);
await sharp({ create: { width: 2700, height: 900, channels: 3, background: '#fff' } })
  .composite([{ input: before, left: 0, top: 0 }, { input: mixed, left: 900, top: 0 }, { input: ai, left: 1800, top: 0 }]).png()
  .toFile(resolve(out, `${name}-compare-18x24.png`));

console.log(`Done in ${seconds}s -> ${result.width} x ${result.height}`);
console.log('Matches the original:', result.fidelity.passed ? 'YES' : 'NO', result.fidelity);
for (const [size, { width: w }] of Object.entries(sizes)) {
  console.log(`  ${size}: ${Math.round(width / w)} PPI before -> ${Math.round(result.width / w)} PPI after`);
}
console.log(`Setting in use: ${result.blend} (share of AI).`);
console.log(`Files in .local/upscale-test/ (open ${name}-compare-18x24.png: left = plain stretch, middle = 50/50 mix, right = pure AI)`);
