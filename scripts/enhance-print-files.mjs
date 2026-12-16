import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { sizes } from '../print-spec.mjs';
import { loadPrintProfile, sha256 } from '../print-renderer.mjs';
import { enhancementInput, enhancedMaster, renderEnhancedProof, ENHANCEMENT_METHOD } from '../print-enhancement.mjs';

// Separate local proof workflow: no dotenv, DB, customer writes, cloud inference,
// supplier uploads, fulfillment integration or automatic production approval.
const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const samples = ['ink-example-portrait-v3.png', 'study-pug-example-v2.png', 'rouge-example-v1.png',
  'boop-example-v1.png', 'belly-example-v1.png', 'character-portrait-example-v1.png',
  'martini-example-v1.png', 'bath-example-v1.png'];
const displaySamples = args.length === 1 && args[0] === '--public-samples';
if (!args.length || !displaySamples && args.some(arg => arg.startsWith('--'))) {
  throw new Error('Supply explicit local master paths, or --public-samples.');
}
const paths = displaySamples ? samples.map(name => resolve(root, 'public/artwork', name)) : args.map(name => resolve(name));
const tools = resolve(root, '.local/tools/realesrgan');
const binary = join(tools, 'realesrgan-ncnn-vulkan');
const profile = await loadPrintProfile();
const outputRoot = resolve(root, '.local/print-enhancement');
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(join(outputRoot, 'proofs-'));
const report = { method: ENHANCEMENT_METHOD,
  scope: displaySamples ? 'display_samples_not_purchased_customer_masters' : 'explicit_local_files',
  binaryHash: sha256(await readFile(binary)), modelHash: sha256(await readFile(join(tools, 'models/realesrgan-x4plus.bin'))),
  profileHash: sha256(profile.bytes), productionApproved: false, files: [] };
for (const [index, path] of paths.entries()) {
  const source = await readFile(path);
  const input = await enhancementInput(source);
  const dir = join(output, `${index + 1}-${basename(path).replace(/[^a-zA-Z0-9._-]/g, '_')}`);
  await mkdir(dir);
  const inputPath = join(dir, 'model-input-srgb.png');
  const rawPath = join(dir, 'model-output-4x.png');
  await writeFile(inputPath, input.bytes, { flag: 'wx' });
  console.log(`Enhancing ${basename(path)} locally (4x; no face restoration).`);
  const run = spawnSync(binary, ['-i', inputPath, '-o', rawPath, '-m', join(tools, 'models'),
    '-n', 'realesrgan-x4plus', '-s', '4', '-t', '128', '-j', '1:1:1', '-f', 'png'], {
    cwd: tools, encoding: 'utf8', timeout: 600_000, maxBuffer: 2 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
  });
  if (run.status !== 0) throw new Error(`Local enhancement failed: ${run.error?.code || run.status}; ${run.stderr?.slice(-1000)}`);
  const raw = await readFile(rawPath);
  const master = await enhancedMaster(raw, input);
  await writeFile(join(dir, 'enhanced-master-srgb.png'), master, { flag: 'wx' });
  const file = { source: basename(path), originalHash: input.sourceHash, outputs: [] };
  for (const size of Object.keys(sizes)) {
    const proof = await renderEnhancedProof(source, master, size, profile);
    const name = `${proof.geometry.width}x${proof.geometry.height}-300ppi-review.pdf`;
    await writeFile(join(dir, name), proof.bytes, { flag: 'wx' });
    file.outputs.push({ file: name, hash: proof.hash, bytes: proof.fileSize,
      trimPixels: [proof.geometry.trimWidth, proof.geometry.trimHeight],
      canvasPixels: [proof.width, proof.height], ...proof.provenance });
  }
  // Same-size center crops: left is plain resampling; right is AI-enhanced.
  // This image is a review aid only and never part of a production PDF.
  const crop = async bytes => sharp(bytes).resize(3600, 4800, { kernel: 'lanczos3' })
    .extract({ left: 1500, top: 2100, width: 600, height: 600 }).withIccProfile('srgb').png().toBuffer();
  const [before, after] = await Promise.all([crop(input.bytes), crop(master)]);
  const comparison = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#ffffff' } })
    .composite([{ input: before, left: 0, top: 0 }, { input: after, left: 600, top: 0 }])
    .withIccProfile('srgb').png().toBuffer();
  await writeFile(join(dir, 'comparison-left-lanczos-right-ai.png'), comparison, { flag: 'wx' });
  if (sha256(await readFile(path)) !== input.sourceHash) throw new Error('Original artwork changed during enhancement.');
  report.files.push(file);
  await writeFile(join(output, 'manifest.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(`${basename(path)}: three validated 300-PPI review PDFs saved; original unchanged.`);
}
console.log(`Review files: ${output}`);