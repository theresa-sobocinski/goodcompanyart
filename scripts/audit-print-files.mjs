import { readFile } from 'node:fs/promises';
import { resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRINT_SPEC, sizes } from '../print-spec.mjs';
import { loadPrintProfile, renderPrintFile, sha256 } from '../print-renderer.mjs';

// Offline only. No database, provider client, dotenv, uploads, file writes or
// production approvals. Display samples are NOT purchased artwork masters.
const samples = [
  'ink-example-portrait-v3.png', 'study-pug-example-v2.png', 'rouge-example-v1.png',
  'boop-example-v1.png', 'belly-example-v1.png', 'character-portrait-example-v1.png',
  'martini-example-v1.png', 'bath-example-v1.png',
];
const args = process.argv.slice(2);
const displaySamples = args.length === 1 && args[0] === '--public-samples';
if (!args.length || (!displaySamples && args.some(arg => arg.startsWith('--')))) {
  console.error('Supply local master image paths, or --public-samples for display-only sample diagnostics.');
  process.exitCode = 1;
} else {
  const root = fileURLToPath(new URL('../public/artwork/', import.meta.url));
  const paths = displaySamples ? samples.map(name => resolve(root, name)) : args.map(name => resolve(name));
  const profile = await loadPrintProfile();
  const report = { spec: PRINT_SPEC.version, processing: PRINT_SPEC.processingVersion,
    assetScope: displaySamples ? 'public_display_samples_not_purchased_masters' : 'explicit_local_files',
    profileHash: sha256(profile.bytes), productionApproved: false, files: [] };
  for (const path of paths) {
    const source = await readFile(path);
    const file = { name: basename(path), sourceHash: sha256(source), outputs: [] };
    for (const size of Object.keys(sizes)) {
      try {
        const result = await renderPrintFile(source, size, profile);
        file.outputs.push({ size, technicalStatus: 'passed',
          sourcePixels: [result.sourceWidth, result.sourceHeight], nativePpi: result.sourcePpi,
          outputPpi: result.effectivePpi, trimPixels: [result.geometry.trimWidth, result.geometry.trimHeight],
          canvasPixels: [result.width, result.height], bytes: result.fileSize, pdfHash: result.hash,
          upscaleFactor: result.upscaleFactor, qualityFlags: result.qualityFlags,
          visualReviewRequired: true, physicalProofRequired: true });
      } catch {
        file.outputs.push({ size, technicalStatus: 'failed', productionApproved: false });
        process.exitCode = 1;
      }
    }
    report.files.push(file);
  }
  console.log(JSON.stringify(report, null, 2));
}